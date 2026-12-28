/**
 * `DocumentStore` over Cloud Docs.
 *
 * Local ids cannot hold `_`, so the cloud `doc_…` id appears as `doc-…`.
 * A cloud revision number is the revision id. `revision.hash` is the hash the
 * service recorded (`sha256:…`); never compare it with the local `specHash`.
 * Cloud assigns document ids, so a new document is made with `create`, not by
 * saving with a null base.
 *
 * One user action has one idempotency key. A write whose answer was lost (no
 * network, a 503) keeps its key, so doing the same action again replays the
 * first outcome instead of writing twice or reporting a false conflict.
 */

import { prepareDocumentSpec } from '../document/document-spec.js';
import type {
  DocumentStore,
  ListRevisionsResult,
  LoadResult,
  RevisionMeta,
  SaveRequest,
  SaveResult,
  StoreError,
  StoreErrorCode,
} from '../document/document-types.js';
import type { JsonValue } from '../json.js';
import { CURRENT_SPEC_VERSION } from '../spec/migrate.js';
import type {
  CloudBundle,
  CloudDocumentAnswer,
  CloudDocumentRow,
  CloudDocumentsClient,
  CloudRevision,
} from './cloud-documents-client.js';
import { CloudDocumentError } from './cloud-errors.js';

export interface CloudPermissions {
  deck?: boolean;
  role?: string;
  canExport?: boolean;
}

const permissions = (answer: CloudDocumentAnswer): CloudPermissions =>
  answer.deck === true
    ? { deck: true, role: answer.role ?? 'viewer', canExport: answer.canExport === true }
    : {};

export interface CloudDocumentInfo extends CloudPermissions {
  id: string;
  title: string;
  head: number;
  updatedAt: string;
  workspaceId?: string;
}

export interface CloudSaveConflict extends StoreError {
  /** Top-level block keys the other side changed. */
  changedBlocks?: string[];
  changedFrame?: boolean;
}

/** A save, saying when it only replayed an earlier create. */
export type CloudSaveResult = SaveResult & {
  /** The content was already made into this document; nothing new was created. */
  replayed?: true;
  /** That document has since been deleted, or access to it ended. */
  replayGone?: true;
};

export interface CloudStoreOptions {
  /** List and create in this Workspace instead of the caller's own documents. */
  workspaceId?: string;
  newKey?: () => string;
}

export type CloudDocumentStore = ReturnType<typeof createCloudDocumentStore>;

export const localId = (id: string): string => id.replace(/^doc_/u, 'doc-');
export const cloudId = (id: string): string => id.replace(/^doc-/u, 'doc_');

/** A title from the spec, for the service stores `Untitled` when only `meta.title` is set. */
function specTitle(spec: unknown): string | undefined {
  const value = spec as { title?: unknown; meta?: { title?: unknown } } | null;
  const title = value?.title ?? value?.meta?.title;
  return typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined;
}

const specVersion = (spec: unknown): number => {
  const version = (spec as { version?: unknown } | null)?.version;
  return typeof version === 'number' ? version : CURRENT_SPEC_VERSION;
};

function revisionMeta(
  id: string,
  record: CloudRevision,
  version = CURRENT_SPEC_VERSION,
): RevisionMeta {
  const message =
    record.summary !== ''
      ? record.summary
      : record.restoredFrom === undefined
        ? undefined
        : `restored ${record.restoredFrom}`;
  return {
    id: String(record.revision),
    documentId: id,
    parent: record.baseRevision > 0 ? String(record.baseRevision) : null,
    hash: record.specHash,
    specVersion: version,
    actor: { kind: record.actor.via === 'agent' ? 'agent' : 'person' },
    at: record.at,
    ...(message === undefined ? {} : { message }),
  };
}

const failure = (
  code: StoreErrorCode,
  message: string,
  diagnostics: StoreError['diagnostics'] = [],
): StoreError => ({
  ok: false,
  code,
  message,
  diagnostics,
});

const revisionNumber = (value: string): number | undefined =>
  /^[1-9]\d{0,8}$/u.test(value) ? Number(value) : undefined;

