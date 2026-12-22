/**
 * Canvas Studio server: a loopback-only editor over the design files of one
 * folder. The page, its assets and the API share one origin on 127.0.0.1
 * behind a random path, so another site in the same browser can neither read
 * the designs nor save over them. Requests with a foreign Host or Origin
 * header are refused.
 */
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { runCommands } from '../../design/commands/apply.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { parseDesign } from '../../design/parse.js';
import { designHash, serializeDesign } from '../../design/serialize.js';
import type { DesignDocument } from '../../design/types.js';
import { stableHash } from '../../hash.js';
import type { FontDecompressors } from '../text/font-container.js';
import { canvasFontFaceCss } from '../text/font-face.js';
import { BUNDLED_FACES, documentFonts } from '../text/fonts.js';
import { nodeDecompressors } from '../text/node-fonts.js';
import { CANVAS_STUDIO_RUNTIME } from './canvas-studio-runtime.generated.js';
import { type FileList, fontTableKey, type LoadedFile, type SaveError } from './model/protocol.js';
import { STUDIO_CSS } from './studio-css.js';
import {
  assertWritable,
  confine,
  nodeIo,
  readDesignBytes,
  readDesignFile,
  reason,
  StudioFileError,
  type StudioIo,
  searchDesignFiles,
} from './studio-files.js';
import { STUDIO_HTML } from './studio-page.js';

export interface CanvasStudioOptions {
  /** The folder whose design files may be read and written. */
  root: string;
  /** A design in it to open first. */
  file?: string;
  /** Port on 127.0.0.1; 0 picks a free one. */
  port?: number;
  io?: StudioIo;
}

export interface CanvasStudio {
  /** The Studio URL, including its session path. */
  url: string;
  port: number;
  close(): Promise<void>;
}

/** A save carries the whole design, which may be escaped once more as JSON. */
const MAX_BODY_BYTES = DESIGN_LIMITS.sourceLength * 2;

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  'font-src data:',
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const FILE_STATUS = {
  PATH_REFUSED: 403,
  NOT_FOUND: 404,
  NO_FOLDER: 404,
  EXISTS: 409,
  TOO_LARGE: 413,
  READ_ONLY: 403,
  IO: 500,
} as const;

function send(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, {
    'content-type': `${type}; charset=utf-8`,
    'content-security-policy': CSP,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  response.end(body);
}

const json = (response: ServerResponse, status: number, value: unknown) =>
  send(response, status, 'application/json', JSON.stringify(value));

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/u.test(request.headers['content-type'] ?? ''))
    throw new HttpError(415, 'BAD_REQUEST', 'send application/json');
  const tooLarge = () => new HttpError(413, 'TOO_LARGE', 'the request is too large');
  // Refused before a byte of it is read, when the sender says how long it is.
  if (Number(request.headers['content-length'] ?? 0) > MAX_BODY_BYTES) throw tooLarge();
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += (chunk as Buffer).length;
    if (length > MAX_BODY_BYTES) throw tooLarge();
    chunks.push(chunk as Buffer);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'BAD_REQUEST', 'the body is not JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new HttpError(400, 'BAD_REQUEST', 'the body is not an object');
  return value as Record<string, unknown>;
}

function parsed(source: string): DesignDocument {
  const result = parseDesign(source);
  if (result.ok) return result.document;
  const first = result.diagnostics.find((d) => d.severity === 'error') ?? result.diagnostics[0];
  throw new HttpError(
    422,
    first?.code ?? 'DESIGN_INVALID',
    `${first?.path ? `${first.path}: ` : ''}${first?.message ?? 'the design is not valid'}`,
  );
}

/** The inflated tables of a design's own fonts, which the page cannot inflate at once itself. */
function fontTables(doc: DesignDocument): Array<[string, string]> {
  const tables = new Map<string, string>();
  const recording = (run: FontDecompressors['inflate']): FontDecompressors['inflate'] => {
    return (data, maxBytes) => {
      const out = run(data, maxBytes);
      tables.set(
        fontTableKey(Buffer.from(data).toString('base64')),
        Buffer.from(out).toString('base64'),
      );
      return out;
    };
  };
  documentFonts(doc, {
    inflate: recording(nodeDecompressors.inflate),
    brotli: recording(nodeDecompressors.brotli),
  });
  return [...tables];
}

function load(root: string, name: unknown): LoadedFile {
  const source = readDesignFile(confine(root, name));
  const doc = parsed(source);
  return {
    file: name as string,
    revision: designHash(doc),
    source,
    fontTables: fontTables(doc),
  };
}

/** The revision of what another writer left, or `''` when it cannot be read. */
function revisionOf(bytes: Buffer): string {
  try {
    return designHash(parsed(bytes.toString('utf8')));
  } catch {
    return '';
  }
}

/** Save over an existing file, only if it still holds what the editor started from. */
function save(root: string, io: StudioIo, body: Record<string, unknown>) {
  const path = confine(root, body.file);
  const start = readDesignBytes(path);
  const current = parsed(start.toString('utf8'));
  const revision = designHash(current);
  if (body.baseRevision !== revision) return { conflict: { head: revision } };
  let next: DesignDocument;
  if (typeof body.document === 'string' && body.commands === undefined) {
    next = parsed(body.document);
    if (next.id !== current.id)
      throw new HttpError(422, 'INVALID_DOCUMENT', 'a save keeps the id of the design');
  } else if (Array.isArray(body.commands) && body.document === undefined) {
    const applied = runCommands(current, body.commands as never, {}, current);
    if (!applied.ok) throw new HttpError(422, applied.code, applied.message);
    next = applied.document;
  } else throw new HttpError(400, 'BAD_REQUEST', 'send either document or commands');
  const saved = designHash(next);
  if (saved === revision) return { saved: { revision } };
  assertWritable(path);
  let moved: Buffer | undefined;
  try {
    // Bytes only, so that nothing slow stands between this look and the rename.
    io.replace(path, serializeDesign(next), () => {
      const now = readDesignBytes(path);
      if (!now.equals(start)) {
        moved = now;
        throw new Error('the file changed while saving');
      }
    });
  } catch (error) {
    if (moved !== undefined) return { conflict: { head: revisionOf(moved) } };
    throw new StudioFileError('IO', `the file was not written: ${reason(error)}`);
  }
  return { saved: { revision: saved } };
}

