/**
 * `@bestagentkits/render` public library surface.
 *
 * Additions here are additive and versioned; see `docs/release-policy.md` for
 * what a minor and a major release promise. Functions that are not implemented
 * yet are not exported — the package never advertises a scaffold.
 */

export type { UiAuditOptions, UiQuickOptions } from './audit/ui-audit.js';
export { auditUi, auditUiQuick, isHtmlInput } from './audit/ui-audit.js';
export type { BrowserLauncher, BrowserLike } from './audit/ui-audit-browser.js';
export type {
  UiAuditCheck,
  UiAuditMode,
  UiAuditReport,
  UiColorScheme,
  UiFinding,
} from './audit/ui-audit-report.js';
export { UI_FINDINGS_PER_RULE, uiAuditFails } from './audit/ui-audit-report.js';
export type { UiAuditPreset, UiAuditRubric, UiRule, UiSeverity } from './audit/ui-audit-rules.js';
export {
  UI_AUDIT_PRESETS,
  UI_AUDIT_RUBRIC_VERSIONS,
  UI_AUDIT_RUBRICS,
  UI_RULE_IDS,
  UI_RULES,
} from './audit/ui-audit-rules.js';
export type { PosterSvgOptions } from './blocks/three/poster-export.js';
export { export3dPosterSvg } from './blocks/three/poster-export.js';
export * from './canvas/index.js';
export type {
  ComposeInput,
  ComposeIntent,
  ComposeIntentDescription,
  ComposeOptions,
  ComposeResult,
  ComposeSpecResult,
} from './compose/compose.js';
export {
  COMPOSE_INTENTS,
  compose,
  composeInputJsonSchema,
  composeIntentDescription,
  composeIntents,
  composeSpec,
  composeToolInputSchema,
} from './compose/compose.js';
export type { InvestmentReportContent } from './compose/investment-report.js';
export { INVESTMENT_REPORT_LIMITS } from './compose/investment-report.js';
export type { PublicationContent } from './compose/publication-slots.js';
export { PUBLICATION_LIMITS } from './compose/publication-slots.js';
export type { DataRow, DataScalar, MaterializedData } from './data/dataset-types.js';
export type { ValueFormat } from './data/format-value.js';
export { VALUE_FORMATS } from './data/format-value.js';
export { compileDeck } from './deck/html/index.js';
export * as deck from './deck/index.js';
export * from './deck/pptx/index.js';
export { compilePresenterDeck } from './deck/presenter/compile-presenter.js';
export type {
  Diagnostic,
  DiagnosticFix,
  DiagnosticSeverity,
  FixClassification,
  PatchOperation,
} from './diagnostics.js';
export type {
  AdapterMarkupCheck,
  DiagramAdapter,
  DiagramAdapterResult,
  DiagramRenderRequest,
} from './diagram/adapter.js';
export {
  checkAdapterMarkup,
  DIAGRAM_ADAPTER_CONTRACT_VERSION,
  MAX_DIAGRAM_MARKUP_BYTES,
  runDiagramAdapter,
} from './diagram/adapter.js';
export type {
  DiagramCapability,
  DiagramManifest,
  DiagramManifestEdge,
  DiagramManifestGroup,
  DiagramManifestNode,
  DiagramRenderResult,
} from './diagram/adapter-manifest.js';
export { DIAGRAM_CAPABILITIES } from './diagram/adapter-manifest.js';
export type { DiagramSvgOptions } from './diagram/diagram-export.js';
export { exportDiagramSvg } from './diagram/diagram-export.js';
export { assignBlockIds } from './document/block-ids.js';
export type {
  CreateDocumentRequest,
  FileDocumentInfo,
  FileDocumentStore,
  FileDocumentStoreOptions,
  FileSaveRequest,
  FileSaveResult,
  FileStatus,
  FileStoreErrorCode,
  IdempotencyMark,
  IdempotentRevision,
  RecoverHistoryRequest,
} from './document/file-store.js';
export { createFileDocumentStore, FileStoreError } from './document/file-store.js';
export * from './document/index.js';
export type { CompileEditableOptions } from './editor/editable-compiler.js';
export { compileEditable, editorCompilerBundle } from './editor/editable-compiler.js';
export type { ControlSpec, EditorManifest, ManifestEntry } from './editor/editor-manifest.js';
export { editorManifest } from './editor/editor-manifest.js';
export type { RenderErrorCode, RenderErrorOptions } from './errors.js';
export { isRenderError, RenderError } from './errors.js';
export type { IconDescription, IconHit, IconPackSummary } from './icons/icon-catalog.js';
export { describeIcon, iconPackSummaries, searchIcons } from './icons/icon-catalog.js';
export type { IconPackId, IconProfileName, IconSize } from './icons/icon-packs.js';
export { ICON_PACK_IDS, ICON_PROFILE_NAMES, ICON_SIZES } from './icons/icon-packs.js';
export type { InlineMark, InlineSpan } from './inline-text.js';
export { INLINE_MARKS, inlinePlainText } from './inline-text.js';
export type { IrDocument, IrNode, IrTheme, NetworkPolicy } from './ir.js';
export type { JsonValue } from './json.js';
export type {
  LiveDeclined,
  LiveEvent,
  LiveEventType,
  LiveFailure,
  LiveStarted,
  LiveStartInput,
  LiveStatus,
  LiveToggles,
  LiveUpdateInput,
} from './live/live-contract.js';
export {
  LIVE_EVENT_SCHEMA,
  LIVE_EVENT_TYPES,
  LIVE_LIMITS,
  LIVE_RECEIPT_SCHEMA,
  LIVE_SNAPSHOT_SCHEMA,
} from './live/live-contract.js';
export type {
  EffectiveLivePreferences,
  LivePolicy,
  SavedLivePreferences,
} from './live/live-preferences.js';
export { resolveLivePreferences } from './live/live-preferences.js';
export type {
  MotionAuditReport,
  MotionFinding,
  MotionScore,
  MotionSeverity,
  MotionSpecAuditOptions,
} from './motion/motion-audit.js';
export {
  auditMotionHtml,
  auditMotionSpec,
  compareMotionAudits,
  MOTION_SCORE_WEIGHTS,
  MOTION_SEVERITIES,
  motionAuditFails,
} from './motion/motion-audit.js';
export type {
  CompactMotionDescription,
  MotionCatalog,
  MotionCatalogEntry,
  MotionDescription,
  MotionSearchHit,
} from './motion/motion-catalog.js';
export {
  describeMotion,
  MOTION_SEARCH_LIMITS,
  motionCatalog,
  searchMotions,
} from './motion/motion-catalog.js';
export type {
  MotionDuration,
  MotionEasing,
  MotionPhase,
  MotionRecipe,
  MotionRole,
  MotionRuntime,
  MotionState,
  MotionTrigger,
} from './motion/recipes.js';
export {
  getMotionRecipe,
  MOTION_DURATION_SCALE,
  MOTION_EASINGS,
  MOTION_RECIPES,
  motionPresetsFor,
} from './motion/recipes.js';
export type {
  MemorySample,
  ProfileCache,
  ProfileCount,
  ProfileStage,
  StageProfileReport,
  StageProfiler,
  StageProfilerOptions,
  StageRecord,
} from './profile/stage-profile.js';
export {
  createStageProfiler,
  PROFILE_CACHES,
  PROFILE_COUNTS,
  PROFILE_STAGES,
  profilingRequested,
  STAGE_PROFILE_SCHEMA,
} from './profile/stage-profile.js';
export type { DestinationAccess } from './publish/destination/destination.js';
export type {
  FileDestinationOptions,
  LocalDestinationOptions,
} from './publish/destination/destination-file-backend.js';
export {
  createFileDestinationBackend,
  defaultStoreDir,
  LOCAL_SUBJECT,
  localDestinationPolicy,
} from './publish/destination/destination-file-backend.js';
export type { PathState, Resolved } from './publish/destination/destination-operations.js';
export {
  listVersions,
  resolvePublic,
  revoke,
  rollback,
  setVisibility,
} from './publish/destination/destination-operations.js';
export type { DestinationStoreOptions } from './publish/destination/destination-store.js';
export { createDestinationStore } from './publish/destination/destination-store.js';
export type { StoreLocationEnvironment } from './publish/destination/destination-store-location.js';
export type {
  AliasRecord,
  BackendObject,
  BackendPutOptions,
  DestinationBackend,
  DestinationPolicy,
  DestinationReceipt,
  DestinationVisibility,
  PublicView,
  RetentionPolicy,
  VersionEntry,
  VersionSummary,
  WriteCondition,
} from './publish/destination/destination-types.js';
export { DESTINATION_VISIBILITIES } from './publish/destination/destination-types.js';
export { publish } from './publish/publish.js';
export type {
  PublishFailure,
  PublishFailureCode,
  PublishFailureInit,
} from './publish/publish-failure.js';
export { PUBLISH_FAILURE_CLASSES, PUBLISH_FAILURE_CODES } from './publish/publish-failure.js';
export type { FileStoreOptions } from './publish/publish-file-store.js';
export { createFileStore } from './publish/publish-file-store.js';
export type {
  PublishArtifact,
  PublishAuditSummary,
  PublishInput,
  PublishOptions,
  PublishPhase,
  PublishQuality,
  PublishReceipt,
  PublishStatus,
  PublishStore,
  PublishTimeouts,
  PublishVisibility,
  RecalledPublication,
  StoredPublication,
} from './publish/publish-types.js';
export {
  DEFAULT_PUBLISH_TIMEOUTS,
  MAX_PUBLISH_STORE_ATTEMPTS,
  PUBLISH_PHASES,
  PUBLISH_QUALITIES,
  PUBLISH_VISIBILITIES,
} from './publish/publish-types.js';
export type { UiQgpOptions } from './quality/qgp-audit.js';
export type {
  QgpActivation,
  QgpDecision,
  QgpEnforcement,
  QgpEnvelope,
  QgpExecution,
  QgpOverrideRecord,
  QgpProfile,
  QgpReceipt,
  QgpStrategy,
  QgpVerdict,
} from './quality/qgp-contract.js';
export {
  QGP_CONTRACT_STATUS,
  QGP_PROFILES,
  QGP_PROTOCOL,
  QGP_RECEIPT_SCHEMA,
} from './quality/qgp-contract.js';
export { auditMotionWithQgp, type MotionQgpOptions } from './quality/qgp-motion.js';
export type {
  QgpAllowance,
  QgpHostGrant,
  QgpPolicy,
  QgpPolicyInput,
} from './quality/qgp-policy.js';
export { QgpPolicyError, resolveQgpPolicy } from './quality/qgp-policy.js';
export {
  QgpOverrideError,
  qgpDecision,
  qgpOverride,
  validateQgpReceipt,
  verifyQgpReceipt,
} from './quality/qgp-verify.js';
export type {
  QgpVisionAnswer,
  QgpVisionHost,
  QgpVisionManifest,
  QgpVisionRegion,
} from './quality/qgp-vision.js';
export { QGP_VISION_CONTRACT } from './quality/qgp-vision.js';
export type { PageRecipe, PageRecipeSummary } from './recipes/index.js';
export { recipe, recipes } from './recipes/index.js';
export type { ActionDefinition, ActionType } from './registry/actions.js';
export { ACTION_DEFINITIONS, ALLOWED_EVENTS, listActionTypes } from './registry/actions.js';
export type { ResolvedAuthoring } from './registry/authoring.js';
export { authoringCatalog, authoringOf } from './registry/authoring.js';
export type {
  AuthoringCategory,
  BlockAuthoring,
  BlockCategory,
  EditingMode,
} from './registry/block-module.js';
export { AUTHORING_CATEGORIES, BLOCK_CATEGORIES } from './registry/block-module.js';
export type { CatalogSearchHit } from './registry/catalog-search.js';
export { searchCatalog } from './registry/catalog-search.js';
export type {
  BlockDescription,
  CompactBlockDescription,
  DescribeManyOptions,
} from './registry/describe-many.js';
export { describeMany } from './registry/describe-many.js';
export type { Catalog, CatalogEntry, CatalogOptions } from './registry/registry.js';
export {
  blockTypes,
  buildPageSpecJsonSchema,
  catalog,
  describe,
  getBlockDefinition,
  SPEC_SCHEMA_VERSION,
} from './registry/registry.js';
export type { BlockDefinition, SizingContract, SlotSpec } from './registry/roster.js';
export { buildContentSecurityPolicy } from './render/document.js';
export { escapeAttribute, escapeText, escapeUrl, serializeJsonForScript } from './render/escape.js';
export type { CompileResult, ModelResolver, RenderOptions } from './render/render.js';
export { compile, render } from './render/render.js';
export type {
  CopyWithFreshIdsResult,
  MaterializeIdsOptions,
  MaterializeIdsResult,
} from './spec/block-identity.js';
export { brokenReferences, copyWithFreshIds, materializeIds } from './spec/block-identity.js';
export type { BoundsReport } from './spec/bounds.js';
export { LIMITS } from './spec/bounds.js';
export type { EmbeddedAsset, EmbeddedAssetKind } from './spec/embedded-assets.js';
export {
  EMBEDDED_ASSET_LIMITS,
  EMBEDDED_ASSET_TYPES,
  pruneAssets,
} from './spec/embedded-assets.js';
export type { LocalAssetCheck, LocalAssetStatus } from './spec/local-asset-references.js';
export { CURRENT_SPEC_VERSION, supportedVersions } from './spec/migrate.js';
export type { NormalizeResult } from './spec/normalize.js';
export { normalize, normalizeSpec } from './spec/normalize.js';
export type { ParseOptions } from './spec/parse.js';
export { parseSpec } from './spec/parse.js';
export type {
  JsonPatchOperation,
  PatchChange,
  PatchOptions,
  PatchResult,
} from './spec/patch.js';
export { MAX_PATCH_OPERATIONS, patch, specHash } from './spec/patch.js';
export type { PatchTextResult } from './spec/patch-text.js';
export { patchSpecText } from './spec/patch-text.js';
export type { EmbedProvider } from './spec/providers.js';
export {
  EMBED_PROVIDER_NAMES,
  EMBED_PROVIDERS,
  hostMatchesAnyProvider,
  hostMatchesProvider,
  isEmbedProvider,
} from './spec/providers.js';
export type { RepairChange, RepairMode, RepairOptions, RepairResult } from './spec/repair.js';
export { REPAIR_MAX_ATTEMPTS, repair } from './spec/repair.js';
export type { ValidateOptions, ValidateResult, ValidateSummary } from './spec/validate.js';
export { validate, validateOrThrow } from './spec/validate.js';
export type { LoadThemeOptions, ResolvedTheme, ThemeInput } from './theme/load-theme.js';
export { loadTheme, resolveTheme, themeDiagnostics, themePresetNames } from './theme/load-theme.js';
export type { PresetEntry } from './theme/presets.js';
export type { ThemeRecipeSurface } from './theme/recipes.js';
export { THEME_RECIPE_SPECS } from './theme/recipes.js';
export type { PresetSource, ThemeCatalog, ThemeCatalogOptions } from './theme/theme-catalog.js';
export {
  buildThemeCatalog,
  builtinThemeCatalog,
  catalogPresetNames,
  loadPresetFile,
  parsePresetDocument,
  themeSearchDirectories,
} from './theme/theme-catalog.js';
export type { TokenSpec } from './theme/tokens.js';
export { TOKEN_SPECS, tokenNames } from './theme/tokens.js';
export { PACKAGE_NAME, VERSION } from './version.js';
