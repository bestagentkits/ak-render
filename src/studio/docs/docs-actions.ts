/**
 * What Docs Studio and `ak-render docs` both do with a stored document:
 * compile it (editable or published), export it with the history a person
 * chose, and restore an earlier revision as a new one.
 */

import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLocalAssetCheck } from '../../assets/local-asset-check.js';
import { createModelResolver } from '../../assets/model-assets.js';
import { createPointCloudResolver } from '../../assets/point-cloud-assets.js';
import { diffSpecs } from '../../document/block-diff.js';
import { identifiedPair } from '../../document/block-ids.js';
import { namedLocks, overriddenLocks } from '../../document/document-kind.js';
import { UNNAMED_TITLE } from '../../document/document-spec.js';
import type {
  DocumentActor,
  DocumentSnapshot,
  DocumentStore,
} from '../../document/document-types.js';
import type { FileDocumentStore, FileSaveResult } from '../../document/file-store.js';
import {
  createMemoryBackend,
  createSnapshot,
  exportHistory,
} from '../../document/local-history.js';
import { showTitle } from '../../document/stand-in-title.js';
import { compileEditable } from '../../editor/editable-compiler.js';
import { RenderError } from '../../errors.js';
import type { JsonValue } from '../../json.js';
import { escapeText } from '../../render/escape.js';
import { compile } from '../../render/render.js';
import { blockSites, materializeIds } from '../../spec/block-identity.js';
import {
  buildThemeCatalog,
  builtinThemeCatalog,
  type ThemeCatalog,
} from '../../theme/theme-catalog.js';

export interface DocsCompileOptions {
  themeCatalog?: ThemeCatalog;
  /** The compiler bundle editable pages carry; read from `dist/` when omitted. */
  editorCompiler?: string;
}

/**
 * What compiling a stored document needs of its store. One with no `root` holds
 * no files: its spec is somebody else's and reads nothing on this machine.
 */
export type ActionStore = Pick<DocumentStore, 'load' | 'revisions'> & { root?: string };

/** Compile options for a document: its local files resolve beside it. */
function optionsFor(store: ActionStore, path: string, options: DocsCompileOptions) {
  const compiler =
    options.editorCompiler === undefined ? {} : { editorCompiler: options.editorCompiler };
  if (store.root === undefined) {
    return { themeCatalog: options.themeCatalog ?? builtinThemeCatalog(), ...compiler };
  }
  const folder = dirname(join(store.root, path));
  return {
    source: path,
    themeCatalog:
      options.themeCatalog ??
      buildThemeCatalog({ cwd: store.root, home: homedir(), discovery: true }),
    modelResolver: createModelResolver(folder),
    pointCloudResolver: createPointCloudResolver(folder),
    localAssetCheck: createLocalAssetCheck(folder),
    ...compiler,
  };
}

/** The first words a block says, to name it to a person. */
function excerpt(value: unknown, key = ''): string {
  if (typeof value === 'string') {
    if (key === 'id' || key === 'type' || key === 'tone' || value.startsWith('data:')) return '';
    return value.length > 60 ? `${value.slice(0, 57).trimEnd()}…` : value;
  }
  if (typeof value !== 'object' || value === null) return '';
  for (const [name, item] of Object.entries(value)) {
    const found = excerpt(item, Array.isArray(value) ? key : name);
    if (found !== '') return found;
  }
  return '';
}

/** `diffSpecs` with a short text of each changed block, as it reads now or read before. */
export function describeChanges(before: JsonValue, after: JsonValue) {
  const [left, right] = identifiedPair(before, after);
  const diff = diffSpecs(left, right);
  const blocks = (spec: JsonValue) => {
    const all = materializeIds(spec);
    return new Map(all.ok ? blockSites(all.spec).map((site) => [site.id, site.block]) : []);
  };
  const then = blocks(left);
  const now = blocks(right);
  return {
    ...diff,
    blocks: diff.blocks.map((change) => ({
      ...change,
      excerpt: excerpt(now.get(change.id) ?? then.get(change.id)),
    })),
  };
}

export interface LoadedDocument {
  document: DocumentSnapshot;
  path: string;
  /** What the list calls it. */
  title: string;
}

export async function loadDocument(
  store: FileDocumentStore,
  id: string,
  revision?: string,
): Promise<LoadedDocument> {
  const info = await store.find(id);
  if (info === undefined) throw new RenderError('SPEC_VALIDATION_ERROR', `no document "${id}"`);
  const loaded = await store.load(info.id, revision === undefined ? {} : { revision });
  if (!loaded.ok) {
    throw new RenderError('SPEC_VALIDATION_ERROR', loaded.message, {
      details: { diagnostics: loaded.diagnostics },
    });
  }
  return { document: loaded.document, path: info.path, title: info.title };
}

