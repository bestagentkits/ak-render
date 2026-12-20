/**
 * Documents: stable identity, revisions, a store contract and the editor
 * projection, shared by editable HTML, a local studio and a cloud service.
 */

export type { BlockChange, BlockChangeKind, SpecDiff } from './block-diff.js';
export { diffSpecs } from './block-diff.js';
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
export type {
  DraftChannel,
  DraftController,
  DraftControllerOptions,
  DraftMessage,
  DraftState,
  DraftStatus,
} from './draft-controller.js';
export { createDraftController, DRAFT_DELAY_MS } from './draft-controller.js';
export { normalizeSpans, proseValue, sameProse, spansOf } from './inline-spans.js';
export type {
  CreateSnapshotRequest,
  CreateSnapshotResult,
  DraftRecord,
  DraftRelation,
  DraftScan,
  FoundDraft,
  ImportResult,
  LoadSnapshotResult,
  LocalBackend,
  LocalStoreName,
  PortableHistory,
  RestoreResult,
  SnapshotError,
  SnapshotList,
  SnapshotMeta,
  StorageEstimate,
} from './local-history.js';
export {
  createLocalMutex,
  createMemoryBackend,
  createSnapshot,
  decodeDraft,
  draftKeyOf,
  encodeDraft,
  exportHistory,
  extractAssets,
  importHistory,
  listSnapshots,
  loadSnapshot,
  MEDIA_LOCK,
  readDraft,
  restoreSnapshot,
  scanDrafts,
  storeMedia,
  withMediaLock,
  writeDraft,
} from './local-history.js';
export type { MediaUsage, ReclaimResult } from './media-reclaim.js';
export {
  mediaUsage,
  RECLAIM_AT_KEY,
  RECLAIM_INTERVAL_MS,
  reclaimMedia,
  reclaimMediaIfDue,
} from './media-reclaim.js';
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
