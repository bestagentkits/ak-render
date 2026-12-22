/**
 * The document actions on one approved directory, for the local MCP tool and
 * `ak-render document`. Every path an argument names must stay inside that
 * directory. Nothing here touches the network, and a reply never holds HTML:
 * an export writes a file and reports its path, size and hash.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, posix, relative } from 'node:path';
import { stringify } from 'yaml';
import { createLocalAssetCheck } from '../assets/local-asset-check.js';
import { createModelResolver } from '../assets/model-assets.js';
import { createPointCloudResolver } from '../assets/point-cloud-assets.js';
import { isRenderError } from '../errors.js';
import { sha256Hex } from '../hash.js';
import { compile } from '../render/render.js';
import { buildThemeCatalog } from '../theme/theme-catalog.js';
import {
  confirmRequired,
  createDocumentService,
  DOCUMENT_SERVICE_LIMITS,
  type DocAnswer,
  IDEMPOTENCY_KEYS,
  type IdempotencyLog,
  type IdempotencyRecord,
  refusal,
} from './document-service.js';
import type { DocumentActor, DocumentStore } from './document-types.js';
import { createFileDocumentStore, type FileDocumentStore } from './file-store.js';
import { atomicWrite, confine, FileStoreError, ownedDirectory } from './file-store-fs.js';

export const DOCUMENT_ACTIONS = [
  'create',
  'list',
  'get',
  'patch',
  'history',
  'diff',
  'restore',
  'undo',
  'export',
] as const;
export type DocumentAction = (typeof DOCUMENT_ACTIONS)[number];

export interface DocumentWorkspaceOptions {
  /** The approved directory: documents live in it and paths may not leave it. */
  root: string;
  actor: DocumentActor;
  home?: string;
  /** Defaults to the file store on `root`. */
  store?: DocumentStore;
}

const SPEC_OUT = /\.(?:ya?ml|json)$/iu;
const HTML_OUT = /\.html?$/iu;

/**
 * The absolute path of an export target inside `root`. Hidden names are
 * refused so a call cannot reach the store's history or a configuration file;
 * `confine` refuses links that lead out. Folders are made only with `create`,
 * so that a refused export leaves nothing behind.
 */
function exportTarget(root: string, value: unknown, create = false): string {
  const segments =
    typeof value === 'string' && !isAbsolute(value) && !value.includes('\\')
      ? value.split('/').filter((segment) => segment !== '.' && segment !== '')
      : [];
  if (segments.length === 0 || segments.some((segment) => segment.startsWith('.'))) {
    throw new FileStoreError(
      'PATH_NOT_ALLOWED',
      '"out" must be a visible file path inside the approved directory',
    );
  }
  return confine(root, segments.join('/'), create);
}

const REVISION_NAME = /^(\d{8})-(r-[a-z0-9]+)\.json$/u;

function sequencesAt(root: string, path: string): Map<string, number> {
  const folder = join(root, dirname(path), '.ak-docs', basename(path), 'revisions');
  let names: string[] = [];
  try {
    names = readdirSync(folder);
  } catch {
    // No history yet.
  }
  const found = new Map<string, number>();
  for (const name of names) {
    const match = REVISION_NAME.exec(name);
    if (match !== null) found.set(match[2] as string, Number(match[1]));
  }
  return found;
}

/**
 * The file store, saying where the old file went when a save could not keep
 * its layout. The store names that copy by the hash of its bytes.
 */
function reportingBackups(root: string, files: FileDocumentStore): DocumentStore {
  return {
    ...files,
    async save(request) {
      const info = await files.find(request.id);
      let held: string | undefined;
      try {
        if (info !== undefined) held = readFileSync(join(root, info.path), 'utf8');
      } catch {
        // No file to keep a copy of.
      }
      const saved = await files.save(request);
      if (!saved.ok || saved.preserved || info === undefined || held === undefined) return saved;
      const name = `${(await sha256Hex(held)).slice(0, 16)}${extname(info.path)}`;
      const backup = posix.join(
        posix.dirname(info.path),
        '.ak-docs',
        basename(info.path),
        'backup',
        name,
      );
      return existsSync(join(root, backup)) ? { ...saved, backup } : saved;
    },
  };
}

/** Keyed outcomes on disk, so a retry from a new process still replays. */
export function createFileIdempotencyLog(root: string): IdempotencyLog {
  const folder = join(root, '.ak-docs');
  const file = join(folder, 'idempotency.json');
  const readAll = (): [string, IdempotencyRecord][] => {
    try {
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      return Array.isArray(value) ? (value as [string, IdempotencyRecord][]) : [];
    } catch {
      // Missing or damaged: a retry then meets the revision check instead.
      return [];
    }
  };
  return {
    get: (key) => readAll().find(([known]) => known === key)?.[1],
    set: (key, record) => {
      const entries = readAll().filter(([known]) => known !== key);
      entries.push([key, record]);
      ownedDirectory(folder);
      atomicWrite(file, JSON.stringify(entries.slice(-IDEMPOTENCY_KEYS)));
    },
  };
}

export interface DocumentWorkspace {
  run(args: Record<string, unknown>): Promise<DocAnswer>;
}