export function createCloudDocumentStore(
  source: CloudDocumentsClient,
  options: CloudStoreOptions = {},
) {
  const client = source.scoped(options.workspaceId);
  const newKey = options.newKey ?? (() => crypto.randomUUID());
  /** Keys of actions whose outcome is unknown. */
  const pending = new Map<string, string>();
  /** Titles read from specs, only to name `Untitled` rows; dropped when access ends. */
  const titles = new Map<string, string>();

  async function once<T>(action: string, run: (key: string) => Promise<T>): Promise<T> {
    const key = pending.get(action) ?? newKey();
    pending.set(action, key);
    try {
      const value = await run(key);
      pending.delete(action);
      return value;
    } catch (error) {
      if (!(error instanceof CloudDocumentError && error.transient)) pending.delete(action);
      throw error;
    }
  }

  /** The refusals a store answers as values; everything else is thrown. */
  async function answered<T>(id: string, run: () => Promise<T>): Promise<T | CloudSaveConflict> {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof CloudDocumentError)) throw error;
      if (error.status === 403 || error.status === 404) titles.delete(id);
      if (error.code === 'DOC_NOT_FOUND') return failure('DOCUMENT_NOT_FOUND', error.message);
      if (error.code === 'DOC_REJECTED') {
        return failure('INVALID_DOCUMENT', error.message, error.details.diagnostics);
      }
      if (error.code !== 'DOC_CONFLICT') throw error;
      const current = error.details.currentRevision ?? 0;
      let head: RevisionMeta = {
        id: String(current),
        documentId: id,
        parent: null,
        hash: '',
        specVersion: CURRENT_SPEC_VERSION,
        actor: { kind: 'person' },
        at: '',
      };
      try {
        const newest = (await client.history(cloudId(id), { limit: 1 })).revisions[0];
        if (newest !== undefined) head = revisionMeta(id, newest);
      } catch {
        // The conflict is the answer; who made the head is only extra.
      }
      return {
        ...failure('REVISION_CONFLICT', error.message),
        head,
        ...(error.details.changedBlocks === undefined
          ? {}
          : { changedBlocks: error.details.changedBlocks }),
        ...(error.details.changedFrame === true ? { changedFrame: true } : {}),
      };
    }
  }

  const info = (row: CloudDocumentRow, spec?: unknown): CloudDocumentInfo => {
    const id = localId(row.documentId);
    const fromSpec = specTitle(spec);
    if (fromSpec !== undefined) titles.set(id, fromSpec);
    const stored = row.title === undefined || row.title === 'Untitled' ? undefined : row.title;
    return {
      id,
      title: stored ?? titles.get(id) ?? row.title ?? 'Title hidden (no content access)',
      head: row.headRevision,
      updatedAt: row.updatedAt,
      ...(row.owner?.workspaceId === undefined ? {} : { workspaceId: row.owner.workspaceId }),
    };
  };

  function saved(id: string, answer: CloudDocumentAnswer, spec: JsonValue): SaveResult {
    if (answer.revision === undefined) {
      throw new CloudDocumentError('BAD_RESPONSE', 'Cloud saved without naming a revision.');
    }
    info(answer.document, spec);
    return {
      ok: true,
      document: { id, spec, revision: revisionMeta(id, answer.revision, specVersion(spec)) },
      unchanged: answer.unchanged === true,
      diagnostics: [],
    };
  }

  async function createIn(
    spec: unknown,
    workspaceId: string | undefined,
    message: string | undefined,
    key?: string,
  ): Promise<CloudSaveResult> {
    const prepared = prepareDocumentSpec(spec);
    if (!prepared.ok || prepared.spec === undefined) {
      return failure('INVALID_DOCUMENT', 'the spec does not validate', prepared.diagnostics);
    }
    const body = prepared.spec;
    const send = async (idempotencyKey: string): Promise<CloudSaveResult> => {
      const answer = await client.create({
        spec: body,
        idempotencyKey,
        ...(message === undefined ? {} : { summary: message.slice(0, 200) }),
        ...(workspaceId === undefined ? {} : { workspaceId }),
      });
      // A replayed create names the document but no revision: read the first back.
      const replayed = answer.revision === undefined;
      let { revision } = answer;
      if (replayed) {
        try {
          revision = (await client.get(answer.document.documentId, { revision: 1 })).revision;
        } catch (error) {
          if (!(error instanceof CloudDocumentError && error.code === 'DOC_NOT_FOUND')) throw error;
          const id = localId(answer.document.documentId);
          return {
            ...failure(
              'DOCUMENT_NOT_FOUND',
              `this content was already pushed as ${id}, which has since been deleted or is no longer open to you. Nothing was created.`,
            ),
            replayGone: true,
          };
        }
      }
      const result = saved(
        localId(answer.document.documentId),
        revision === undefined ? answer : { ...answer, revision },
        body,
      );
      return replayed ? { ...result, replayed: true } : result;
    };
    return answered('', () =>
      key === undefined ? once(`create\n${workspaceId ?? ''}\n${prepared.hash}`, send) : send(key),
    );
  }

  /** Told apart from lost access: the document itself still answers. */
  async function missingRevision<T extends SaveResult | LoadResult>(
    id: string,
    revision: number,
    result: T,
  ): Promise<T | StoreError> {
    if (result.ok || result.code !== 'DOCUMENT_NOT_FOUND') return result;
    try {
      await client.get(cloudId(id));
    } catch (error) {
      if (error instanceof CloudDocumentError && error.code === 'DOC_NOT_FOUND') return result;
      throw error;
    }
    return failure('DOCUMENT_NOT_FOUND', `document "${id}" has no revision "${revision}"`);
  }

  return {
    /** Every document, or a thrown error: a failed page never yields a shorter or empty list. */
    async list(search: string = ''): Promise<CloudDocumentInfo[]> {
      const rows: CloudDocumentInfo[] = [];
      let cursor: string | undefined;
      // A Workspace page can be short or empty while more remain.
      for (let page = 0; page < 50; page += 1) {
        const answer = await client.list({
          ...(options.workspaceId === undefined ? {} : { workspaceId: options.workspaceId }),
          ...(cursor === undefined ? {} : { cursor }),
        });
        rows.push(...answer.documents.filter((row) => !row.canvas).map((row) => info(row)));
        cursor = answer.nextCursor;
        if (cursor === undefined) break;
      }
      if (cursor !== undefined) {
        throw new CloudDocumentError(
          'BAD_RESPONSE',
          'Cloud has more documents than one listing reads. Nothing is shown rather than part of the list.',
        );
      }
      const wanted = search.trim().toLowerCase();
      return wanted === '' ? rows : rows.filter((row) => row.title.toLowerCase().includes(wanted));
    },

    async find(id: string): Promise<CloudDocumentInfo | undefined> {
      try {
        const answer = await client.get(cloudId(id));
        return { ...info(answer.document), ...permissions(answer) };
      } catch (error) {
        if (error instanceof CloudDocumentError && error.code === 'DOC_NOT_FOUND') {
          titles.delete(id);
          return undefined;
        }
        throw error;
      }
    },

    async load(
      id: string,
      loadOptions: { revision?: string } = {},
    ): Promise<LoadResult & CloudPermissions> {
      let revision: number | undefined;
      if (loadOptions.revision !== undefined) {
        revision = revisionNumber(loadOptions.revision);
        if (revision === undefined) {
          return failure(
            'DOCUMENT_NOT_FOUND',
            `document "${id}" has no revision "${loadOptions.revision}"`,
          );
        }
      }
      const loaded = await answered(id, async (): Promise<LoadResult & CloudPermissions> => {
        const answer = await client.get(cloudId(id), {
          spec: true,
          ...(revision === undefined ? {} : { revision }),
        });
        if (answer.spec === undefined || answer.revision === undefined) {
          throw new CloudDocumentError(
            'DOC_FORBIDDEN',
            'You administer this document but have no access to its content. Ask its manager for access.',
            { status: 403 },
          );
        }
        if (revision === undefined) info(answer.document, answer.spec);
        const meta = revisionMeta(
          localId(answer.document.documentId),
          answer.revision,
          specVersion(answer.spec),
        );
        return {
          ok: true,
          document: { id: meta.documentId, spec: answer.spec, revision: meta },
          ...permissions(answer),
          hash: meta.hash,
          migrated: [],
        };
      });
      return revision === undefined ? loaded : missingRevision(id, revision, loaded);
    },

    /**
     * A caller that must survive its own restart passes a key derived from
     * what it sends.
     */
    async save(
      request: SaveRequest,
      saveOptions: { idempotencyKey?: string; unlocked?: string[] } = {},
    ): Promise<SaveResult> {
      const base = request.baseRevision === null ? undefined : revisionNumber(request.baseRevision);
      if (base === undefined) {
        return failure(
          'INVALID_DOCUMENT',
          'Cloud assigns document ids: create the document first, then save on its revision number',
        );
      }
      const prepared = prepareDocumentSpec(request.spec);
      if (!prepared.ok || prepared.spec === undefined) {
        return failure('INVALID_DOCUMENT', 'the spec does not validate', prepared.diagnostics);
      }
      const spec = prepared.spec;
      const send = async (idempotencyKey: string) => {
        const answer = await client.write(cloudId(request.id), {
          baseRevision: base,
          ...(saveOptions.unlocked?.length ? { unlocked: saveOptions.unlocked } : {}),
          spec,
          idempotencyKey,
          ...(request.message === undefined ? {} : { summary: request.message.slice(0, 200) }),
        });
        return saved(request.id, answer, spec);
      };
      const { idempotencyKey } = saveOptions;
      return answered(request.id, () =>
        idempotencyKey === undefined
          ? once(
              `save\n${request.id}\n${base}\n${prepared.hash}\n${JSON.stringify(saveOptions.unlocked)}`,
              send,
            )
          : send(idempotencyKey),
      );
    },

    async revisions(
      id: string,
      listOptions: { limit?: number; before?: string } = {},
    ): Promise<ListRevisionsResult> {
      const limit = Math.min(Math.max(Math.trunc(listOptions.limit ?? 50) || 50, 1), 500);
      return answered(id, async (): Promise<ListRevisionsResult> => {
        const revisions: RevisionMeta[] = [];
        let cursor = listOptions.before;
        do {
          const page = await client.history(cloudId(id), {
            limit: Math.min(limit - revisions.length, 100),
            ...(cursor === undefined ? {} : { cursor }),
          });
          revisions.push(...page.revisions.map((record) => revisionMeta(id, record)));
          cursor = page.nextCursor;
        } while (cursor !== undefined && revisions.length < limit);
        return { ok: true, revisions };
      });
    },

    /** Append an earlier revision as the newest one; history is never rewritten. */
    async restore(
      id: string,
      request: { revision: string; baseRevision: string },
    ): Promise<SaveResult> {
      const revision = revisionNumber(request.revision);
      const base = revisionNumber(request.baseRevision);
      if (revision === undefined || base === undefined) {
        return failure(
          'INVALID_DOCUMENT',
          'revisions are whole numbers, as the history lists them',
        );
      }
      const restored = await answered(id, () =>
        once(`restore\n${id}\n${base}\n${revision}`, async (idempotencyKey) => {
          const answer = await client.restore(cloudId(id), {
            baseRevision: base,
            revision,
            idempotencyKey,
          });
          const stored = await client.get(cloudId(id), {
            spec: true,
            revision: answer.revision?.revision ?? base,
          });
          return saved(id, answer, stored.spec ?? null);
        }),
      );
      return missingRevision(id, revision, restored);
    },

    /**
     * A new document holding `spec`. A caller that must survive its own
     * restart passes a key derived from what it sends.
     */
    create: (
      spec: unknown,
      createOptions: { message?: string; idempotencyKey?: string } = {},
    ): Promise<CloudSaveResult> =>
      createIn(spec, options.workspaceId, createOptions.message, createOptions.idempotencyKey),

    /**
     * A new document holding `spec`, owned where `sourceId` is owned, so
     * Workspace text never moves into Personal documents. Refused when the
     * source is no longer readable.
     */
    async copy(sourceId: string, spec: unknown): Promise<SaveResult> {
      return answered(sourceId, async (): Promise<SaveResult> => {
        const source = await client.get(cloudId(sourceId));
        if (source.deck && source.role !== 'manager' && source.role !== 'editor') {
          throw new CloudDocumentError('DOC_FORBIDDEN', 'only editors can save a copy', {
            status: 403,
          });
        }
        return createIn(spec, source.document.owner?.workspaceId, 'saved as a copy');
      });
    },

    reviews: (id: string) => client.reviews(cloudId(id)),
    async review(id: string, base: string, slideId: string, text: string) {
      const baseRevision = revisionNumber(base);
      if (baseRevision === undefined) {
        throw new CloudDocumentError('DOC_BAD_REQUEST', 'a review needs a revision', {
          status: 400,
        });
      }
      await once(JSON.stringify(['review', id, base, slideId, text]), (idempotencyKey) =>
        client.review(cloudId(id), { baseRevision, slideId, text, idempotencyKey }),
      );
    },

    exportBundle: (id: string): Promise<CloudBundle> => client.export(cloudId(id)),
  } satisfies DocumentStore & Record<string, unknown>;
}
