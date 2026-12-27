/**
 * Docs Studio server: a loopback-only app over the documents of one folder.
 *
 * The security model is Motion Studio's: it listens on 127.0.0.1 only, every
 * URL sits behind a random per-session path, requests with a foreign Host or
 * Origin are refused, writes need a session header, and nothing is fetched
 * from the network. Documents open in the same editable page the CLI writes,
 * framed by the app; the page's own CSP allows no connection, so Save travels
 * by `postMessage` to the app, which calls the store.
 *
 * With a `backend`, the documents come from it instead of a folder.
 */

import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, posix } from 'node:path';
import type { LockOverride } from '../../deck/agent/scoped-edit.js';
import { pinLockedCards } from '../../deck/agent/scoped-edit.js';
import { isDeckSpec, namedLocks, overriddenLocks } from '../../document/document-kind.js';
import {
  createFileDocumentStore,
  type FileDocumentInfo,
  type FileSaveResult,
  FileStoreError,
} from '../../document/file-store.js';
import { fileSha, oneOperation, relativeDocumentPath } from '../../document/file-store-fs.js';
import { carryDeckFiles, deckFiles } from '../../document/project-assets.js';
import { isRenderError } from '../../errors.js';
import type { JsonValue } from '../../json.js';
import { serializeJsonForScript } from '../../render/escape.js';
import {
  compileEditableDocument,
  compilePublished,
  type DocsCompileOptions,
  describeChanges,
  type HistoryChoice,
  loadDocument,
  restoreRevision,
} from './docs-actions.js';
import {
  DECK_EXPORT_KINDS,
  type DeckExport,
  type DeckExportKind,
  deckEditorPage,
  deckPreview,
  deckSource,
  describeDeckChanges,
  exportDeck,
} from './docs-deck.js';
import { deckRepairSteps, deckSteps } from './docs-deck-advice.js';
import { absent, draftKeyFor, draftLocation, goneDocuments, pinLocation } from './docs-drafts.js';
import { importEditablePage } from './docs-import.js';
import {
  createProblemChecker,
  LARGE_BYTES,
  type ProblemChecker,
  type Problems,
} from './docs-problems.js';
import type { DocsStudioBackend } from './docs-studio-backend.js';
import { DOCS_STUDIO_JS } from './docs-studio-client.js';
import { DOCS_STUDIO_CSS, DOCS_STUDIO_HTML } from './docs-studio-page.js';
import { STARTER_TEXT } from './docs-studio-strings.js';

export interface DocsStudioOptions extends DocsCompileOptions {
  /** The approved folder; needed unless a `backend` is given. */
  root?: string;
  /** Serve these documents instead of a folder's; no folder is read then. */
  backend?: DocsStudioBackend;
  /** Only these documents, when single files were opened by name. */
  only?: readonly string[];
  /** The compiler bundle deck editors carry; read from `dist/` when omitted. */
  deckCompiler?: string;
  /** The browser a deck's PDF export uses; found on the machine when omitted. */
  chromium?: string;
  /** The built validation worker, for runs from source. */
  problemWorker?: URL;
  /** Port on 127.0.0.1; 0 picks a free one. */
  port?: number;
}

export interface DocsStudio {
  url: string;
  port: number;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 32 * 1024 * 1024;
const ACTOR = { kind: 'person' } as const;
/** As deep as the store's listing looks; a file below it would vanish from the list. */
const MAX_FOLDERS = 8;
/** How long the list waits for validation before answering without it. */
const LIST_WAIT_MS = 500;
const CHECKS_WAIT_MS = 20_000;

const settledWithin = (work: Promise<unknown>[], ms: number) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    void Promise.allSettled(work).then(() => {
      clearTimeout(timer);
      done();
    });
  });

const tooDeep = (path: string) =>
  path.split(/[\\/]+/u).filter((part) => part !== '' && part !== '.').length - 1 > MAX_FOLDERS
    ? {
        status: 'error',
        code: 'TOO_DEEP',
        message: `${path} is more than ${MAX_FOLDERS} folders deep`,
      }
    : undefined;

