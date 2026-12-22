/**
 * The reference `DocumentStore`: every revision in memory.
 *
 * It defines the contract other adapters (a file, IndexedDB, the cloud
 * service) must meet: a save names its base revision and is refused with
 * `REVISION_CONFLICT` when that base is not the head; a save of the head's
 * content writes nothing; specs are validated and migrated before they are
 * stored; stored specs are copies, so a caller mutating its object cannot
 * change history; and a revision is never rewritten.
 */

import type { JsonValue } from '../json.js';
import { specHash } from '../spec/patch.js';
import { isDocumentId, revisionIdOf } from './document-identity.js';
import { documentIdsOf } from './document-kind.js';
import {
  DEFAULT_MIGRATION_HOOK,
  type MigrationHook,
  migrateDocumentSpec,
  prepareDocumentSpec,
} from './document-spec.js';
import type {
  DocumentId,
  DocumentStore,
  ListRevisionsResult,
  LoadResult,
  RevisionMeta,
  SaveResult,
  StoreError,
  StoreErrorCode,
} from './document-types.js';

export interface MemoryDocumentStoreOptions {
  /** Timestamp for a save that names none. Defaults to the wall clock. */
  clock?: () => string;
  /** Schema migration hook; the compiler's migrations by default. */
  migration?: MigrationHook;
}

interface StoredRevision {
  meta: RevisionMeta;
  spec: JsonValue;
}

const DEFAULT_REVISION_LIMIT = 50;
const MAX_REVISION_LIMIT = 500;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;

export function createMemoryDocumentStore(options: MemoryDocumentStoreOptions = {}): DocumentStore {
  const clock = options.clock ?? (() => new Date().toISOString());
  const hook = options.migration ?? DEFAULT_MIGRATION_HOOK;
  const documents = new Map<DocumentId, StoredRevision[]>();

  const used = new Map<DocumentId, Set<string>>();

  return {
    async usedIds(id) {
      return used.get(id) ?? new Set<string>();
    },

    async load(id, loadOptions = {}): Promise<LoadResult> {
      const history = documents.get(id);
      if (history === undefined) return failure('DOCUMENT_NOT_FOUND', `no document "${id}"`);
      const stored =
        loadOptions.revision === undefined
          ? history.at(-1)
          : history.find((entry) => entry.meta.id === loadOptions.revision);
      if (stored === undefined) {
        return failure(
          'DOCUMENT_NOT_FOUND',
          `document "${id}" has no revision "${loadOptions.revision}"`,
        );
      }
      // A revision written under an older schema reads in the current one.
      const migrated = migrateDocumentSpec(structuredClone(stored.spec), hook);
      if ('diagnostics' in migrated) {
        return failure(
          'INVALID_DOCUMENT',
          'the stored spec cannot be migrated',
          migrated.diagnostics,
        );
      }
      return {
        ok: true,
        document: { id, spec: migrated.spec, revision: { ...stored.meta } },
        hash: specHash(migrated.spec),
        migrated: migrated.applied,
      };
    },

    async save(request): Promise<SaveResult> {
      if (!isDocumentId(request.id)) {
        return failure(
          'INVALID_DOCUMENT',
          'a document id is 1 to 64 lowercase letters, digits or dashes',
          [
            {
              code: 'SPEC_VALIDATION_ERROR',
              severity: 'error',
              message: 'invalid document id',
              path: 'id',
            },
          ],
        );
      }
      const at = request.at ?? clock();
      if (!ISO_TIMESTAMP.test(at)) {
        return failure('INVALID_DOCUMENT', 'at must be an ISO 8601 UTC timestamp', [
          {
            code: 'SPEC_VALIDATION_ERROR',
            severity: 'error',
            message: 'invalid timestamp',
            path: 'at',
          },
        ]);
      }
      const history = documents.get(request.id);
      const head = history?.at(-1);
      const headId = head?.meta.id ?? null;
      if (request.baseRevision !== headId) {
        const message =
          head === undefined
            ? `document "${request.id}" does not exist yet; save it with baseRevision null`
            : `document "${request.id}" is at ${headId}, not ${String(request.baseRevision)}; load it again and reapply the edit`;
        return {
          ...failure(head === undefined ? 'DOCUMENT_NOT_FOUND' : 'REVISION_CONFLICT', message),
          ...(head === undefined ? {} : { head: { ...head.meta } }),
        };
      }

      const prepared = prepareDocumentSpec(request.spec, hook);
      if (!prepared.ok || prepared.spec === undefined || prepared.hash === undefined) {
        return failure('INVALID_DOCUMENT', 'the spec does not validate', prepared.diagnostics);
      }
      const warnings = prepared.diagnostics.filter((entry) => entry.severity !== 'error');
      if (head !== undefined && head.meta.hash === prepared.hash) {
        return {
          ok: true,
          document: {
            id: request.id,
            spec: structuredClone(head.spec),
            revision: { ...head.meta },
          },
          unchanged: true,
          diagnostics: warnings,
        };
      }
      const meta: RevisionMeta = {
        id: revisionIdOf({
          documentId: request.id,
          parent: headId,
          hash: prepared.hash,
          actor: request.actor,
          at,
        }),
        documentId: request.id,
        parent: headId,
        hash: prepared.hash,
        specVersion: prepared.to ?? hook.currentVersion,
        actor: { ...request.actor },
        at,
      };
      if (prepared.applied.length > 0 && prepared.from !== undefined) {
        meta.migratedFrom = prepared.from;
      }
      if (request.message !== undefined) meta.message = request.message.slice(0, 200);
      const stored: StoredRevision = { meta, spec: structuredClone(prepared.spec) };
      if (history === undefined) documents.set(request.id, [stored]);
      else history.push(stored);
      const ids = used.get(request.id) ?? new Set<string>();
      for (const id of documentIdsOf(stored.spec)) ids.add(id);
      used.set(request.id, ids);
      return {
        ok: true,
        document: { id: request.id, spec: structuredClone(prepared.spec), revision: { ...meta } },
        unchanged: false,
        diagnostics: warnings,
      };
    },

    async revisions(id, listOptions = {}): Promise<ListRevisionsResult> {
      const history = documents.get(id);
      if (history === undefined) return failure('DOCUMENT_NOT_FOUND', `no document "${id}"`);
      // A limit that is not a finite number (NaN, Infinity, a string from
      // loosely typed input) falls back to the default; others clamp to 1..500.
      const requested = listOptions.limit;
      const limit =
        typeof requested === 'number' && Number.isFinite(requested)
          ? Math.min(Math.max(Math.trunc(requested), 1), MAX_REVISION_LIMIT)
          : DEFAULT_REVISION_LIMIT;
      let newest = history.length - 1;
      if (listOptions.before !== undefined) {
        const index = history.findIndex((entry) => entry.meta.id === listOptions.before);
        if (index === -1) {
          return failure(
            'DOCUMENT_NOT_FOUND',
            `document "${id}" has no revision "${listOptions.before}"`,
          );
        }
        newest = index - 1;
      }
      const revisions: RevisionMeta[] = [];
      for (let index = newest; index >= 0 && revisions.length < limit; index -= 1) {
        revisions.push({ ...(history[index] as StoredRevision).meta });
      }
      return { ok: true, revisions };
    },
  };
}

function failure(
  code: StoreErrorCode,
  message: string,
  diagnostics: StoreError['diagnostics'] = [],
): StoreError {
  return { ok: false, code, message, diagnostics };
}
