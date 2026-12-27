/**
 * Docs Studio over Cloud Docs. The editor, history and export are the local
 * ones; only the store differs. The bearer stays in this process: the page,
 * the app script and the exports never see it.
 *
 * Nothing is kept as an offline copy of a Cloud document: every read asks
 * Cloud again, so an ended access shows at the next action. Unsaved text stays
 * where the editor keeps drafts, in this browser.
 */

import type { CloudDocumentStore } from '../../cloud/cloud-document-store.js';
import { localId } from '../../cloud/cloud-document-store.js';
import { CloudDocumentError } from '../../cloud/cloud-errors.js';
import { DECK_EDITOR_RUNTIME } from '../../deck/editor/deck-runtime.generated.js';
import { deckEditorOptions } from '../../deck/editor/editable-deck.js';
import { compileDeck } from '../../deck/html/compile.js';
import { isDeckSpec } from '../../document/document-kind.js';
import type { StoreError } from '../../document/document-types.js';
import {
  createMemoryBackend,
  createSnapshot,
  exportHistory,
} from '../../document/local-history.js';
import { showTitle } from '../../document/stand-in-title.js';
import { compileEditable } from '../../editor/editable-compiler.js';
import type { JsonValue } from '../../json.js';
import { builtinThemeCatalog } from '../../theme/theme-catalog.js';
import {
  type ActionStore,
  compileEditableDocument,
  compilePublished,
  type DocsCompileOptions,
  describeChanges,
  type HistoryChoice,
  type LoadedDocument,
} from './docs-actions.js';
import { describeDeckChanges } from './docs-deck.js';
import { pinLocation } from './docs-drafts.js';
import type { DocsStudioBackend, StudioReply } from './docs-studio-backend.js';
import { HttpError, markHostedPage, requiredText, slug } from './docs-studio-server.js';

export interface CloudBackendOptions extends DocsCompileOptions {
  store: CloudDocumentStore;
  deckCompiler?: string;
}

export interface CloudStudioOptions extends CloudBackendOptions {
  /**
   * Names whose drafts these are: one Cloud address and one caller. The
   * browser keeps each scope's drafts apart.
   */
  draftScope: string;
  /** What a command printed in the app ends with, to reach the same workspace. */
  commandSuffix?: string;
}

/** The app tells documents apart by id; in Cloud there is no file to name. */
const PATH = 'cloud';

/** Where the browser keeps a draft: the same in every session and after a restart. */
const draftLocation = (id: string) => `/drafts/cloud/page/${encodeURIComponent(id)}`;

/** A refusal value as the error the server answers with. */
function refused(result: StoreError): CloudDocumentError {
  const first = result.diagnostics.find((item) => item.severity === 'error');
  const message = first ? `${result.message}: ${first.path} ${first.message}` : result.message;
  if (result.code === 'DOCUMENT_NOT_FOUND') {
    return new CloudDocumentError('DOC_NOT_FOUND', message, { status: 404 });
  }
  return result.code === 'REVISION_CONFLICT'
    ? new CloudDocumentError('DOC_CONFLICT', message, { status: 409 })
    : new CloudDocumentError('DOC_REJECTED', message, { status: 422 });
}

/** `spec` under another title, wherever it named one. */
function retitled(spec: unknown, title: string): unknown {
  const value = spec as { title?: unknown; meta?: Record<string, unknown> } | null;
  if (value === null || typeof value !== 'object') return spec;
  return {
    ...value,
    ...(value.title === undefined ? {} : { title }),
    meta: { ...value.meta, title },
  };
}

/** What the app is told of a write that was answered but not made. */
function notWritten(result: StoreError) {
  if (result.code === 'REVISION_CONFLICT') {
    return { status: 'conflict', head: null, message: result.message };
  }
  const error = refused(result);
  return { status: 'error', code: error.code, message: error.message };
}