const STUDIO_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "frame-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** For refusals the app words in the reader's language. */
    readonly code?: string,
  ) {
    super(message);
  }
}

function send(
  response: ServerResponse,
  status: number,
  type: string,
  body: string | Uint8Array,
  extra: Record<string, string> = {},
): void {
  response.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
    ...extra,
  });
  response.end(body);
}

const sendJson = (response: ServerResponse, status: number, value: unknown) =>
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(value));

const sendPage = (response: ServerResponse, html: string) =>
  send(response, 200, 'text/html; charset=utf-8', html, {
    'content-security-policy': "frame-ancestors 'self'",
  });

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/u.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'send application/json');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'the document is too large', 'TOO_LARGE');
    chunks.push(chunk as Buffer);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'request body must be a JSON object');
  }
}

export function requiredText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') throw new HttpError(400, `${name} is required`);
  return value;
}

/** What the app needs to know about a save: saved, or why not. */
function saveReply(result: FileSaveResult) {
  if (result.ok) {
    const { preserved, backup, document } = result;
    return { status: 'saved', revision: document.revision.id, preserved, backup };
  }
  if (result.code === 'REVISION_CONFLICT') {
    const head = result.head?.id ?? null;
    return { status: 'conflict', code: result.code, head, message: result.message };
  }
  const first = result.diagnostics.find((item) => item.severity === 'error');
  return {
    status: 'error',
    code: result.code,
    message: first ? `${first.path} ${first.message}` : result.message,
  };
}

/**
 * The page as served to be saved through the app: a document with no locale of
 * its own shows the editor in the app's language, and the marker tells the
 * editor where Save goes. The document itself gains nothing.
 */
export function markHostedPage(
  html: string,
  spec: unknown,
  language: string | null,
  marker: Record<string, unknown>,
): string {
  const follows = (spec as { meta?: { locale?: unknown } }).meta?.locale === undefined;
  const served =
    follows && language === 'vi' ? html.replace(/<html lang="[^"]*"/u, '<html lang="vi"') : html;
  const json = serializeJsonForScript({ follows, ...marker });
  const end = served.lastIndexOf('</body>');
  return `${served.slice(0, end)}<script type="application/json" id="ak-edit-host">${json}</script>\n${served.slice(end)}`;
}

export const slug = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/gu, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')
    .slice(0, 60);

