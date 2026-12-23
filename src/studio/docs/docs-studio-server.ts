/**
 * Docs Studio server: a loopback-only app over the documents of one folder.
 *
 * The security model is Motion Studio's: it listens on 127.0.0.1 only, every
 * URL sits behind a random per-session path, requests with a foreign Host or
 * Origin are refused, writes need a session header, and nothing is fetched
 * from the network. Documents open in the same editable page the CLI writes,
 * framed by the app; the page's own CSP allows no connection, so Save travels
 * by `postMessage` to the app, which calls the store.
 */

import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { isDeckSpec } from '../../document/document-kind.js';
import {
  createFileDocumentStore,
  type FileDocumentInfo,
  type FileSaveResult,
  FileStoreError,
} from '../../document/file-store.js';
import { isRenderError } from '../../errors.js';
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
import { deckRepairSteps, deckSteps } from './docs-deck-advice.js';
import { absent, draftKeyFor, draftLocation, goneDocuments, pinLocation } from './docs-drafts.js';
import { importEditablePage } from './docs-import.js';
import {
  createProblemChecker,
  LARGE_BYTES,
  type ProblemChecker,
  type Problems,
} from './docs-problems.js';
import { DOCS_STUDIO_JS } from './docs-studio-client.js';
import { DOCS_STUDIO_CSS, DOCS_STUDIO_HTML } from './docs-studio-page.js';
import { STARTER_TEXT } from './docs-studio-strings.js';

