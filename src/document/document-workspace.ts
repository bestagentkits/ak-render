/**
 * The document actions on one approved directory, for the local MCP tool and
 * `ak-render document`. Every path an argument names must stay inside that
 * directory. Nothing here touches the network, and a reply never holds HTML:
 * an export writes a file and reports its path, size and hash.
 */

import { existsSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, sep } from 'node:path';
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
  refusal,
} from './document-service.js';
import type { DocumentActor, DocumentStore } from './document-types.js';
import { NOT_WRITABLE_NEXT, NOT_WRITABLE_OR_COPY_NEXT } from './document-types.js';
import { exportRefusal } from './export-guard.js';
import {
  createFileDocumentStore,
  type FileDocumentStore,
  heldMessage,
  UNVERSIONED_NEXT,
} from './file-store.js';
import { atomicWrite, confine, FileStoreError, oneOperation } from './file-store-fs.js';

export const DOCUMENT_ACTIONS = [
  'create',
  'list',
  'get',
  'patch',
  'history',
  'diff',
  'restore',
  'undo',
  'recover',
  'export',
] as const;
export type DocumentAction = (typeof DOCUMENT_ACTIONS)[number];

/** Every argument an action may be sent; the tool schema lists the same. */
export const DOCUMENT_ARGUMENTS: readonly string[] = [
  'action',
  'documentId',
  'baseRevision',
  'ops',
  'spec',
  'query',
  'blocks',
  'includeSpec',
  'summary',
  'idempotencyKey',
  'revision',
  'from',
  'to',
  'limit',
  'cursor',
  'out',
  'confirm',
];

export interface DocumentWorkspaceOptions {
  /** The approved directory: documents live in it and paths may not leave it. */
  root: string;
  actor: DocumentActor;
  home?: string;
  /** Defaults to the file store on `root`. */
  store?: DocumentStore;
}

/** The actions whose refusal by the folder leaves a change to make again. */
const CHANGES: ReadonlySet<string> = new Set(['create', 'patch', 'restore', 'undo', 'recover']);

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

export interface DocumentWorkspace {
  run(args: Record<string, unknown>): Promise<DocAnswer>;
}