export function startDocsStudio(options: DocsStudioOptions): Promise<DocsStudio> {
  const session = randomBytes(16).toString('hex');
  const prefix = `/docs/${session}/`;
  let port = 0;
  const { backend } = options;
  const shell =
    backend === undefined
      ? DOCS_STUDIO_HTML
      : DOCS_STUDIO_HTML.replace('<body>', '<body class="cloud">');

  const open = (root: string) =>
    createFileDocumentStore({
      root,
      ...(options.only === undefined ? {} : { only: options.only }),
      large: {
        bytes: LARGE_BYTES,
        mayParse: (path) => problems.valid(path),
        invalid: (path) => problems.invalid(path),
      },
    });
  let store: ReturnType<typeof open>;
  let problems: ProblemChecker;
  /** Documents whose page was built from a file the folder would not record. */
  const unrecorded = new Set<string>();

  /**
   * The document as `info` describes it, or as it is shown when its folder
   * cannot be written. Only such a document is asked again, so that looking at
   * a document never records an outside change.
   */
  async function standing(id: string, info: FileDocumentInfo) {
    if (!unrecorded.has(id) || (info.status !== 'untracked' && info.status !== 'changed')) {
      return info;
    }
    const loaded = await store.load(id);
    if (!loaded.ok) return info;
    if (loaded.document.revision.unrecorded) {
      return { ...info, revision: loaded.document.revision, unrecorded: true as const };
    }
    unrecorded.delete(id);
    return (await opened(id)) ?? info;
  }

  /**
   * A hash of the file's bytes, or nothing when it cannot be read. A link is
   * not followed: it can lead out of the folder, or to a pipe that never ends.
   */
  function contentOf(path: string): string | undefined {
    const file = join(store.root, path);
    try {
      return lstatSync(file).isFile() ? fileSha(readFileSync(file)) : undefined;
    } catch {
      return undefined;
    }
  }

  async function fromBackend(
    response: ServerResponse,
    from: DocsStudioBackend,
    route: string,
    query: URLSearchParams,
    origin: string,
  ) {
    if (route.startsWith('page/')) {
      const id = route.slice('page/'.length);
      return sendPage(response, await from.page(id, origin, query.get('lang')));
    }
    const reply = await from.get(route, query);
    if (reply === undefined) throw new HttpError(404, 'not found');
    if ('json' in reply) return sendJson(response, 200, reply.json);
    if ('view' in reply) return sendPage(response, reply.view);
    send(response, 200, 'text/html; charset=utf-8', reply.download.html, {
      'content-disposition': `attachment; filename="${reply.download.filename}"`,
    });
  }

  /**
   * The store only parses a file it has never opened, so validate it here: one
   * that fails needs a fix, like a document that stopped validating.
   */
  function judged(info: FileDocumentInfo, found: Problems | undefined) {
    if ((info.status !== 'untracked' && !info.unparsed) || found === undefined) return info;
    if (found.total === 0) return found.title ? { ...info, title: found.title } : info;
    if (info.status === 'damaged') return info;
    return {
      ...info,
      status: 'invalid' as const,
      ...(info.status === 'untracked' ? { unopened: true } : {}),
    };
  }

  /**
   * The document as it is, after a worker has read a large file of it: the
   * store parses one only once it is known to validate.
   */
  async function opened(id: string) {
    const info = await store.find(id);
    if (!info?.unparsed) return info;
    return judged(info, await problems.check(info.path).wait);
  }

  /**
   * Why `id` is not the document opened at `path`, or nothing. A store that
   * answers with another document must be refused before anything is written.
   */
  async function misdirected(id: string, path: string) {
    const byId = await opened(id);
    if (byId === undefined) {
      return { status: 'error', code: 'DOCUMENT_NOT_FOUND', message: 'this document is gone' };
    }
    if (byId.path === path && (await store.find(path))?.id === id) return undefined;
    return {
      status: 'error',
      code: 'WRONG_DOCUMENT',
      message: `"${id}" no longer names ${path}; nothing was written`,
    };
  }

  async function assertOpened(id: string, path: string) {
    const refused = await misdirected(id, path);
    if (refused) {
      throw new HttpError(
        refused.code === 'WRONG_DOCUMENT' ? 409 : 404,
        refused.message,
        refused.code,
      );
    }
  }

  const titleOfDeck = (spec: unknown): string =>
    (spec as { meta?: { title?: string } }).meta?.title ?? '';

  /** Whether the editor can draw each deck, by its file's bytes. */
  const drawable = new Map<string, { key: string; ok: boolean }>();

  /** Content that does not fit still opens, so it can be mended. */
  function drawn(path: string, spec: unknown): boolean {
    const content = contentOf(path);
    // A deck that draws files beside it is checked each time: they may come and go.
    const key = JSON.stringify(spec).includes('"block"') ? undefined : content;
    const known = drawable.get(path);
    if (key !== undefined && known?.key === key) return known.ok;
    let ok = true;
    try {
      deckPreview(store.root, path, spec);
    } catch {
      ok = false;
    }
    if (key !== undefined) drawable.set(path, { key, ok });
    return ok;
  }

  /** What `api/document` adds for a deck: the commands its panel shows. */
  async function deckAnswer(info: FileDocumentInfo): Promise<Record<string, unknown>> {
    const broken =
      info.status !== 'clean' && info.status !== 'untracked' && info.status !== 'changed';
    if (broken || info.blocked !== undefined) {
      return { commands: deckRepairSteps(store.root, info) };
    }
    // Reading records an untracked or outside edit, so `--base` is the head.
    const { document } = await loadDocument(store, info.id);
    const now = (await store.find(info.id)) as FileDocumentInfo;
    const steps = deckSteps(store.root, now, titleOfDeck(document.spec));
    const { outline, patch, render, check } = steps;
    // Opened in the deck editor where a save can be made and every slide drawn.
    const editable = !now.unwritable && drawn(now.path, document.spec);
    return {
      ...now,
      ...(editable ? { editable: true } : {}),
      ...(check === undefined ? {} : { undrawable: true }),
      commands: [outline, patch, render, check].filter((step) => step !== undefined),
    };
  }

  /** The editable page of a document, marked with the app it saves through. */
  async function editorPage(
    id: string,
    path: string,
    origin: string,
    language: string | null,
  ): Promise<string> {
    await assertOpened(id, path);
    const loaded = await loadDocument(store, id);
    if (loaded.document.revision.unrecorded) unrecorded.add(id);
    else unrecorded.delete(id);
    const documentId = await draftKeyFor(store, id);
    const html = isDeckSpec(loaded.document.spec)
      ? deckEditorPage(store.root, loaded.path, loaded.document.spec, {
          documentId,
          ...(options.deckCompiler === undefined ? {} : { editorCompiler: options.deckCompiler }),
        })
      : await compileEditableDocument(store, loaded, { ...options, documentId, served: true });
    const marked = markHostedPage(html, loaded.document.spec, language, {
      origin,
      base: loaded.document.revision.id,
      name: loaded.path,
      missing: absent(join(store.root, loaded.path)),
      gone: await goneDocuments(store, id),
    });
    return pinLocation(marked, draftLocation(store.root, id));
  }

  /** `name-copy.yaml`, `name-copy-2.yaml`, … beside the document. */
  async function saveCopy(id: string, spec: unknown) {
    await opened(id);
    const loaded = await loadDocument(store, id);
    const extension = loaded.path.slice(loaded.path.lastIndexOf('.'));
    const stem = loaded.path.slice(0, -extension.length);
    for (let n = 1; n <= 99; n += 1) {
      const path = `${stem}-copy${n === 1 ? '' : `-${n}`}${extension}`;
      try {
        const result = await store.create({
          path,
          spec,
          actor: ACTOR,
          message: `copy of ${loaded.path}`,
        });
        return result.ok
          ? { status: 'saved', name: path, id: result.document.id }
          : saveReply(result);
      } catch (error) {
        if (!(error instanceof FileStoreError && error.code === 'ALREADY_EXISTS')) throw error;
      }
    }
    throw new HttpError(409, 'too many copies of this document', 'TOO_MANY_COPIES');
  }

  /** The folder of a document, relative to the root with `/`. */
  const folderOf = (path: string) => posix.dirname(path.split('\\').join('/'));

  /**
   * Carry the files a deck draws to `target`'s folder, then run `write`. What
   * was copied is removed again when the write is refused or fails, unless the
   * deck had already moved: a rename can fail after that, over its history.
   */
  async function withFiles<T extends { status: string }>(
    from: string,
    target: string,
    spec: unknown,
    write: () => Promise<T>,
  ) {
    if (!isDeckSpec(spec)) return write();
    const path = relativeDocumentPath(target);
    const carried = carryDeckFiles(store.root, folderOf(from), folderOf(path), spec);
    let reply: T;
    try {
      reply = await write();
    } catch (error) {
      const moved = absent(join(store.root, from)) && !absent(join(store.root, path));
      if (!moved) carried.undo();
      throw error;
    }
    if (reply.status !== 'saved') {
      carried.undo();
      return reply;
    }
    const { copied, missing } = carried;
    return {
      ...reply,
      ...(copied.length === 0 ? {} : { files: copied.length }),
      ...(missing.length === 0 ? {} : { missing }),
    };
  }

  /** A new document with the content of `id`, at the name the person gave. */
  async function duplicate(id: string, target: string) {
    const deep = tooDeep(target);
    if (deep) return deep;
    await opened(id);
    const loaded = await loadDocument(store, id);
    return withFiles(loaded.path, target, loaded.document.spec, async () => {
      const result = await store.create({
        path: target,
        spec: loaded.document.spec,
        actor: ACTOR,
        message: `copy of ${loaded.path}`,
      });
      return result.ok
        ? { status: 'saved', name: target, id: result.document.id }
        : saveReply(result);
    });
  }

  async function rename(id: string, target: string) {
    await opened(id);
    const info = await store.find(id);
    const loaded = info?.deck ? await loadDocument(store, id) : undefined;
    const move = async () => {
      const result = await store.rename(id, target);
      return result.ok ? { status: 'saved', id: result.info.id } : saveReply(result);
    };
    return loaded === undefined
      ? move()
      : withFiles(loaded.path, target, loaded.document.spec, move);
  }

  async function exportFile(response: ServerResponse, query: URLSearchParams) {
    const id = requiredText(query.get('id'), 'id');
    await assertOpened(id, requiredText(query.get('path'), 'path'));
    const revision = query.get('revision') ?? undefined;
    const info = await opened(id);
    // The saved history never stands in for a file that cannot be used unasked.
    if (revision === undefined && (info?.status === 'invalid' || info?.status === 'missing')) {
      const good = (await loadDocument(store, id)).document.revision.id;
      throw new HttpError(
        409,
        `${info.path} ${info.status === 'invalid' ? 'does not validate' : 'is missing'}; nothing was exported. The last good revision is ${good}`,
        info.status === 'invalid' ? 'DOC_FILE_INVALID' : 'DOC_FILE_MISSING',
      );
    }
    const loaded = await loadDocument(store, id, revision);
    const kind = query.get('kind');
    if (isDeckSpec(loaded.document.spec)) {
      if (!DECK_EXPORT_KINDS.includes(kind as DeckExportKind)) {
        throw new HttpError(400, `kind is ${DECK_EXPORT_KINDS.join(', ')}`);
      }
      const asked = query.get('revision') === null ? undefined : loaded.document.spec;
      const name = slug(loaded.path.replace(/\.[^.]+$/u, '')) || 'deck';
      let made: DeckExport;
      try {
        made = await exportDeck(
          store.root,
          loaded.path,
          deckSource(store.root, loaded.path, asked),
          kind as DeckExportKind,
          {
            name,
            ...(options.deckCompiler === undefined ? {} : { editorCompiler: options.deckCompiler }),
            ...(options.chromium === undefined ? {} : { chromium: options.chromium }),
          },
        );
      } catch (error) {
        // What the compiler refused is said as it said it.
        if (!isRenderError(error)) throw error;
        throw new HttpError(422, error.message, 'EXPORT_REFUSED');
      }
      const suffix = made.extension === 'html' ? `-${kind}` : '';
      return send(response, 200, made.type, made.body, {
        'content-disposition': `attachment; filename="${name}${suffix}.${made.extension}"`,
      });
    }
    const chosen = query.get('history') ?? 'none';
    const history: HistoryChoice =
      chosen === 'all' || chosen === 'none' ? chosen : chosen.split(',');
    let html: string;
    if (kind === 'published') html = compilePublished(store, loaded, options);
    else if (kind === 'editable') {
      html = await compileEditableDocument(store, loaded, { ...options, history });
    } else throw new HttpError(400, 'kind is editable or published');
    const stem = slug(loaded.path.replace(/\.[^.]+$/u, '')) || 'page';
    // History that cannot be read is left out of the copy; say how much.
    let leftOut = 0;
    if (kind === 'editable' && chosen !== 'none') {
      const listed = await store.revisions(id, { limit: 500 });
      const numbers = await store.sequences(id);
      if (listed.ok && numbers.size <= 500) leftOut = numbers.size - listed.revisions.length;
    }
    send(response, 200, 'text/html; charset=utf-8', html, {
      'content-disposition': `attachment; filename="${stem}-${kind}.html"`,
      ...(leftOut > 0 ? { 'x-ak-left-out': String(leftOut) } : {}),
    });
  }

  const get: Record<string, (response: ServerResponse, query: URLSearchParams) => unknown> = {
    'api/documents': async (response, query) => {
      const documents = await store.list({ query: query.get('q') ?? '' });
      // Smallest first is the order the workers finish in anyway; a file still
      // being read is listed as not opened and reported through `checking`.
      const checks = new Map(
        documents
          .filter((info) => info.status === 'untracked' || info.unparsed)
          .map((info) => [info.path, problems.check(info.path)]),
      );
      await settledWithin(
        [...checks.values()].map((one) => one.wait),
        LIST_WAIT_MS,
      );
      sendJson(response, 200, {
        root: store.root,
        documents: documents.map((info) => judged(info, checks.get(info.path)?.done)),
        checking: [...checks.values()].some((one) => one.done === undefined),
      });
    },
    'api/checks': async (response) => {
      await settledWithin(problems.pending(), CHECKS_WAIT_MS);
      sendJson(response, 200, { checking: problems.pending().length > 0 });
    },
    'api/stamp': (response, query) => {
      const path = requiredText(query.get('path'), 'path');
      if (path.split(/[\\/]/u).includes('..') || !/\.(ya?ml|json)$/iu.test(path)) {
        throw new HttpError(400, 'not a document path');
      }
      sendJson(response, 200, { stamp: problems.stamp(path) });
    },
    'api/document': async (response, query) => {
      const found = await store.find(requiredText(query.get('id'), 'id'));
      if (found === undefined) {
        throw new HttpError(404, 'this document is gone', 'DOCUMENT_NOT_FOUND');
      }
      const stamp = problems.stamp(found.path);
      const wrong =
        found.deck ||
        found.unparsed ||
        found.status === 'untracked' ||
        found.status === 'invalid' ||
        found.status === 'damaged'
          ? await problems.check(found.path).wait
          : undefined;
      const info = await standing(found.id, judged(found, wrong));
      sendJson(response, 200, {
        ...info,
        ...(info.deck ? await deckAnswer(info) : {}),
        stamp,
        // What an unrecorded view is held to: its name and stamp move with the file's time.
        ...(('unrecorded' in info && info.unrecorded) || query.get('content')
          ? { content: contentOf(info.path) }
          : {}),
        ...(wrong?.total ? { problems: wrong.list, total: wrong.total } : {}),
      });
    },
    'api/history': async (response, query) => {
      const id = requiredText(query.get('id'), 'id');
      await opened(id);
      const result = await store.revisions(id, { limit: 200 });
      if (!result.ok) throw new HttpError(404, result.message);
      sendJson(response, 200, { revisions: result.revisions });
    },
    'api/diff': async (response, query) => {
      const id = requiredText(query.get('id'), 'id');
      await opened(id);
      const before = await loadDocument(store, id, requiredText(query.get('revision'), 'revision'));
      const after = await loadDocument(store, id);
      const [was, is] = [before.document.spec, after.document.spec];
      sendJson(
        response,
        200,
        isDeckSpec(was) && isDeckSpec(is) ? describeDeckChanges(was, is) : describeChanges(was, is),
      );
    },
    'api/view': async (response, query) => {
      const id = requiredText(query.get('id'), 'id');
      await opened(id);
      const loaded = await loadDocument(store, id, query.get('revision') ?? undefined);
      sendPage(
        response,
        isDeckSpec(loaded.document.spec)
          ? deckPreview(store.root, loaded.path, loaded.document.spec)
          : compilePublished(store, loaded, options),
      );
    },
    'api/restore-check': async (response, query) => {
      const id = requiredText(query.get('id'), 'id');
      await opened(id);
      const revision = requiredText(query.get('revision'), 'revision');
      const { document, path } = await loadDocument(store, id, revision);
      const missing = isDeckSpec(document.spec)
        ? deckFiles(store.root, folderOf(path), document.spec).missing
        : [];
      sendJson(response, 200, { missing });
    },
    'api/export': exportFile,
  };

  /** Says when a save was refused over the file itself, not over a newer revision. */
  async function wrongFile(id: string) {
    // Judged as opening it does, so a large file has been read too.
    const found = await opened(id);
    if (found?.status !== 'invalid' && found?.status !== 'missing') return {};
    return { file: found.blocked === undefined ? found.status : 'blocked' };
  }

  async function post(route: string, body: Record<string, unknown>) {
    if (route === 'api/create') {
      const path = requiredText(body.path, 'path');
      const locale = body.lang === 'vi' ? 'vi' : 'en';
      const starter = STARTER_TEXT[locale];
      const title =
        typeof body.title === 'string' && body.title.trim() !== ''
          ? body.title.trim()
          : starter.title;
      const deep = tooDeep(path);
      if (deep) return deep;
      const page = {
        version: 1,
        meta: { title, locale },
        blocks: [
          { type: 'hero', id: 'intro', title },
          { type: 'text', id: 'body', text: starter.body },
        ],
      };
      const deck = {
        kind: 'deck',
        version: 1,
        meta: { title, lang: locale },
        slides: [
          {
            id: 'intro',
            layout: 'title-content',
            objects: [
              { id: 'intro-title', type: 'text', slot: 'title', text: title },
              { id: 'intro-body', type: 'text', slot: 'body', text: starter.body },
            ],
          },
        ],
      };
      const result = await store.create({
        path,
        actor: ACTOR,
        spec: body.kind === 'deck' ? deck : page,
      });
      return result.ok ? { status: 'saved', id: result.document.id } : saveReply(result);
    }
    if (route === 'api/import') {
      const imported = await importEditablePage(
        store,
        requiredText(body.html, 'html'),
        requiredText(body.path, 'path'),
      );
      return { status: 'saved', id: imported.id, rejected: imported.rejected };
    }
    const id = requiredText(body.id, 'id');
    const refused = await misdirected(id, requiredText(body.opened, 'opened'));
    if (refused) return refused;
    if (route === 'api/copy') return saveCopy(id, body.spec);
    if (route === 'api/duplicate') return duplicate(id, requiredText(body.path, 'path'));
    if (['api/save', 'api/restore', 'api/recover', 'api/rename'].includes(route)) {
      // Nothing is written over, or moved with, what only stands in a file's place.
      const found = await store.find(id);
      if (found?.blocked !== undefined) {
        const message = `${String(body.opened)} is ${found.blocked}; nothing was written`;
        // A damaged history needs its file back, and then recovering.
        const lost = found.status === 'damaged' ? 'lost' : 'blocked';
        // In a folder that cannot be written, that comes before either.
        const file = found.unwritable ? 'sealed' : lost;
        return { status: 'error', code: 'FILE_BLOCKED', file, message };
      }
    }
    if (route === 'api/rename') {
      const deep = tooDeep(requiredText(body.path, 'path'));
      if (deep) return deep;
      return rename(id, requiredText(body.path, 'path'));
    }
    if (route === 'api/recover') {
      return saveReply(await store.recoverHistory(id, { actor: ACTOR }));
    }
    const consent = body.overwrite === true ? { overwriteExternal: true } : {};
    const base = requiredText(body.base, 'base');
    if (route === 'api/save') {
      // A whole spec, so a lock goes only with the same consent a restore needs.
      const head = await store.load(id, { revision: base });
      // Written whether or not there is consent: it was not asked for these cards.
      if (head.ok) pinLockedCards(head.document.spec, body.spec as JsonValue);
      // A lock the person took off in the editor is their own consent for that one.
      const unlocked = new Map(
        (Array.isArray(body.unlocked) ? (body.unlocked as LockOverride[]) : []).map((entry) => [
          entry?.object,
          Array.isArray(entry?.locks) ? entry.locks : [],
        ]),
      );
      const locks = (
        head.ok && body.locks !== true ? overriddenLocks(head.document.spec, body.spec) : []
      ).filter((found) => found.locks.some((lock) => !unlocked.get(found.object)?.includes(lock)));
      if (locks.length > 0) {
        const message = `this save overrides ${namedLocks(locks)}; nothing was written`;
        return { status: 'locked', locks, message };
      }
      const saved = await store.save({
        id,
        spec: body.spec,
        baseRevision: base,
        actor: ACTOR,
        ...consent,
      });
      const reply = saveReply(saved);
      return reply.status === 'conflict' ? { ...reply, ...(await wrongFile(id)) } : reply;
    }
    if (route === 'api/restore') {
      const result = await restoreRevision(store, id, requiredText(body.revision, 'revision'), {
        baseRevision: base,
        actor: ACTOR,
        ...consent,
        ...(body.locks === true ? { overrideLocks: true } : {}),
      });
      if (!result.ok && result.code === 'LOCKED_OBJECTS') {
        return { status: 'locked', locks: result.locks, message: result.message };
      }
      return saveReply(result);
    }
    throw new HttpError(404, 'not found');
  }

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const host = request.headers.host ?? '';
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      throw new HttpError(421, 'unexpected Host header');
    }
    const origin = `http://${host}`;
    if (request.headers.origin !== undefined && request.headers.origin !== origin) {
      throw new HttpError(403, 'unexpected Origin header');
    }
    const url = new URL(request.url ?? '/', origin);
    if (!url.pathname.startsWith(prefix)) throw new HttpError(404, 'not found');
    const route = url.pathname.slice(prefix.length);

    if (request.method === 'GET') {
      if (route === '') {
        return send(response, 200, 'text/html; charset=utf-8', shell, {
          'content-security-policy': STUDIO_CSP,
        });
      }
      if (route === 'app.js') {
        return send(response, 200, 'text/javascript; charset=utf-8', DOCS_STUDIO_JS);
      }
      if (route === 'app.css') {
        return send(response, 200, 'text/css; charset=utf-8', DOCS_STUDIO_CSS);
      }
      if (backend) return fromBackend(response, backend, route, url.searchParams, origin);
      if (route.startsWith('page/')) {
        const path = requiredText(url.searchParams.get('path'), 'path');
        const id = route.slice('page/'.length);
        const language = url.searchParams.get('lang');
        return sendPage(response, await editorPage(id, path, origin, language));
      }
      const handler = Object.hasOwn(get, route) ? get[route] : undefined;
      if (handler === undefined) throw new HttpError(404, 'not found');
      return handler(response, url.searchParams);
    }
    if (request.method === 'POST') {
      if (request.headers['x-ak-docs'] !== session) {
        throw new HttpError(403, 'missing studio session header');
      }
      const body = await readJson(request);
      return sendJson(
        response,
        200,
        await (backend ? backend.post(route, body) : post(route, body)),
      );
    }
    throw new HttpError(405, 'method not allowed');
  };

  const server: Server = createServer((request, response) => {
    oneOperation(() => handle(request, response)).catch(async (error: unknown) => {
      const own = backend?.errorStatus(error);
      if (own) {
        const message = error instanceof Error ? error.message : String(error);
        const { status, ...said } = own;
        return sendJson(response, status, { status: 'error', ...said, message });
      }
      const status =
        error instanceof HttpError
          ? error.status
          : error instanceof FileStoreError
            ? ({
                PERMISSION_DENIED: 403,
                ALREADY_EXISTS: 409,
                LOCKED: 423,
                PATH_NOT_ALLOWED: 400,
                FILE_BLOCKED: 409,
              }[error.code as string] ?? 500)
            : isRenderError(error)
              ? 422
              : 500;
      // A name a deleted document holds is said differently from one in use.
      const held = error instanceof FileStoreError ? error.held : undefined;
      const code =
        error instanceof FileStoreError || error instanceof HttpError || isRenderError(error)
          ? error.code
          : undefined;
      // A deck has no button to replace its file, so it is told something else.
      const heldDeck =
        held !== undefined &&
        (await store.find(held).then(
          (info) => info?.deck === true,
          () => false,
        ));
      // A file that cannot be read is not a folder that cannot be written.
      const unreadable =
        error instanceof FileStoreError && code === 'PERMISSION_DENIED' && !error.refusedWrite;
      sendJson(response, status, {
        status: 'error',
        code: held !== undefined ? 'NAME_HELD' : unreadable ? 'READ_DENIED' : code,
        ...(held === undefined ? {} : { held }),
        ...(heldDeck ? { heldDeck } : {}),
        message: error instanceof Error ? error.message : String(error),
      });
    });
  });

  return new Promise((resolve, reject) => {
    try {
      if (backend === undefined) {
        if (options.root === undefined) throw new Error('Docs Studio needs a folder or a backend');
        store = open(options.root);
        problems = createProblemChecker(store.root, options.problemWorker);
      }
    } catch (error) {
      reject(error);
      return;
    }
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}${prefix}`,
        port,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => void Promise.resolve(problems?.close()).then(() => done()));
          }),
      });
    });
  });
}