export function createDocumentWorkspace(options: DocumentWorkspaceOptions): DocumentWorkspace {
  const root = realpathSync(options.root);
  if (!statSync(root).isDirectory()) throw new TypeError(`${options.root} is not a directory`);
  const files = options.store === undefined ? createFileDocumentStore({ root }) : undefined;
  const service = createDocumentService({
    store: options.store ?? reportingBackups(root, files as FileDocumentStore),
    actor: options.actor,
    idempotency: createFileIdempotencyLog(root),
    ...(files === undefined ? {} : { sequences }),
  });

  /** The store names each revision file `<number>-<revision id>.json`. */
  async function sequences(id: string): Promise<Map<string, number>> {
    const info = await files?.find(id);
    return info === undefined ? new Map() : sequencesAt(root, info.path);
  }

  async function list(args: Record<string, unknown>): Promise<DocAnswer> {
    if (files === undefined) return refusal('DOC_BAD_REQUEST', 'this store cannot list documents');
    const { pageDefault, pageMax } = DOCUMENT_SERVICE_LIMITS;
    const limit = args.limit === undefined ? pageDefault : Number(args.limit);
    const from = args.cursor === undefined ? 0 : Number(args.cursor);
    if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(from) || from < 0) {
      return refusal('DOC_BAD_REQUEST', 'limit and cursor must be whole numbers');
    }
    const all = await files.list(
      typeof args.query === 'string' ? { query: args.query.slice(0, 200) } : {},
    );
    const end = from + Math.min(limit, pageMax);
    return {
      ok: true,
      documents: all.slice(from, end).map((info) => ({
        documentId: info.id,
        path: info.path,
        title: info.title,
        headRevision: Math.max(info.revisions, ...sequencesAt(root, info.path).values()),
        status: info.status,
      })),
      ...(end < all.length ? { nextCursor: String(end) } : {}),
    };
  }

  /**
   * Whether writing `out` would replace a document, under this or any other
   * name of its file. Only a save may change one, so no confirm allows it.
   */
  async function isDocument(out: string): Promise<boolean> {
    const identity = (path: string) => {
      const found = statSync(path, { bigint: true, throwIfNoEntry: false });
      return found === undefined ? undefined : `${found.dev}:${found.ino}`;
    };
    const target = identity(out);
    for (const info of (await files?.list()) ?? []) {
      const path = join(root, info.path);
      if (path === out || (target !== undefined && identity(path) === target)) return true;
    }
    return false;
  }

  async function exportFile(args: Record<string, unknown>): Promise<DocAnswer> {
    const out = exportTarget(root, args.out);
    const extension = extname(out).toLowerCase();
    const html = HTML_OUT.test(out);
    if (!html && !SPEC_OUT.test(out)) {
      return refusal('DOC_BAD_REQUEST', '"out" must end in .yaml, .yml, .json, .html or .htm');
    }
    if (await isDocument(out)) {
      return refusal(
        'DOC_FORBIDDEN',
        `"${String(args.out)}" is a document; export to a name no document has`,
      );
    }
    const next = { ...args, action: 'export' };
    const exists = existsSync(out);
    if (args.confirm !== true) {
      if (exists) return confirmRequired('overwriting an existing file', next);
      // The reading copy is the file made to be sent to other people.
      if (html) return confirmRequired('a reading copy for sharing', next);
    }
    const at = await service.specAt(args);
    if (!at.ok) return at;
    let text: string;
    if (html) {
      // A clean page: the compiler's ordinary output, with no editor or history.
      text = compile(at.spec, {
        themeCatalog: buildThemeCatalog({
          cwd: root,
          home: options.home ?? root,
          discovery: true,
        }),
        modelResolver: createModelResolver(root),
        pointCloudResolver: createPointCloudResolver(root),
        localAssetCheck: createLocalAssetCheck(root),
      }).html;
    } else {
      text = extension === '.json' ? `${JSON.stringify(at.spec, null, 2)}\n` : stringify(at.spec);
    }
    exportTarget(root, args.out, true);
    // A file that appeared since the check is not replaced without consent.
    atomicWrite(out, text, () => {
      if (!exists && existsSync(out))
        throw new FileStoreError('ALREADY_EXISTS', `${args.out} exists`);
    });
    return {
      ok: true,
      documentId: at.documentId,
      revision: at.revision,
      out: relative(root, out),
      bytes: Buffer.byteLength(text),
      hash: `sha256:${await sha256Hex(text)}`,
    };
  }

  return {
    async run(args) {
      const action = args.action as DocumentAction;
      if (!DOCUMENT_ACTIONS.includes(action)) {
        return refusal('DOC_BAD_REQUEST', `action must be one of ${DOCUMENT_ACTIONS.join(', ')}`);
      }
      try {
        switch (action) {
          case 'list':
            return await list(args);
          case 'export':
            return await exportFile(args);
          default:
            return await service[action](args);
        }
      } catch (error) {
        if (error instanceof FileStoreError) {
          return refusal(
            error.code === 'PATH_NOT_ALLOWED' ? 'DOC_FORBIDDEN' : 'DOC_REJECTED',
            error.message,
          );
        }
        if (isRenderError(error)) {
          return refusal('DOC_REJECTED', error.message, {
            diagnostics: [
              {
                code: error.code,
                severity: 'error',
                message: error.message,
                path: error.path ?? '$',
              },
            ],
          });
        }
        throw error;
      }
    },
  };
}