/** Load, list and compile Cloud documents; Studio and `docs cloud export` share it. */
export function cloudPages(options: CloudBackendOptions) {
  const { store } = options;
  const themeCatalog = options.themeCatalog ?? builtinThemeCatalog();
  const compileWith = { ...options, themeCatalog };
  const actions: ActionStore = store;

  const deckEditor = () => ({
    editable: true,
    editorRuntime: DECK_EDITOR_RUNTIME,
    editorCompiler: options.deckCompiler ?? deckEditorOptions().editorCompiler,
  });

  async function load(id: string, revision?: string) {
    const loaded = await store.load(id, revision === undefined ? {} : { revision });
    if (!loaded.ok) throw refused(loaded);
    const spec = loaded.document.spec as { title?: unknown; meta?: { title?: unknown } } | null;
    const named = spec?.meta?.title ?? spec?.title;
    const title =
      typeof named === 'string' && named.trim() !== '' ? named.trim() : 'Cloud document';
    return {
      document: loaded.document,
      path: PATH,
      title,
      role: loaded.role,
      canExport: loaded.canExport,
      readOnly: !mayEdit(loaded.role),
    };
  }

  /**
   * An editable export with history, from one export call: one access check
   * and one request, however many revisions were chosen.
   */
  async function editableWithHistory(
    loaded: LoadedDocument,
    choice: HistoryChoice,
  ): Promise<string> {
    const id = loaded.document.id;
    const bundle = await store.exportBundle(id);
    const held = new Map(
      bundle.revisions.flatMap((revision) =>
        bundle.bodies[revision.specHash] === undefined
          ? []
          : [[String(revision.revision), revision] as const],
      ),
    );
    const named: readonly string[] = typeof choice === 'string' ? [] : choice;
    const missing = named.find((wanted) => !held.has(wanted));
    if (missing !== undefined) {
      const next = `ak-render docs cloud history ${id}`;
      throw new CloudDocumentError(
        'DOC_BAD_REQUEST',
        `document "${id}" has no revision "${missing}"; nothing was exported. List them with: ${next}`,
        { status: 422, next },
      );
    }
    if (choice === 'all' && held.size < bundle.revisions.length) {
      throw new HttpError(502, 'Cloud left a revision out of the export');
    }
    const chosen = bundle.revisions
      .filter((revision) => choice === 'all' || named.includes(String(revision.revision)))
      .sort((a, b) => a.revision - b.revision);
    const history = createMemoryBackend();
    let head: string | null = null;
    for (const revision of chosen) {
      const spec = bundle.bodies[revision.specHash] as JsonValue;
      const snapshot = await createSnapshot(history, {
        documentId: id,
        baseRevision: head,
        spec,
        name: (revision.summary || `Revision ${revision.revision}`).slice(0, 120),
        actor: { kind: revision.via === 'agent' ? 'agent' : 'person' },
        at: revision.at,
      });
      if (!snapshot.ok) throw new HttpError(422, snapshot.message);
      head = snapshot.snapshot.id;
    }
    return compileEditable(showTitle(loaded.document.spec, loaded.title), {
      documentId: id,
      editableHistory: (await exportHistory(history, id)) as unknown as JsonValue,
      themeCatalog,
      ...(options.editorCompiler === undefined ? {} : { editorCompiler: options.editorCompiler }),
    }).html;
  }

  async function file(
    id: string,
    kind: 'editable' | 'published',
    history: HistoryChoice,
    revision?: string,
  ): Promise<{ filename: string; html: string }> {
    const loaded = await load(id, revision);
    if (isDeckSpec(loaded.document.spec)) {
      if (!loaded.canExport || (kind === 'editable' && loaded.readOnly)) {
        throw new CloudDocumentError('DOC_FORBIDDEN', 'this role cannot export that copy', {
          status: 403,
        });
      }
      if (history !== 'none') throw new HttpError(400, 'a deck copy carries one revision');
      const { html } = compileDeck(loaded.document.spec, kind === 'editable' ? deckEditor() : {});
      return { filename: `${slug(loaded.title) || 'deck'}-${kind}.html`, html };
    }
    const html =
      kind === 'published'
        ? compilePublished(actions, loaded, compileWith)
        : history === 'none'
          ? await compileEditableDocument(actions, loaded, compileWith)
          : await editableWithHistory(loaded, history);
    return { filename: `${slug(loaded.title) || 'page'}-${kind}.html`, html };
  }

  return { actions, compileWith, load, file, deckEditor };
}

const mayEdit = (role?: string) => role === 'editor' || role === 'manager';
const changes = (left: JsonValue, right: JsonValue) =>
  isDeckSpec(left) ? describeDeckChanges(left, right) : describeChanges(left, right);

