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
export type { ApplyProjectionResult, ProjectionResult } from './projection.js';
export { applyProjection, inspectorTypes, projectSpec } from './projection.js';
export type {
  MergeResult,
  Projectable,
  ProjectedBlock,
  ProjectedKind,
  ProjectionOptions,
} from './projection-core.js';
export {
  mergeProjection,
  PROJECTABLE,
  projectableOf,
  projectBlock,
  projectBlocks,
} from './projection-core.js';
