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
import { compileDeck } from '../deck/html/compile.js';
import type { Diagnostic } from '../diagnostics.js';
import { isRenderError } from '../errors.js';
import { sha256Hex } from '../hash.js';
import { compile } from '../render/render.js';
import { buildThemeCatalog } from '../theme/theme-catalog.js';
import { isDeckSpec } from './document-kind.js';
import {
  confirmRequired,
  createDocumentService,
  DOCUMENT_SERVICE_LIMITS,
  type DocAnswer,
  type NextCall,
  refusal,
} from './document-service.js';
import type { DocumentActor, DocumentStore } from './document-types.js';
import { NOT_WRITABLE_NEXT, NOT_WRITABLE_OR_COPY_NEXT } from './document-types.js';
import { exportRefusal } from './export-guard.js';
import {
  createFileDocumentStore,
  type FileDocumentInfo,
  type FileDocumentStore,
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
  'dryRun',
  'allowOverflow',
];

export interface DocumentWorkspaceOptions {
  /** How this surface spells the option that lets a cut-off deck be exported. */
  overflowOption?: string;
  /** The approved directory: documents live in it and paths may not leave it. */
  root: string;
  actor: DocumentActor;
  home?: string;
  /** Defaults to the file store on `root`. */
  store?: DocumentStore;
  /** For a caller at this machine's shell: commands it is told name the folder. */
  namesRoot?: boolean;
  /** How a listing names a next call; defaults to the action and the id. */
  say?: (call: NextCall) => string;
}

/** The actions whose refusal by the folder leaves a change to make again. */
const CHANGES: ReadonlySet<string> = new Set(['create', 'patch', 'restore', 'undo', 'recover']);

const SPEC_OUT = /\.(?:ya?ml|json)$/iu;
const HTML_OUT = /\.html?$/iu;

/** What a copy of this deck spec carries that its audience copy drops, in words. */
function privateParts(spec: unknown): string[] {
  const deck = spec as { brand?: unknown; slides?: Array<Record<string, unknown>> };
  const slides = Array.isArray(deck.slides) ? deck.slides : [];
  const some = (key: string) => slides.some((slide) => slide[key] !== undefined);
  const objects = slides.flatMap((slide) =>
    Array.isArray(slide.objects) ? (slide.objects as Array<{ hidden?: unknown }>) : [],
  );
  return [
    some('notes') && 'speaker notes',
    some('sources') && 'sources',
    slides.some((slide) => slide.hidden === true) && 'hidden slides',
    objects.some((object) => object.hidden === true) && 'hidden objects',
    (some('duration') || some('section')) && 'timing and sections',
    some('narration') && 'narration',
    deck.brand !== undefined && 'the brand kit',
  ].filter((part) => typeof part === 'string');
}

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

/** A next call in the words of the surface that answers. */
type Say = (call: NextCall) => string;
const asCall: Say = ({ action, documentId }) =>
  documentId === undefined ? `${action} again` : `${action} ${String(documentId)}`;

/** What to do about a deck the list cannot show as ready. Pages keep their entries. */
function deckStep(info: FileDocumentInfo, say: Say): { note?: string } {
  if (info.deck !== true) return {};
  const get = say({ action: 'get', documentId: info.id });
  if (info.blocked !== undefined) {
    return { note: `${info.path} is ${info.blocked}, not a file: remove or move it, then ${get}` };
  }
  if (info.status === 'invalid') {
    return { note: `fix ${info.path}, or ${get} for the call that restores over it` };
  }
  if (info.status === 'missing') return { note: `${get} for the call that writes the file again` };
  if (info.status === 'damaged') return { note: `${get} for the call that recovers its history` };
  if (info.status === 'unreadable')
    return { note: `fix ${info.path}, then ${say({ action: 'list' })}` };
  return info.unparsed ? { note: `${get} to have this large file read` } : {};
}

export function createDocumentWorkspace(options: DocumentWorkspaceOptions): DocumentWorkspace {
  const root = realpathSync(options.root);
  if (!statSync(root).isDirectory()) throw new TypeError(`${options.root} is not a directory`);
  const files =
    options.store === undefined
      ? createFileDocumentStore({ root, namesRoot: options.namesRoot === true })
      : undefined;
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
          : deckStep(info, options.say ?? asCall)),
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
      const held = 'missing' in refused && refused.missing;
      const taken = 'document' in refused ? await files?.find(refused.document) : undefined;
      // A deck's refusal names the call that shows what holds the name.
      const next: NextCall | undefined =
        taken?.deck !== true
          ? undefined
          : held
            ? { action: 'history', documentId: taken.id }
            : { action: 'list' };
      return refusal(
        'DOC_FORBIDDEN',
        held
          ? (files as FileDocumentStore).sayHeld((refused as { document: string }).document)
          : `"${String(args.out)}" is a document; export to a name no document has`,
        next === undefined ? {} : { next },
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
      const compileOptions = {
        themeCatalog: buildThemeCatalog({
          cwd: root,
          home: options.home ?? root,
          discovery: true,
        }),
        modelResolver: createModelResolver(root),
        pointCloudResolver: createPointCloudResolver(root),
        localAssetCheck: createLocalAssetCheck(root),
      };
      // A deck's reading copy is built from its audience copy, without notes.
      text = isDeckSpec(at.spec)
        ? compileDeck(at.spec, {
            ...compileOptions,
            overflowOption: options.overflowOption ?? 'allowOverflow: true',
            ...(args.allowOverflow === true ? { allowOverflow: true } : {}),
          }).html
        : compile(at.spec, compileOptions).html;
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
    const held = !html && isDeckSpec(at.spec) ? privateParts(at.spec) : [];
    return {
      ok: true,
      documentId: at.documentId,
      revision: at.revision,
      ...(held.length === 0
        ? {}
        : {
            privateFields: held,
            note: `this is the full deck spec and holds private fields: ${held.join(', ')}. To show the deck to others, export .html`,
          }),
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
    // Only a patch can be previewed; anything else would really run.
    if (args.dryRun !== undefined && action !== 'patch') {
      return refusal('DOC_BAD_REQUEST', `${action} has no dryRun; nothing was done`);
    }
    if (args.allowOverflow !== undefined && action !== 'export') {
      return refusal('DOC_BAD_REQUEST', `${action} takes no allowOverflow; nothing was done`);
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
        // A deck that does not fit says which text is cut, and by how much.
        const found = error.details?.diagnostics;
        const errors = Array.isArray(found)
          ? (found as Diagnostic[]).filter((item) => item.severity === 'error')
          : [];
        return refusal('DOC_REJECTED', error.message, {
          diagnostics:
            errors.length > 0
              ? errors.slice(0, DOCUMENT_SERVICE_LIMITS.diagnostics)
              : [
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