export interface DocsStudioOptions extends DocsCompileOptions {
  /** The approved folder. */
  root: string;
  /** Only these documents, when single files were opened by name. */
  only?: readonly string[];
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

class HttpError extends Error {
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
  body: string,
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

function text(value: unknown, name: string): string {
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

const slug = (value: string) =>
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

  const open = () =>
    createFileDocumentStore({
      root: options.root,
      ...(options.only === undefined ? {} : { only: options.only }),
      large: {
        bytes: LARGE_BYTES,
        mayParse: (path) => problems.valid(path),
        invalid: (path) => problems.invalid(path),
      },
    });
  let store: ReturnType<typeof open>;
  let problems: ProblemChecker;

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

  /** Studio edits and shows pages; a deck is refused with what does both. */
  async function assertPage({
    document,
    path,
  }: Awaited<ReturnType<typeof loadDocument>>): Promise<void> {
    if (!isDeckSpec(document.spec)) return;
    const info = (await store.find(document.id)) as FileDocumentInfo;
    const [outline, patch, render] = deckSteps(store.root, info, titleOfDeck(document.spec));
    throw new HttpError(
      409,
      `${path} is a slide deck, which Docs Studio does not open. See what it holds with \`${outline}\`, change it with \`${patch}\`, and render it with \`${render}\``,
      'DECK_DOCUMENT',
    );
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
    return { ...now, commands: deckSteps(store.root, now, titleOfDeck(document.spec)) };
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
    await assertPage(loaded);
    const html = await compileEditableDocument(store, loaded, {
      ...options,
      documentId: await draftKeyFor(store, id),
      served: true,
    });
    // A file with no locale of its own shows the editor in the app's language;
    // only the served page is marked, the document gains nothing.
    const follows =
      (loaded.document.spec as { meta?: { locale?: unknown } }).meta?.locale === undefined;
    const served =
      follows && language === 'vi' ? html.replace(/<html lang="[^"]*"/u, '<html lang="vi"') : html;
    const marker = serializeJsonForScript({
      follows,
      origin,
      base: loaded.document.revision.id,
      name: loaded.path,
      missing: absent(join(store.root, loaded.path)),
      gone: await goneDocuments(store, id),
    });
    const end = served.lastIndexOf('</body>');
    const marked = `${served.slice(0, end)}<script type="application/json" id="ak-edit-host">${marker}</script>\n${served.slice(end)}`;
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

  async function exportFile(response: ServerResponse, query: URLSearchParams) {
    const id = text(query.get('id'), 'id');
    await assertOpened(id, text(query.get('path'), 'path'));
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
    await assertPage(loaded);
    const kind = query.get('kind');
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
      const path = text(query.get('path'), 'path');
      if (path.split(/[\\/]/u).includes('..') || !/\.(ya?ml|json)$/iu.test(path)) {
        throw new HttpError(400, 'not a document path');
      }
      sendJson(response, 200, { stamp: problems.stamp(path) });
    },
    'api/document': async (response, query) => {
      const found = await store.find(text(query.get('id'), 'id'));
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
      const info = judged(found, wrong);
      sendJson(response, 200, {
        ...info,
        ...(info.deck ? await deckAnswer(info) : {}),
        stamp,
        ...(wrong?.total ? { problems: wrong.list, total: wrong.total } : {}),
      });
    },
    'api/history': async (response, query) => {
      const id = text(query.get('id'), 'id');
      await opened(id);
      const result = await store.revisions(id, { limit: 200 });
      if (!result.ok) throw new HttpError(404, result.message);
      sendJson(response, 200, { revisions: result.revisions });
    },
    'api/diff': async (response, query) => {
      const id = text(query.get('id'), 'id');
      await opened(id);
      const before = await loadDocument(store, id, text(query.get('revision'), 'revision'));
      const after = await loadDocument(store, id);
      sendJson(response, 200, describeChanges(before.document.spec, after.document.spec));
    },
    'api/view': async (response, query) => {
      const id = text(query.get('id'), 'id');
      await opened(id);
      const loaded = await loadDocument(store, id, query.get('revision') ?? undefined);
      await assertPage(loaded);
      sendPage(response, compilePublished(store, loaded, options));
    },
    'api/export': exportFile,
  };

  async function post(route: string, body: Record<string, unknown>) {
    if (route === 'api/create') {
      const path = text(body.path, 'path');
      const locale = body.lang === 'vi' ? 'vi' : 'en';
      const starter = STARTER_TEXT[locale];
      const title =
        typeof body.title === 'string' && body.title.trim() !== ''
          ? body.title.trim()
          : starter.title;
      const deep = tooDeep(path);
      if (deep) return deep;
      const result = await store.create({
        path,
        actor: ACTOR,
        spec: {
          version: 1,
          meta: { title, locale },
          blocks: [
            { type: 'hero', id: 'intro', title },
            { type: 'text', id: 'body', text: starter.body },
          ],
        },
      });
      return result.ok ? { status: 'saved', id: result.document.id } : saveReply(result);
    }
    if (route === 'api/import') {
      const imported = await importEditablePage(
        store,
        text(body.html, 'html'),
        text(body.path, 'path'),
      );
      return { status: 'saved', id: imported.id, rejected: imported.rejected };
    }
    const id = text(body.id, 'id');
    const refused = await misdirected(id, text(body.opened, 'opened'));
    if (refused) return refused;
    if (route === 'api/copy') return saveCopy(id, body.spec);
    if (route === 'api/rename') {
      const deep = tooDeep(text(body.path, 'path'));
      if (deep) return deep;
      const result = await store.rename(id, text(body.path, 'path'));
      return result.ok ? { status: 'saved', id: result.info.id } : saveReply(result);
    }
    if (route === 'api/recover') {
      return saveReply(await store.recoverHistory(id, { actor: ACTOR }));
    }
    const consent = body.overwrite === true ? { overwriteExternal: true } : {};
    const base = text(body.base, 'base');
    if (route === 'api/save') {
      return saveReply(
        await store.save({ id, spec: body.spec, baseRevision: base, actor: ACTOR, ...consent }),
      );
    }
    if (route === 'api/restore') {
      return saveReply(
        await restoreRevision(store, id, text(body.revision, 'revision'), {
          baseRevision: base,
          actor: ACTOR,
          ...consent,
        }),
      );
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
        return send(response, 200, 'text/html; charset=utf-8', DOCS_STUDIO_HTML, {
          'content-security-policy': STUDIO_CSP,
        });
      }
      if (route === 'app.js') {
        return send(response, 200, 'text/javascript; charset=utf-8', DOCS_STUDIO_JS);
      }
      if (route === 'app.css') {
        return send(response, 200, 'text/css; charset=utf-8', DOCS_STUDIO_CSS);
      }
      if (route.startsWith('page/')) {
        const path = text(url.searchParams.get('path'), 'path');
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
      return sendJson(response, 200, await post(route, await readJson(request)));
    }
    throw new HttpError(405, 'method not allowed');
  };

  const server: Server = createServer((request, response) => {
    handle(request, response).catch(async (error: unknown) => {
      const status =
        error instanceof HttpError
          ? error.status
          : error instanceof FileStoreError
            ? ({ PERMISSION_DENIED: 403, ALREADY_EXISTS: 409, LOCKED: 423, PATH_NOT_ALLOWED: 400 }[
                error.code as string
              ] ?? 500)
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
      sendJson(response, status, {
        status: 'error',
        code: held === undefined ? code : 'NAME_HELD',
        ...(held === undefined ? {} : { held }),
        ...(heldDeck ? { heldDeck } : {}),
        message: error instanceof Error ? error.message : String(error),
      });
    });
  });

  return new Promise((resolve, reject) => {
    try {
      store = open();
      problems = createProblemChecker(store.root, options.problemWorker);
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
            server.close(() => void problems.close().then(done));
          }),
      });
    });
  });
}