export function createDocumentWorkspace(options: DocumentWorkspaceOptions): DocumentWorkspace {
  const root = realpathSync(options.root);
  if (!statSync(root).isDirectory()) throw new TypeError(`${options.root} is not a directory`);
  const files = options.store === undefined ? createFileDocumentStore({ root }) : undefined;
  const service = createDocumentService({
    store: options.store ?? (files as FileDocumentStore),
    actor: options.actor,
    ...(files === undefined
      ? {}
      : {
          sequences: (id) => files.sequences(id),
          snapshot: (id) => files.snapshot(id),
          findKey: (id, key) => files.findIdempotent(id, key),
          usedIds: (id) => files.usedIds(id),
          damaged: async (id) => (await files.find(id))?.status === 'damaged',
          fileState: (id) => files.find(id),
          recover: (id, actor) => files.recoverHistory(id, { actor }),
        }),
  });

  async function list(args: Record<string, unknown>): Promise<DocAnswer> {
    if (files === undefined) return refusal('DOC_BAD_REQUEST', 'this store cannot list documents');
    const { pageDefault, pageMax } = DOCUMENT_SERVICE_LIMITS;
    const limit = args.limit === undefined ? pageDefault : Number(args.limit);
    const from = args.cursor === undefined ? 0 : Number(args.cursor);
    if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(from) || from < 0) {
      return refusal('DOC_BAD_REQUEST', 'limit and cursor must be whole numbers');
    }
    const count = Math.min(limit, pageMax);
    // One look at the folder serves the page; outside edits on it are recorded.
    const all = await files.list({
      ...(typeof args.query === 'string' ? { query: args.query.slice(0, 200) } : {}),
      record: { from, count },
    });
    const end = from + count;
    const documents = all.slice(from, end).map((info) => ({
      documentId: info.id,
      path: info.path,
      title: info.title,
      headRevision: info.headRevision,
      status: info.status,
      ...(info.reason === undefined ? {} : { reason: info.reason }),
      ...(info.note !== undefined
        ? { note: info.note }
        : info.unversioned
          ? { note: UNVERSIONED_NEXT }
          : {}),
    }));
    return {
      ok: true,
      documents,
      ...(end < all.length ? { nextCursor: String(end) } : {}),
    };
  }

  async function exportFile(args: Record<string, unknown>): Promise<DocAnswer> {
    const out = exportTarget(root, args.out);
    const extension = extname(out).toLowerCase();
    const html = HTML_OUT.test(out);
    if (!html && !SPEC_OUT.test(out)) {
      return refusal('DOC_BAD_REQUEST', '"out" must end in .yaml, .yml, .json, .html or .htm');
    }
    if (statSync(out, { throwIfNoEntry: false })?.isDirectory() === true) {
      return refusal('DOC_BAD_REQUEST', `"${String(args.out)}" is a folder; name a file`);
    }
    const refused = files === undefined ? undefined : await exportRefusal(files, out, html);
    if (refused !== undefined) {
      return refusal(
        'DOC_FORBIDDEN',
        'missing' in refused && refused.missing
          ? heldMessage(refused.document)
          : `"${String(args.out)}" is a document; export to a name no document has`,
      );
    }
    // Asked first, so that no approval is sought for what would be refused.
    const at = await service.specAt(args);
    if (!at.ok) return at;
    const exists = existsSync(out);
    // The reading copy is the file made to be sent to other people.
    const needs = exists ? 'overwriting an existing file' : 'a reading copy for sharing';
    if (args.confirm !== true && (exists || html)) {
      return confirmRequired(at.warning === undefined ? needs : `${at.warning}. ${needs}`, {
        action: 'get',
        documentId: at.documentId,
      });
    }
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
    const stillFree = () => {
      if (!exists && existsSync(out))
        throw new FileStoreError('ALREADY_EXISTS', `${args.out} exists`);
    };
    // A spec copy is a document of its own, never the old one under a new name.
    let kept: string | false = false;
    if (!html && files !== undefined) {
      stillFree();
      kept = await files.writeExport(
        relative(files.root, out).split(sep).join('/'),
        at.spec,
        options.actor,
        // Only a file that was there, and confirmed above, may be replaced.
        exists,
      );
    }
    if (kept === false) atomicWrite(out, text, stillFree);
    else text = kept;
    return {
      ok: true,
      documentId: at.documentId,
      revision: at.revision,
      ...(at.warning === undefined ? {} : { file: at.file, warning: at.warning }),
      out: relative(root, out).split(sep).join('/'),
      bytes: Buffer.byteLength(text),
      hash: `sha256:${await sha256Hex(text)}`,
    };
  }

  /** Offers a copy elsewhere only for a create or a patch of a file that is there. */
  async function offerCopy(answer: DocAnswer, args: Record<string, unknown>): Promise<DocAnswer> {
    const { action, documentId } = args;
    if (answer.ok || (action !== 'create' && action !== 'patch')) return answer;
    const { message } = answer;
    if (!message.includes(NOT_WRITABLE_NEXT) || typeof documentId !== 'string') return answer;
    const info = await files?.find(documentId);
    if (info === undefined || info.blocked !== undefined) return answer;
    if (info.status === 'missing' || info.file === 'missing') return answer;
    return { ...answer, message: message.replace(NOT_WRITABLE_NEXT, NOT_WRITABLE_OR_COPY_NEXT) };
  }

  async function perform(args: Record<string, unknown>): Promise<DocAnswer> {
    const action = args.action as DocumentAction;
    if (!DOCUMENT_ACTIONS.includes(action)) {
      return refusal('DOC_BAD_REQUEST', `action must be one of ${DOCUMENT_ACTIONS.join(', ')}`);
    }
    const unknown = Object.keys(args).filter(
      (name) => args[name] !== undefined && !DOCUMENT_ARGUMENTS.includes(name),
    );
    if (unknown.length > 0) {
      const named = unknown.join(', ');
      return refusal('DOC_BAD_REQUEST', `unknown argument ${named}; nothing was done`);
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
        // Advice about the folder only where a write was refused; a file
        // that cannot be read is named by the error itself.
        const next =
          error.refusedWrite && CHANGES.has(action) && !error.message.includes(NOT_WRITABLE_NEXT)
            ? `; ${NOT_WRITABLE_NEXT}`
            : '';
        return refusal(
          error.code === 'PATH_NOT_ALLOWED'
            ? 'DOC_FORBIDDEN'
            : error.code === 'FILE_BLOCKED'
              ? 'DOC_FILE_MISSING'
              : 'DOC_REJECTED',
          `${error.message}${next}`,
          error.code === 'IO_ERROR' ? { next: { action: 'list' } } : {},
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
  }

  return { run: (args) => oneOperation(async () => offerCopy(await perform(args), args)) };
}