export function createCloudBackend(options: CloudStudioOptions): DocsStudioBackend {
  const { store } = options;
  const { actions, compileWith, load, file, deckEditor } = cloudPages(options);

  const row = (item: { id: string; title: string; head: number }) => ({
    id: item.id,
    title: item.title,
    path: PATH,
    status: 'clean',
    revision: { id: String(item.head) },
  });

  async function get(route: string, query: URLSearchParams): Promise<StudioReply | undefined> {
    const id = () => requiredText(query.get('id'), 'id');
    switch (route) {
      case 'api/documents': {
        const documents = await store.list(query.get('q') ?? '');
        const { draftScope, commandSuffix = '' } = options;
        return {
          json: {
            root: '',
            documents: documents.map(row),
            checking: false,
            draftScope,
            commandSuffix,
          },
        };
      }
      case 'api/document': {
        const found = await store.find(id());
        if (found === undefined) {
          throw new CloudDocumentError('DOC_NOT_FOUND', 'this document is not available', {
            status: 404,
          });
        }
        return {
          json: found.deck
            ? {
                ...row(found),
                deck: true,
                role: found.role,
                canExport: found.canExport,
                editable: mayEdit(found.role),
                readOnly: !mayEdit(found.role),
              }
            : row(found),
        };
      }
      case 'api/reviews': {
        return { json: { reviews: await store.reviews(id()) } };
      }
      case 'api/history': {
        const result = await store.revisions(id(), { limit: 200 });
        if (!result.ok) throw refused(result);
        return { json: { revisions: result.revisions } };
      }
      case 'api/diff': {
        const before = await load(id(), requiredText(query.get('revision'), 'revision'));
        const after = await load(id());
        return { json: changes(before.document.spec, after.document.spec) };
      }
      case 'api/view': {
        const loaded = await load(id(), query.get('revision') ?? undefined);
        return {
          view: isDeckSpec(loaded.document.spec)
            ? compileDeck(loaded.document.spec, { allowOverflow: true }).html
            : compilePublished(actions, loaded, compileWith),
        };
      }
      case 'api/export': {
        const kind = query.get('kind');
        if (kind !== 'editable' && kind !== 'published') {
          throw new HttpError(400, 'kind is editable or published');
        }
        const chosen = query.get('history') ?? 'none';
        const history = chosen === 'all' || chosen === 'none' ? chosen : chosen.split(',');
        return {
          download: await file(id(), kind, history, query.get('revision') ?? undefined),
        };
      }
      default:
        return undefined;
    }
  }

  async function page(id: string, origin: string, language: string | null): Promise<string> {
    const loaded = await load(id);
    const deck = isDeckSpec(loaded.document.spec);
    const html = deck
      ? compileDeck(loaded.document.spec, {
          allowOverflow: true,
          ...(loaded.readOnly ? {} : { ...deckEditor(), documentId: id }),
        }).html
      : await compileEditableDocument(actions, loaded, {
          ...compileWith,
          documentId: id,
          served: true,
        });
    const marked = markHostedPage(html, loaded.document.spec, language, {
      origin,
      base: loaded.document.revision.id,
      name: loaded.title,
      missing: false,
      remote: true,
      ...(deck ? { role: loaded.role } : {}),
      scope: options.draftScope,
    });
    return pinLocation(marked, draftLocation(id));
  }

  /** Both changes made to the revision this edit started from. */
  async function conflict(id: string, base: string, head: string, spec: unknown) {
    const [before, theirs] = [await load(id, base), await load(id, head)];
    return {
      base,
      head,
      theirs: changes(before.document.spec, theirs.document.spec),
      mine: changes(before.document.spec, spec as JsonValue),
    };
  }

  async function post(route: string, body: Record<string, unknown>) {
    if (route === 'api/create' || route === 'api/import' || route === 'api/rename') {
      throw new HttpError(
        400,
        'Cloud documents are not files. Send a local spec with: ak-render docs cloud push <spec>',
      );
    }
    const id = requiredText(body.id, 'id');
    if (route === 'api/review') {
      await store.review(
        id,
        requiredText(body.base, 'base'),
        requiredText(body.slideId, 'slideId'),
        requiredText(body.text, 'text'),
      );
      return { status: 'saved' };
    }
    if (route === 'api/copy') {
      const spec =
        typeof body.title === 'string' && body.title.trim() !== ''
          ? retitled(body.spec, body.title.trim().slice(0, 200))
          : body.spec;
      const result = await store.copy(id, spec);
      if (!result.ok) return notWritten(result);
      const copy = await load(localId(result.document.id));
      return { status: 'saved', name: copy.title, id: copy.document.id };
    }
    if (route === 'api/conflict') {
      const base = requiredText(body.base, 'base');
      return conflict(id, base, requiredText(body.head, 'head'), body.spec);
    }
    if (route !== 'api/save' && route !== 'api/restore') throw new HttpError(404, 'not found');
    const base = requiredText(body.base, 'base');
    const result =
      route === 'api/save'
        ? await store.save(
            { id, spec: body.spec, baseRevision: base, actor: { kind: 'person' } },
            {
              unlocked: Array.isArray(body.unlocked)
                ? body.unlocked.flatMap((item) =>
                    typeof item?.object === 'string' ? [item.object] : [],
                  )
                : [],
            },
          )
        : await store.restore(id, {
            revision: requiredText(body.revision, 'revision'),
            baseRevision: base,
          });
    if (result.ok) return { status: 'saved', revision: result.document.revision.id };
    if (result.code === 'REVISION_CONFLICT') {
      return { status: 'conflict', head: result.head?.id ?? null, message: result.message };
    }
    return notWritten(result);
  }

  return {
    get,
    page,
    post,
    errorStatus: (error) =>
      error instanceof CloudDocumentError
        ? // A reply that is not the service's can carry a success status.
          {
            status: error.status !== undefined && error.status >= 400 ? error.status : 502,
            code: error.code,
            ...(error.details.retryAfterSeconds === undefined
              ? {}
              : { retryAfter: error.details.retryAfterSeconds }),
          }
        : undefined,
  };
}