/** The published page: no editor, source, history or identity. */
export function compilePublished(
  store: ActionStore,
  loaded: LoadedDocument,
  options: DocsCompileOptions = {},
): string {
  const spec = showTitle(loaded.document.spec, loaded.title);
  return compile(spec, optionsFor(store, loaded.path, options)).html;
}

/** Revisions to carry in an editable export: none, all, or the ids named. */
export type HistoryChoice = 'none' | 'all' | readonly string[];

/**
 * The chosen revisions as the portable history an editable page imports,
 * oldest first, in the editor's own snapshot format.
 */
async function portableHistory(
  store: ActionStore,
  id: string,
  choice: HistoryChoice,
  title: string,
): Promise<JsonValue | undefined> {
  if (choice === 'none') return undefined;
  const listed = await store.revisions(id, { limit: 500 });
  if (!listed.ok) throw new RenderError('SPEC_VALIDATION_ERROR', listed.message);
  const chosen = listed.revisions
    .filter((revision) => choice === 'all' || choice.includes(revision.id))
    .reverse();
  if (choice !== 'all') {
    const missing = choice.filter((wanted) => !chosen.some((revision) => revision.id === wanted));
    if (missing.length > 0) {
      throw new RenderError(
        'SPEC_VALIDATION_ERROR',
        `document "${id}" has no revision "${missing[0]}"`,
      );
    }
  }
  const backend = createMemoryBackend();
  let head: string | null = null;
  for (const [index, revision] of chosen.entries()) {
    const loaded = await store.load(id, { revision: revision.id });
    if (!loaded.ok) throw new RenderError('SPEC_VALIDATION_ERROR', loaded.message);
    const snapshot = await createSnapshot(backend, {
      documentId: id,
      baseRevision: head,
      spec: showTitle(loaded.document.spec, title),
      name: (revision.message ?? `Revision ${index + 1}`).slice(0, 120),
      actor: revision.actor,
      at: revision.at,
    });
    if (!snapshot.ok) throw new RenderError('INTERNAL_ERROR', snapshot.message);
    head = snapshot.snapshot.id;
  }
  return (await exportHistory(backend, id)) as unknown as JsonValue;
}

export async function compileEditableDocument(
  store: ActionStore,
  loaded: LoadedDocument,
  options: DocsCompileOptions & {
    history?: HistoryChoice;
    documentId?: string;
    /**
     * The page is served to save back to the file, so its spec stays as
     * stored and only the window title is the file's name.
     */
    served?: boolean;
  } = {},
): Promise<string> {
  const { id, spec } = loaded.document;
  const history = await portableHistory(store, id, options.history ?? 'none', loaded.title);
  const html = compileEditable(options.served ? spec : showTitle(spec, loaded.title), {
    ...optionsFor(store, loaded.path, options),
    documentId: options.documentId ?? id,
    ...(history === undefined ? {} : { editableHistory: history }),
  }).html;
  if (!options.served || showTitle(spec, loaded.title) === spec) return html;
  const title = `<title>${escapeText(loaded.title)}</title>`;
  return html.replace(`<title>${UNNAMED_TITLE}</title>`, () => title);
}

/** The deck locks that saving `revision` again over `base` would override. */
export async function locksOverridden(
  store: Pick<DocumentStore, 'load'>,
  id: string,
  base: string,
  revision: string,
) {
  const [now, then] = [
    await store.load(id, { revision: base }),
    await store.load(id, { revision }),
  ];
  // A revision that cannot be read is for the write to refuse.
  return now.ok && then.ok ? overriddenLocks(now.document.spec, then.document.spec) : [];
}

export type RestoreResult =
  | (FileSaveResult & { overriddenLocks?: ReturnType<typeof overriddenLocks> })
  | {
      ok: false;
      code: 'LOCKED_OBJECTS';
      message: string;
      locks: ReturnType<typeof overriddenLocks>;
    };

/**
 * Save an earlier revision again on top of `baseRevision`; history is never
 * rewritten. One that overrides a deck lock needs `overrideLocks`.
 */
export async function restoreRevision(
  store: FileDocumentStore,
  id: string,
  revision: string,
  request: {
    baseRevision: string;
    actor: DocumentActor;
    overwriteExternal?: boolean;
    overrideLocks?: boolean;
  },
): Promise<RestoreResult> {
  const stored = await store.load(id, { revision });
  if (!stored.ok) return stored;
  const { overrideLocks, ...write } = request;
  const locks = await locksOverridden(store, id, request.baseRevision, revision);
  if (locks.length > 0 && !overrideLocks) {
    const message = `restoring ${revision} overrides ${namedLocks(locks)}; nothing was written`;
    return { ok: false, code: 'LOCKED_OBJECTS', message, locks };
  }
  const saved = await store.save({
    id: stored.document.id,
    spec: stored.document.spec,
    message: `restored ${revision}`,
    ...write,
  });
  return saved.ok && locks.length > 0 ? { ...saved, overriddenLocks: locks } : saved;
}