/** Write a new file with a new document id. An existing file is never replaced. */
function saveAs(root: string, io: StudioIo, body: Record<string, unknown>) {
  let path: string;
  try {
    path = confine(root, body.file);
  } catch (error) {
    // Nothing was there to go missing: the name asks for a folder that is not.
    if (error instanceof StudioFileError && error.code === 'NOT_FOUND')
      throw new StudioFileError('NO_FOLDER', error.message);
    throw error;
  }
  if (typeof body.document !== 'string')
    throw new HttpError(400, 'BAD_REQUEST', 'send the document');
  const doc = { ...parsed(body.document), id: `design-${randomBytes(8).toString('hex')}` };
  try {
    io.create(path, serializeDesign(doc));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new StudioFileError('EXISTS', 'a file with that name is already there');
    throw new StudioFileError('IO', `the file was not written: ${reason(error)}`);
  }
  return { saved: load(root, body.file) };
}

/** A word as the person's shell reads it. */
function quoted(word: string): string {
  if (/^[\w@%+=:,./\\-]+$/u.test(word)) return word;
  return process.platform === 'win32' ? `"${word}"` : `'${word.replaceAll("'", "'\\''")}'`;
}

/** The port is named, since the browser keeps drafts for one address only. */
const restartCommand = (target: string, port: number) =>
  `ak-render canvas studio ${quoted(target)} --port ${port}`;

/** Start the Studio. Resolves once it listens. */
export async function startCanvasStudio(options: CanvasStudioOptions): Promise<CanvasStudio> {
  const root = realpathSync(options.root);
  const io = options.io ?? nodeIo;
  const open = options.file;
  // The file that was asked for opens, or the Studio says why and does not start.
  if (open !== undefined) {
    try {
      load(root, open);
    } catch (error) {
      throw new Error(`${open}: ${(error as Error).message}`);
    }
  }
  const session = randomBytes(16).toString('hex');
  const base = `/studio/${session}/`;
  let fontCss: string | undefined;
  let port = 0;

  /** The folder's designs, with the named one even where the walk does not reach it. */
  const listed = () => {
    const { files, truncated } = searchDesignFiles(root);
    return {
      files: open === undefined || files.includes(open) ? files : [...files, open].sort(),
      truncated,
    };
  };

  const route = async (request: IncomingMessage, response: ServerResponse) => {
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const host = request.headers.host ?? '';
    if (!hosts.includes(host)) throw new HttpError(421, 'BAD_HOST', 'unexpected Host header');
    const origin = request.headers.origin;
    if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`))
      throw new HttpError(403, 'BAD_ORIGIN', 'unexpected Origin header');
    const url = new URL(request.url ?? '/', `http://${host}`);
    if (!url.pathname.startsWith(base)) throw new HttpError(404, 'NO_SESSION', 'no such page');
    const path = url.pathname.slice(base.length);
    if (request.method === 'GET') {
      if (path === '') return send(response, 200, 'text/html', STUDIO_HTML);
      if (path === 'runtime.js')
        return send(response, 200, 'text/javascript', CANVAS_STUDIO_RUNTIME);
      if (path === 'studio.css') return send(response, 200, 'text/css', STUDIO_CSS);
      if (path === 'fonts.css') {
        fontCss ??= canvasFontFaceCss([...new Set(BUNDLED_FACES.map((face) => face.family))]);
        return send(response, 200, 'text/css', fontCss);
      }
      if (path === 'api/files') {
        const list: FileList = {
          root: basename(root),
          folder: stableHash(root),
          ...listed(),
          restart: restartCommand(open === undefined ? root : join(root, open), port),
        };
        if (open !== undefined) list.open = open;
        return json(response, 200, list);
      }
      if (path === 'api/doc') return json(response, 200, load(root, url.searchParams.get('file')));
    } else if (request.method === 'POST') {
      // A header another origin cannot set without a preflight this server never grants.
      if (request.headers['x-ak-studio'] !== session)
        throw new HttpError(403, 'BAD_TOKEN', 'missing or wrong session header');
      if (path === 'api/save') {
        const reply = save(root, io, await readBody(request));
        return json(response, 'conflict' in reply ? 409 : 200, reply);
      }
      if (path === 'api/save-as')
        return json(response, 200, saveAs(root, io, await readBody(request)));
    }
    throw new HttpError(404, 'NOT_FOUND', 'no such page');
  };

  const server: Server = createServer((request, response) => {
    route(request, response).catch((error: unknown) => {
      const [status, failure]: [number, SaveError] =
        error instanceof HttpError
          ? [error.status, { code: error.code, message: error.message }]
          : error instanceof StudioFileError
            ? [FILE_STATUS[error.code], { code: error.code, message: error.message }]
            : [500, { code: 'INTERNAL', message: 'the Studio server failed' }];
      if (response.headersSent) response.end();
      else json(response, status, { error: failure });
    });
  });
  await new Promise<void>((done, failed) => {
    server.once('error', failed);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', failed);
      done();
    });
  });
  port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}${base}`,
    port,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
