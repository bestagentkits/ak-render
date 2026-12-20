/**
 * Documents: stable identity, revisions, a store contract and the editor
 * projection, shared by editable HTML, a local studio and a cloud service.
 */

export { documentIdFrom, isDocumentId, revisionIdOf, viewStateOf } from './document-identity.js';
export type { MigratedSpec, MigrationHook, PreparedSpec } from './document-spec.js';
export {
  DEFAULT_MIGRATION_HOOK,
  migrateDocumentSpec,
  prepareDocumentSpec,
} from './document-spec.js';
export type {
  DocumentActor,
  DocumentId,
  DocumentMode,
  DocumentSnapshot,
  DocumentStore,
  DocumentViewState,
  ListRevisionsOptions,
  ListRevisionsResult,
  LoadResult,
  RevisionMeta,
  SaveRequest,
  SaveResult,
  StoreError,
  StoreErrorCode,
} from './document-types.js';
export { normalizeSpans, proseValue, sameProse, spansOf } from './inline-spans.js';
export type { MemoryDocumentStoreOptions } from './memory-store.js';
export { createMemoryDocumentStore } from './memory-store.js';
export type {
  ApplyProjectionResult,
  ProjectedBlock,
  ProjectedKind,
  ProjectionResult,
} from './projection.js';
export { applyProjection, PROJECTABLE, projectableOf, projectSpec } from './projection.js';
