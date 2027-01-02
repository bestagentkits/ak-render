/**
 * The compile pipeline.
 *
 * `parse -> validate -> normalize -> resolve registry -> resolve theme ->
 * render -> collect used assets and runtime features -> assemble -> verify`
 *
 * Every stage is observable: `compile()` returns the IR, the resolved theme, the
 * collected features, the diagnostics, and a content hash of the emitted bytes.
 * `render()` is the same pipeline reduced to the HTML string.
 */

import type { ModelAssetResult, ResolvedModelAsset } from '../assets/model-assets.js';
import type { PointCloudColumns, PointCloudResolver } from '../assets/point-cloud-assets.js';
import { NARROW_CHART_FEATURE } from '../blocks/chart/chart-narrow.js';
import { numberMarks } from '../data/number-marks.js';
import { type Diagnostic, DiagnosticBag, pathKey } from '../diagnostics.js';
import type { DiagramAdapter } from '../diagram/adapter.js';
import { documentIdFrom, isDocumentId } from '../document/document-identity.js';
import { holdsFrame, withoutCanvasPart } from '../editor/canvas-part.js';
import { editorManifest } from '../editor/editor-manifest.js';
import { EDITOR_RUNTIME } from '../editor/editor-runtime.generated.js';
import { EDITOR_CSS } from '../editor/editor-styles.js';
import { EDITOR_WIDGET_CSS } from '../editor/editor-widget-styles.js';
import { HISTORY_CSS } from '../editor/history-styles.js';
import { RenderError } from '../errors.js';
import { stableHash } from '../hash.js';
import { ICON_CSS, type IconCollector, renderIconSprite } from '../icons/icon-render.js';
import type { IrDocument, IrNode, NetworkPolicy } from '../ir.js';
import { isJsonValue, type JsonValue } from '../json.js';
import { DIAGRAM_CANVAS_V2, DIAGRAM_MOTION_RECIPES } from '../motion/diagram-motion.js';
import {
  LIVE_MOTION_CSS,
  LIVE_MOTION_KEYFRAMES,
  type LiveBlockMode,
  type LivePreviewMarks,
  liveSkeletonKind,
} from '../motion/live-motion.js';
import { getMotionRecipe, motionRecipeCss } from '../motion/recipes.js';
import type { ProfileStage, StageProfiler } from '../profile/stage-profile.js';
import type { BlockRegistry, FeatureModule } from '../registry/block-module.js';
import { DEFAULT_REGISTRY } from '../registry/registry.js';
import type { RuntimeFeature } from '../registry/roster.js';
import { assetOrigins, assetReferences } from '../spec/asset-references.js';
import { materializeIds } from '../spec/block-identity.js';
import { evaluateCondition } from '../spec/conditions.js';
import { type LocalAssetCheck, missingLocalAssets } from '../spec/local-asset-references.js';
import { CONNECT_CAPABILITIES, isRemote, type MediaCapability } from '../spec/network-policy.js';
import { type NormalizeResult, normalizeSpec } from '../spec/normalize.js';
import { parseSpec } from '../spec/parse.js';
import { specHash } from '../spec/spec-hash.js';
import { loadTheme, type ResolvedTheme, resolveTheme } from '../theme/load-theme.js';
import type { PresetEntry } from '../theme/presets.js';
import { builtinThemeCatalog, type ThemeCatalog } from '../theme/theme-catalog.js';
import { ANNOTATION_MARKUP } from './annotations.js';
import { pageTitleMarkup, type RenderContext, renderNode } from './blocks.js';
import { holdsMarkup } from './body-markup.js';
import { HIGHLIGHT_MARKUP } from './chart-highlight.js';
import { localizeChromeRuntime } from './chrome-runtime.js';
import { chromeFor } from './chrome-strings.js';
import { CITE_MARKUP, KIND_MARKUP } from './citations.js';
import { DIAGRAM_VIEWER_MARKUP } from './diagram-viewer.js';
import { assembleDocument } from './document.js';
import { renderAttributes, serializeJsonForScript } from './escape.js';
import { embeddedFamilies, embeddedFontCss, embeddedFontPreloads } from './font-faces.js';
import {
  blockHash,
  blockLifecycle,
  type LiveFrameBlock,
  type LiveFrameParts,
  liveBlockKeys,
  liveManifest,
  liveStamp,
  restamp,
  withLiveKey,
  withLiveManifest,
} from './live-frame.js';
import { LIVE_MEDIA_CSS, liveMediaMarkup } from './live-media-runtime.js';
import { CODE_MARKUP, HERO_MARKUP, QUOTE_BREAK_MARKUP, STAT_FIT_MARKUP } from './long-text.js';
import { applyMotionPolicy, motionPolicyOf, PRINT_STILL_CSS } from './motion.js';
import { hasOutline, renderOutline } from './outline.js';
import { screenOnlyDarkScheme } from './print-scheme.js';
import { recipeCss } from './recipe-styles.js';
import { buildRuntime, needsLiveRegion } from './runtime.js';
import { sectionLinker } from './section-links.js';
import { SIGNAL_MARKUP } from './signals.js';
import { STAT_HOLD_MARKUP } from './stat-hold.js';
import { STAT_LINK_MARKUP } from './stat-link.js';
import {
  STORY_CHART_MARKUP,
  STORY_EXHIBIT_MARKUP,
  STORY_KPI_ATTRIBUTE,
} from './story-exhibit-styles.js';
import {
  BASE_CSS,
  colophonPrintCss,
  FEATURE_CSS,
  SECTION_HEAD_MARKUP,
  SECTION_PRINT_CSS,
} from './styles.js';
import { inverseSurfaceCss, usesInverseSurface } from './surface-styles.js';
import { SYNTAX_TOKEN_MARKUP } from './syntax-highlight.js';
import { TABLE_MARKUP } from './table-fit.js';
import { verifyDocument, verifyIr } from './verify.js';

/** Capabilities the page displays from a remote origin: `img-src` and `media-src`. */
const DISPLAY_CAPABILITIES: readonly MediaCapability[] = ['images', 'media'];

export interface RenderOptions {
  /** Theme preset name or typed theme input; defaults to the spec's theme. */
  theme?: unknown;
  /** Source label used in parse diagnostics. */
  source?: string;
  /** Emit the light/dark toggle. On by default: AgentKit HTML pages require it. */
  themeToggle?: boolean;
  /** Preset catalog. Defaults to built-ins only; pass a discovered catalog to
   * resolve project or user presets. */
  themeCatalog?: ThemeCatalog;
  /**
   * Diagram adapter. AgentKit's Engineer install supplies one backed by the
   * `ak:diagram` typed compiler; without it every diagram-panel emits the
   * structured semantic fallback.
   */
  diagramAdapter?: DiagramAdapter;
  /**
   * Blocks and features available to the spec. Defaults to the built-in
   * registry. Internal: tests pass one from `buildRegistry()`; it is not a
   * supported extension point.
   */
  registry?: BlockRegistry;
  /**
   * Resolves a model block's `src`. The CLI and the local MCP server pass one
   * built on `createModelResolver(baseDir)`, which inlines local GLB/glTF files.
   * Without it a remote model still loads under the `models` capability, but a
   * local one fails with a diagnostic: this module never touches the disk.
   */
  modelResolver?: ModelResolver;
  /**
   * Reads a `point-cloud-3d` block's `src` file. The CLI and the local MCP
   * server pass `createPointCloudResolver(baseDir)`; without it a `src` cloud
   * fails with a diagnostic, since this module never touches the disk.
   */
  pointCloudResolver?: PointCloudResolver;
  /**
   * Answers whether a local image or media reference names a file beside the
   * spec. The CLI and the local MCP server pass `createLocalAssetCheck(baseDir)`;
   * a reference it cannot find is reported as a warning at its JSON path. Without
   * it nothing is checked, since this module never touches the disk.
   */
  localAssetCheck?: LocalAssetCheck;
  /**
   * Times each compile stage and records counts; see `createStageProfiler`.
   * Off unless passed. It observes only: the emitted bytes are identical with
   * and without it.
   */
  profiler?: StageProfiler;
  /**
   * Internal: compile a live preview frame (`src/live/`). Every top-level block
   * is marked for the live choreography (`motion/live-motion.ts`): the listed
   * keys (author `id`, or `#<index>`) reveal or update, the rest hold still. A
   * final page, CLI render or `finish` never passes it, so `compile(spec)` is
   * unchanged by its existence.
   */
  livePreview?: LivePreviewMarks;
  /**
   * Emit an editable page: the compiled page plus the spec (with every block
   * id materialized) and the bundled block editor (`src/editor/`). Off by
   * default, and a page compiled without it carries no editor byte.
   */
  editable?: boolean;
  /**
   * Keep the dark scheme in print. Only for a compiler that paints its own
   * ground on paper (deck widgets); a page prints with the light palette.
   */
  keepDarkPrint?: boolean;
  /**
   * The document id an editable page carries for its drafts and history
   * (`[a-z0-9][a-z0-9-]{0,63}`). Defaults to an id derived from the spec's
   * content, so the same spec always yields the same page; pass the stored id
   * when re-emitting a saved document so its drafts and history follow it.
   */
  documentId?: string;
  /**
   * The browser bundle of this compiler (`compileEditable` passes it), carried
   * inert by an editable page so Save and both exports recompile offline from
   * the current spec. Without it an editable page can only download its spec.
   */
  editorCompiler?: string;
  /**
   * Internal: the editor runtime to emit instead of the bundled one. The
   * in-page compiler has no copy of itself and passes the page's own.
   */
  editorRuntime?: string;
  /**
   * Internal: keep the whole of `editorCompiler`. A page rebuilding itself sets
   * it, so that what it can draw never shrinks.
   */
  keepEditorCompiler?: boolean;
  /**
   * History an editable export opted into (`ak-history/1`), carried as inert
   * JSON and imported into the browser's history when the copy opens.
   */
  editableHistory?: JsonValue;
}

/** Resolve one model reference at a JSON path; see `createModelResolver`. */
export type ModelResolver = (
  reference: string,
  path: string,
  policy: NetworkPolicy,
) => ModelAssetResult;

export interface CompileResult {
  html: string;
  /** Content hash of the emitted bytes; identical input yields an identical hash. */
  hash: string;
  /** UTF-8 size of `html`, which is what a file written from it occupies on disk. */
  bytes: number;
  ir: IrDocument;
  theme: ResolvedTheme;
  features: RuntimeFeature[];
  warnings: Diagnostic[];
  /**
   * Internal: set only on a live preview frame (`livePreview`). The keyed
   * top-level blocks, reconcilable regions and asset manifest the preview uses
   * to update an open frame in place (`live-frame.ts`).
   */
  live?: LiveFrameParts;
}

/** Fixed feature order: emitted bytes must not depend on discovery order. */
const FEATURE_ORDER: readonly RuntimeFeature[] = [
  'tabs',
  'accordion',
  'carousel',
  'slider',
  'dialog',
  'filter',
  'copy',
  'syntax',
  'theme',
  'chart',
  'diagram',
  'diagram-viewer',
  'media',
  'media-size',
  'outline',
  'frame',
  'bento',
  'marquee',
  'terminal',
  'tree',
  'before-after',
  'kpi',
  'checklist',
  'showcase',
  'cta',
  'state',
  'motion',
  'cite',
  'annotation',
  'source-kind',
  'story-exhibit',
  'story-chart',
  'story-kpi',
  'signal',
  'chart-highlight',
  'stat-link',
  'stat-fit',
  'stat-hold',
  'quote-break',
  'code-wrap',
  'table-fit',
  'hero-text',
];

/**
 * What a later revision of a page can come to need without loading anything
 * else: style sheets, and copying, which is wired once for the whole page.
 */
const LATE_FEATURES: readonly RuntimeFeature[] = [
  'stat-fit',
  'stat-hold',
  'quote-break',
  'code-wrap',
  'table-fit',
  'hero-text',
  'copy',
  'syntax',
];

function collectFeatures(ir: IrDocument, includeTheme: boolean): Set<RuntimeFeature> {
  const features = new Set<RuntimeFeature>();
  for (const node of ir.nodes) {
    for (const feature of node.runtimeFeatures) features.add(feature);
  }
  if (includeTheme) features.add('theme');
  if (hasOutline(ir)) features.add('outline');
  // The browser frame is a style feature with no block of its own: the
  // showcase always draws one, and a hero draws one around its optional shot.
  const heroShot = ir.nodes.some(
    (node) => node.type === 'hero' && typeof node.props.src === 'string',
  );
  if (heroShot || features.has('showcase')) features.add('frame');
  return features;
}

/** Origins of the allowed remote assets, found through each block's `asset` props. */
function collectOrigins(
  ir: IrDocument,
  registry: BlockRegistry,
  capabilities: readonly MediaCapability[],
): string[] {
  return ir.nodes.flatMap((node) => {
    const definition = registry.byType.get(node.type);
    if (definition === undefined) return [];
    return assetOrigins(
      ir.policy.network,
      assetReferences(definition.props, node.props, node.path),
      capabilities,
    );
  });
}

function buildCss(
  features: ReadonlySet<RuntimeFeature>,
  moduleFeatures: readonly FeatureModule[],
  theme: ResolvedTheme,
  ir: IrDocument,
  usesIcons: boolean,
  motionUsed: ReadonlySet<string>,
  live: boolean,
  titled: boolean,
): string {
  const banded = usesInverseSurface(ir.nodes);
  const sheets = [BASE_CSS, colophonPrintCss(banded)];
  if (titled) sheets.push(SECTION_PRINT_CSS);
  for (const feature of FEATURE_ORDER) {
    if (!features.has(feature)) continue;
    const sheet = FEATURE_CSS[feature];
    if (sheet !== undefined) sheets.push(sheet);
  }
  for (const feature of moduleFeatures) sheets.push(feature.css);
  if (usesIcons) sheets.push(ICON_CSS);
  // Recipes restyle feature surfaces, so they follow every feature sheet.
  // The one word a skin writes: the technical skin's section tab.
  const recipes = recipeCss(theme.recipes, features).replaceAll(
    'content:"SEC. "',
    `content:"${chromeFor(ir.meta.locale)('SEC. ')}"`,
  );
  if (recipes !== '') sheets.push(recipes);
  // Motion recipes are keyed on their own attribute and follow the feature
  // sheets they animate; the theme still overrides their duration.
  const motion = motionRecipeCss(motionUsed, live ? LIVE_MOTION_KEYFRAMES : undefined);
  if (motion !== '') sheets.push(motion);
  if (live) sheets.push(LIVE_MOTION_CSS, LIVE_MEDIA_CSS);
  sheets.push(theme.css);
  // The night band redeclares colour tokens, so it must follow the theme sheet.
  if (banded) sheets.push(inverseSurfaceCss(theme));
  sheets.push(PRINT_STILL_CSS);
  // See `motion.ts` for what each effective motion state keeps.
  return applyMotionPolicy(sheets.join('\n'), motionPolicyOf(theme.motionPolicy));
}

/**
 * Recipe ids the page's blocks opt into. Diagram recipes animate a contract 2
 * drawing; without one on the page they have nothing to move and ship nothing.
 */
function usedMotionRecipes(ir: IrDocument, body: string): Set<string> {
  const used = new Set<string>();
  for (const node of ir.nodes) if (node.motion !== undefined) used.add(node.motion.preset);
  if (!body.includes(DIAGRAM_CANVAS_V2)) for (const id of DIAGRAM_MOTION_RECIPES) used.delete(id);
  return used;
}

/** True when a binding anywhere in a node, nested props included, runs `action`. */
function usesAction(value: unknown, action: string, inBindings = false): boolean {
  if (Array.isArray(value)) return value.some((item) => usesAction(item, action, inBindings));
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (inBindings && record.action === action) return true;
  return Object.entries(record).some(([key, child]) =>
    usesAction(child, action, inBindings || key === 'on'),
  );
}

/** The `theme` action needs the theme runtime even when the page has no toggle. */
function usesThemeAction(ir: IrDocument): boolean {
  return ir.nodes.some(
    (node) => usesAction(node.bindings, 'theme', true) || usesAction(node.props, 'theme'),
  );
}

function bodyNeedsRuntime(body: string): boolean {
  return body.includes('data-ak-on-') || body.includes('data-ak-dialog-open');
}

function nodeIndex(ir: IrDocument): Map<string, IrNode> {
  return new Map(ir.nodes.map((node) => [node.id, node]));
}

const OPENING_TAG = /^(\s*(?:<!--[\s\S]*?-->\s*)*<[a-zA-Z][\w-]*)([^>]*)>/u;

/**
 * Mark a block's outer element with the motion recipe it opts into. An
 * arrival recipe also joins the runtime's arrival observer through
 * `data-ak-animate`, which some blocks already carry.
 */
function withMotion(html: string, node: IrNode): string {
  if (node.motion === undefined) return html;
  const recipe = getMotionRecipe(node.motion.preset);
  if (recipe === undefined) return html;
  // A diagram recipe without a contract 2 drawing has nothing to move: the
  // block renders still and the compiler has already warned.
  if (
    (DIAGRAM_MOTION_RECIPES as readonly string[]).includes(recipe.id) &&
    !html.includes(DIAGRAM_CANVAS_V2)
  ) {
    return html;
  }
  return html.replace(OPENING_TAG, (_match, open: string, rest: string) => {
    const arrival =
      recipe.runtime === 'in-view' && !/\sdata-ak-animate[\s=>]|\sdata-ak-animate$/u.test(rest)
        ? ' data-ak-animate'
        : '';
    return `${open}${rest} data-ak-motion="${recipe.id}"${arrival}>`;
  });
}

/** How a top-level block takes part in a live preview frame. */
interface LiveMark {
  mode: LiveBlockMode;
  kind: string;
}

/** Mark a top-level block's outer element for the live choreography. */
function withLiveMark(html: string, live: LiveMark | undefined): string {
  if (live === undefined) return html;
  return html.replace(
    OPENING_TAG,
    (_match, open: string, rest: string) =>
      `${open}${rest} data-ak-live-block="${live.mode}" data-ak-live-kind="${live.kind}">`,
  );
}

/**
 * Each top-level block's live mark, keyed by IR id. A block is named by its
 * author `id` (its IR id) or by `#<index>`, as live events name it.
 */
function liveMarks(
  ir: IrDocument,
  registry: BlockRegistry,
  marks: LivePreviewMarks | undefined,
): Map<string, LiveMark> {
  const result = new Map<string, LiveMark>();
  if (marks === undefined) return result;
  const enter = new Set(marks.enter ?? []);
  const change = new Set(marks.change ?? []);
  const root = ir.nodes.find((node) => node.id === ir.rootId);
  const byId = nodeIndex(ir);
  root?.children.forEach((childId, index) => {
    const node = byId.get(childId);
    if (node === undefined) return;
    const named = (set: ReadonlySet<string>) => set.has(node.id) || set.has(`#${index}`);
    const mode: LiveBlockMode = named(enter) ? 'enter' : named(change) ? 'change' : 'hold';
    const kind = liveSkeletonKind(node.type, registry.byType.get(node.type)?.category);
    result.set(node.id, { mode, kind });
  });
  return result;
}

/**
 * Render a node, wrapped when it carries `visibleWhen`. The wrapper starts
 * hidden exactly when the condition is false for the initial state, so the page
 * reads correctly without scripts; the runtime toggles it afterwards.
 */
function renderVisible(
  node: IrNode,
  context: RenderContext,
  live?: LiveMark,
  keyed?: (plain: string) => Omit<LiveFrameBlock, 'html'>,
): string {
  const rendered = withMotion(renderNode(node, context), node);
  // A live frame's video and audio wait for the media runtime before loading.
  const base = keyed === undefined ? rendered : liveMediaMarkup(rendered);
  const wrap = (html: string): string => {
    if (node.when === undefined) return html;
    const attributes = renderAttributes({
      class: 'ak-when',
      'data-ak-when': JSON.stringify(node.when),
      hidden: !evaluateCondition(node.when, context.ir.state),
    });
    return `<div${attributes}>${html}</div>`;
  };
  const html = wrap(withLiveMark(base, live));
  return keyed === undefined ? html : withLiveKey(html, keyed(wrap(base)));
}

function renderBody(
  ir: IrDocument,
  theme: ResolvedTheme,
  features: Set<RuntimeFeature>,
  renderOptions: {
    registry: BlockRegistry;
    diagramAdapter?: DiagramAdapter;
    warnings: Diagnostic[];
    models: ReadonlyMap<string, ResolvedModelAsset>;
    pointClouds: ReadonlyMap<string, PointCloudColumns>;
    livePreview?: LivePreviewMarks;
    /** Live keys of the root's children, in order; only for a live frame. */
    liveKeys?: readonly string[];
  },
): {
  body: string;
  usesIcons: boolean;
  fontFaces: Map<string, string>;
  live?: Omit<LiveFrameParts, 'manifest' | 'outline'> & { list: string };
} {
  const byId = nodeIndex(ir);
  const live = liveMarks(ir, renderOptions.registry, renderOptions.livePreview);
  const liveKeys = renderOptions.liveKeys;
  const rootNode = byId.get(ir.rootId);
  const blocks: LiveFrameBlock[] = [];
  /** Each live block's markup before any live attribute, by key. */
  const written = new Map<string, string>();
  let topList: string | undefined;
  const renderList = (ids: readonly string[]): string => {
    const top = liveKeys !== undefined && topList === undefined && ids === rootNode?.children;
    const list = ids
      .map((childId) => byId.get(childId))
      .filter((child): child is IrNode => child !== undefined)
      .map((child, index) => {
        let meta: Omit<LiveFrameBlock, 'html'> | undefined;
        const keyed = top
          ? (plain: string) => {
              written.set(liveKeys[index] ?? child.id, plain);
              meta = {
                key: liveKeys[index] ?? child.id,
                hash: blockHash(plain),
                life: blockLifecycle(child, byId, renderOptions.registry, plain),
              };
              return meta;
            }
          : undefined;
        const html = renderVisible(
          child,
          context,
          child.parentId === ir.rootId ? live.get(child.id) : undefined,
          keyed,
        );
        if (meta !== undefined) blocks.push({ ...meta, html });
        return `<!-- ak:${child.id} -->${html}`;
      })
      .join('\n');
    if (top) topList = list;
    return list;
  };
  const icons: IconCollector = new Map();
  const fontFaces = new Map<string, string>();
  const context: RenderContext = {
    ir,
    theme,
    features,
    registry: renderOptions.registry,
    warnings: renderOptions.warnings,
    icons,
    ...(renderOptions.diagramAdapter === undefined
      ? {}
      : { diagramAdapter: renderOptions.diagramAdapter }),
    renderChildren: (node) => renderList(node.children),
    renderSlot: (node, key) => renderList(node.slots?.[key] ?? []),
    fontFaces,
    byId: (id) => byId.get(id),
    models: renderOptions.models,
    pointClouds: renderOptions.pointClouds,
  };
  if (rootNode === undefined) {
    throw new RenderError('INTERNAL_ERROR', 'normalized IR has no root node', { path: '$' });
  }
  // The root is rendered as a node, not as its children: the page renderer owns
  // the `<main>` landmark and the h1 fallback.
  const markup = renderNode(rootNode, context);
  const linked = sectionLinker(ir, markup);
  // Linking can change a block whose source did not change, such as a link whose
  // section has arrived. A live frame patches by hash, so each block is hashed as
  // it stands on the page. The mark only paper reads is left out: a section that
  // gains a link is not worth replacing in an open frame.
  const stamps = new Map<string, string>();
  const hashed = blocks.map((block) => {
    const hash = blockHash(linked(written.get(block.key) ?? '', { marks: false }));
    stamps.set(liveStamp(block.key, block.hash), liveStamp(block.key, hash));
    return { ...block, hash };
  });
  const settle = (html: string): string => restamp(linked(html), stamps);
  const page = settle(markup);
  const sprite = renderIconSprite(icons);
  return {
    body: `${page}${sprite}`,
    usesIcons: icons.size > 0,
    fontFaces,
    ...(liveKeys === undefined
      ? {}
      : {
          live: {
            blocks: hashed.map((block) => ({ ...block, html: settle(block.html) })),
            sprite,
            title: pageTitleMarkup(ir),
            list: settle(topList ?? ''),
          },
        }),
  };
}

/** The prop every model block names its source with. */
const MODEL_SOURCE = 'src';

/**
 * Resolve every model block's source before rendering. A remote model without
 * a resolver passes through: validation already gated it on the `models`
 * capability. A local one needs the resolver, which only Node callers have.
 */
function resolveModels(
  ir: IrDocument,
  registry: BlockRegistry,
  resolver: ModelResolver | undefined,
): Map<string, ResolvedModelAsset> {
  const models = new Map<string, ResolvedModelAsset>();
  const errors: Diagnostic[] = [];
  for (const node of ir.nodes) {
    const definition = registry.byType.get(node.type);
    if (definition?.props[MODEL_SOURCE]?.kind !== 'url') continue;
    if ((definition.props[MODEL_SOURCE] as { asset?: string }).asset !== 'models') continue;
    const reference = node.props[MODEL_SOURCE];
    if (typeof reference !== 'string') continue;
    const path = pathKey(node.path, MODEL_SOURCE);
    if (resolver === undefined) {
      if (isRemote(reference))
        models.set(node.id, { kind: 'remote', uri: reference, connectOrigins: [] });
      else
        errors.push({
          code: 'SPEC_VALIDATION_ERROR',
          severity: 'error',
          path,
          nodeId: node.id,
          message: `local model "${reference}" needs a compile from a spec file, which can read it`,
          details: {
            fix: 'compile the spec file with the CLI or the local MCP server, or use a remote URL under the models capability',
          },
        });
      continue;
    }
    const result = resolver(reference, path, ir.policy.network);
    for (const diagnostic of result.diagnostics)
      if (diagnostic.severity === 'error') errors.push({ ...diagnostic, nodeId: node.id });
    if (result.asset !== undefined) models.set(node.id, result.asset);
  }
  const first = errors[0];
  if (first !== undefined) {
    throw new RenderError(first.code, first.message, {
      path: first.path,
      ...(first.nodeId === undefined ? {} : { nodeId: first.nodeId }),
      details: { ...(first.details ?? {}), diagnostics: errors },
    });
  }
  return models;
}

/** Read every `point-cloud-3d` block's `src` file; warnings go to the compile result. */
function resolvePointClouds(
  ir: IrDocument,
  resolver: PointCloudResolver | undefined,
  warnings: Diagnostic[],
): Map<string, PointCloudColumns> {
  const clouds = new Map<string, PointCloudColumns>();
  const errors: Diagnostic[] = [];
  for (const node of ir.nodes) {
    if (node.type !== 'point-cloud-3d' || typeof node.props.src !== 'string') continue;
    const path = pathKey(node.path, 'src');
    if (resolver === undefined) {
      errors.push({
        code: 'SPEC_VALIDATION_ERROR',
        severity: 'error',
        path,
        nodeId: node.id,
        message: `point cloud "${node.props.src}" needs a compile from a spec file, which can read it`,
        details: {
          fix: 'compile the spec file with the CLI or the local MCP server, or put the points in data columns',
        },
      });
      continue;
    }
    const result = resolver(node.props.src, path);
    for (const diagnostic of result.diagnostics)
      (diagnostic.severity === 'error' ? errors : warnings).push({
        ...diagnostic,
        nodeId: node.id,
      });
    if (result.cloud !== undefined) clouds.set(node.id, result.cloud);
  }
  const first = errors[0];
  if (first !== undefined) {
    throw new RenderError(first.code, first.message, {
      path: first.path,
      ...(first.nodeId === undefined ? {} : { nodeId: first.nodeId }),
      details: { ...(first.details ?? {}), diagnostics: errors },
    });
  }
  return clouds;
}

/** True when a block plays audio or video embedded in the spec. */
function usesEmbeddedMedia(ir: IrDocument): boolean {
  const assets = Object.values(ir.assets ?? {});
  if (!assets.some((asset) => asset.kind === 'audio' || asset.kind === 'video')) return false;
  return ir.nodes.some((node) => /"data:(?:audio|video)\//u.test(JSON.stringify(node.props)));
}

/**
 * The spec an editable page embeds: the source spec with every block id
 * written in, so the editor's structural edits keep ids that do not move.
 */
function editableSource(
  parsed: unknown,
  options: RenderOptions,
  theme: ResolvedTheme,
  draws: boolean,
): { source: string; document: string; compiler?: string; history?: string } {
  const documentId = options.documentId;
  const materialized = materializeIds(parsed);
  if (!materialized.ok) throwFirstError(materialized.diagnostics);
  if (documentId !== undefined && !isDocumentId(documentId)) {
    throw new RenderError(
      'SPEC_VALIDATION_ERROR',
      'documentId is 1 to 64 lowercase letters, digits or dashes',
      { path: '$', details: { option: 'documentId' } },
    );
  }
  const id = documentId ?? documentIdFrom(specHash(materialized.spec as JsonValue));
  if (options.editorCompiler !== undefined && /<\/script/iu.test(options.editorCompiler)) {
    throw new RenderError('INTERNAL_ERROR', 'the editor compiler bundle must not contain </script');
  }
  return {
    source: serializeJsonForScript(materialized.spec),
    // A theme given as an option is not in the spec: the page needs it to
    // recompile itself the same way.
    document: serializeJsonForScript({
      id,
      ...(options.theme !== undefined && isJsonValue(options.theme)
        ? { theme: options.theme }
        : {}),
      // Presets outside the built-in catalog (a theme file, a user or project
      // preset) travel as typed theme data, so the in-page compiler resolves
      // the same theme; their file paths stay out of the page.
      ...embeddedPresets(theme, options.themeCatalog),
    }),
    ...(options.editorCompiler === undefined
      ? {}
      : {
          compiler:
            draws || options.keepEditorCompiler === true || holdsFrame(options.editableHistory)
              ? options.editorCompiler
              : withoutCanvasPart(options.editorCompiler),
        }),
    ...(options.editableHistory === undefined
      ? {}
      : { history: serializeJsonForScript(options.editableHistory) }),
  };
}

/** A preset as typed data: what a preset file holds, without its path or origin. */
type EmbeddedPreset = Omit<PresetEntry, 'origin' | 'file'>;

/**
 * The presets of the resolved theme's chain that the built-in catalog does
 * not hold as they are, as typed data an editable page carries (`themes`).
 */
function embeddedPresets(
  theme: ResolvedTheme,
  catalog: ThemeCatalog | undefined,
): { themes?: EmbeddedPreset[] } {
  if (catalog === undefined) return {};
  const themes: EmbeddedPreset[] = [];
  for (const name of theme.chain) {
    const entry = catalog.entries[name];
    if (entry === undefined || entry.origin === 'built-in') continue;
    themes.push({
      name: entry.name,
      version: entry.version,
      description: entry.description,
      ...(entry.extends === undefined ? {} : { extends: entry.extends }),
      tokens: { ...entry.tokens },
      dark: { ...entry.dark },
      ...(entry.recipes === undefined ? {} : { recipes: { ...entry.recipes } }),
      ...(entry.icons === undefined ? {} : { icons: entry.icons }),
    });
  }
  return themes.length === 0 ? {} : { themes };
}

/** Run the full pipeline and return everything it produced. */
export function compile(spec: unknown, options: RenderOptions = {}): CompileResult {
  const profiler = options.profiler;
  const stage = <T>(name: ProfileStage, run: () => T): T =>
    profiler === undefined ? run() : profiler.time(name, run);
  const registry = options.registry ?? DEFAULT_REGISTRY;
  const source = options.source === undefined ? {} : { source: options.source };
  // Text is parsed as its own stage. Each stage throws its own failure, so a
  // profile names the stage a failed compile stopped in, and the error is the
  // one normalization has always reported.
  const parsed =
    typeof spec === 'string' ? stage('parse', () => parseText(spec, registry, source)) : spec;
  if (profiler !== undefined && typeof spec === 'string') {
    profiler.count('inputBytes', new TextEncoder().encode(spec).byteLength);
  }
  const normalized: NormalizeResult = stage('compile.normalize', () => {
    const result = normalizeSpec(parsed, { registry, ...source });
    profiler?.count('inputNodes', result.ir.nodes.length);
    throwFirstError(result.diagnostics);
    return result;
  });

  const ir = normalized.ir;
  // The built-in catalog is a deterministic asset rebuilt on every compile
  // that is not handed one: the profile counts each rebuild as a miss.
  if (options.themeCatalog === undefined) profiler?.cache('theme-catalog', false);
  const themeBag = new DiagnosticBag();
  const resolved = stage('compile.theme', () => {
    const theme = resolveTheme(
      options.theme ?? ir.theme,
      themeBag,
      options.themeCatalog ?? builtinThemeCatalog(),
    );
    throwFirstError(themeBag.errors());
    if (theme === undefined) {
      throw new RenderError('INTERNAL_ERROR', 'theme resolution failed without a diagnostic');
    }
    return theme;
  });

  const includeThemeToggle = options.themeToggle !== false;
  const features = collectFeatures(ir, includeThemeToggle);
  stage('compile.verify-ir', () => {
    const irDiagnostics = verifyIr(ir, features);
    if (irDiagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      throw new RenderError('INTERNAL_ERROR', 'IR verification failed', {
        path: '$',
        details: { diagnostics: irDiagnostics },
      });
    }
  });

  const renderWarnings: Diagnostic[] = [];
  const { models, pointClouds } = stage('compile.assets', () => ({
    models: resolveModels(ir, registry, options.modelResolver),
    pointClouds: resolvePointClouds(ir, options.pointCloudResolver, renderWarnings),
  }));
  if (options.localAssetCheck !== undefined) {
    renderWarnings.push(...missingLocalAssets(ir, registry, options.localAssetCheck));
  }
  const liveFrame = options.livePreview !== undefined;
  const {
    body,
    usesIcons,
    fontFaces,
    live: liveBody,
  } = stage('compile.body', () =>
    renderBody(ir, resolved, features, {
      ...(liveFrame ? { liveKeys: liveBlockKeys(parsed, ir) } : {}),
      registry,
      warnings: renderWarnings,
      models,
      pointClouds,
      ...(options.diagramAdapter === undefined ? {} : { diagramAdapter: options.diagramAdapter }),
      ...(options.livePreview === undefined ? {} : { livePreview: options.livePreview }),
    }),
  );
  const live = liveFrame;
  // Code panels live in several blocks and nested props, and only some
  // languages are highlighted, so the emitted tokens decide this sheet.
  if (body.includes(SYNTAX_TOKEN_MARKUP)) features.add('syntax');
  // Only a contract 2 drawing with declared capabilities gets viewer controls.
  if (body.includes(DIAGRAM_VIEWER_MARKUP)) features.add('diagram-viewer');
  // Citation links come from several blocks and item props.
  if (body.includes(CITE_MARKUP)) features.add('cite');
  const marked: readonly (readonly [string, RuntimeFeature])[] = [
    [ANNOTATION_MARKUP, 'annotation'],
    [KIND_MARKUP, 'source-kind'],
    [STORY_EXHIBIT_MARKUP, 'story-exhibit'],
    [STORY_CHART_MARKUP, 'story-chart'],
    [STORY_KPI_ATTRIBUTE, 'story-kpi'],
    [SIGNAL_MARKUP, 'signal'],
    [HIGHLIGHT_MARKUP, 'chart-highlight'],
    [STAT_LINK_MARKUP, 'stat-link'],
    [STAT_FIT_MARKUP, 'stat-fit'],
    [STAT_HOLD_MARKUP, 'stat-hold'],
    [QUOTE_BREAK_MARKUP, 'quote-break'],
    [CODE_MARKUP, 'code-wrap'],
    [TABLE_MARKUP, 'table-fit'],
    [HERO_MARKUP, 'hero-text'],
  ];
  for (const [markup, feature] of marked) {
    if (holdsMarkup(body, markup)) features.add(feature);
  }
  // A revision can turn any of these on: a text that grew too long, or the first
  // code panel, table or hero, or a chart moved into a column. A live frame
  // carries them from the start, so such a change patches in place; their rules
  // only reach the blocks that need them.
  if (live) {
    for (const feature of LATE_FEATURES) features.add(feature);
    if (features.has('chart')) features.add(NARROW_CHART_FEATURE.name);
  }
  // A block group's own sheet for one variant or slot is found the same way.
  for (const feature of registry.features) {
    if (feature.markup !== undefined && holdsMarkup(body, feature.markup)) {
      features.add(feature.name);
    }
  }
  const moduleFeatures = registry.features.filter((feature) => features.has(feature.name));
  // Faces come first and need the rendered text, which decides their subsets.
  const motionUsed = usedMotionRecipes(ir, body);
  // Only diagram recipes with no drawing to move: nothing of motion ships.
  if (motionUsed.size === 0) features.delete('motion');
  const fonts = stage('compile.fonts', () => {
    const themed = new Set(embeddedFamilies(resolved).map((font) => font.family));
    const drawn = [...fontFaces.keys()].filter((family) => !themed.has(family)).sort();
    return [
      embeddedFontCss(resolved, `${ir.meta.title}\n${body}`),
      ...drawn.map((family) => fontFaces.get(family) as string),
    ]
      .filter(Boolean)
      .join('\n');
  });
  const editable = options.editable === true && !live;
  if (options.editable === true && live) {
    // A live preview frame is replaced as the agent writes, so it never
    // carries the editor; say so rather than drop the option silently.
    renderWarnings.push({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: '$',
      message:
        'editable is ignored in a live preview; compile the finished spec with editable: true to get the editor',
      details: { option: 'editable', reason: 'live-preview' },
    });
  }
  const edit = editable
    ? editableSource(parsed, options, resolved, features.has('canvas-frame'))
    : undefined;
  // Deck slides paint their own ground in print, so they keep the chosen scheme.
  const paper = options.keepDarkPrint === true ? (sheet: string) => sheet : screenOnlyDarkScheme;
  const css = stage('compile.css', () =>
    [
      fonts,
      paper(
        buildCss(
          features,
          moduleFeatures,
          resolved,
          ir,
          usesIcons,
          motionUsed,
          live,
          // A later revision of a live frame may add its first title.
          live || body.includes(SECTION_HEAD_MARKUP),
        ),
      ),
      editable ? `${EDITOR_CSS}\n${EDITOR_WIDGET_CSS}\n${HISTORY_CSS}` : '',
    ]
      .filter((sheet) => sheet !== '')
      .join('\n'),
  );
  const runtimeNeeded = features.size > 0 || bodyNeedsRuntime(body) || live;
  const pageJs = stage('compile.runtime', () =>
    runtimeNeeded
      ? localizeChromeRuntime(
          buildRuntime({
            features,
            state: ir.state,
            hasBindings: bodyNeedsRuntime(body),
            moduleFeatures,
            motion: motionUsed,
            themeAction: usesThemeAction(ir),
            livePreview: live,
            marks: numberMarks(ir.meta.locale),
          }),
          ir.meta.locale,
        )
      : '',
  );
  const js = editable
    ? [pageJs, options.editorRuntime ?? EDITOR_RUNTIME].filter((part) => part !== '').join('\n')
    : pageJs;

  const assembled = stage('compile.assemble', () =>
    assembleDocument({
      ir,
      compilerVersion: ir.compilerVersion,
      css,
      js,
      body,
      // A live frame holds its first paint for the faces instead.
      fontPreloads: live ? [] : embeddedFontPreloads(resolved, `${ir.meta.title}\n${body}`),
      allowedOrigins: collectOrigins(ir, registry, DISPLAY_CAPABILITIES),
      connectOrigins: [
        ...collectOrigins(ir, registry, CONNECT_CAPABILITIES),
        ...[...models.values()].flatMap((model) => model.connectOrigins),
      ],
      modelLoader: models.size > 0,
      ...(editable || usesEmbeddedMedia(ir) ? { embeddedMedia: true } : {}),
      themeToggle: includeThemeToggle,
      density: resolved.density,
      motion: motionPolicyOf(resolved.motionPolicy),
      recipes: resolved.recipes,
      outline: renderOutline(ir),
      // Declared by the blocks themselves: the theme toggle alone announces nothing.
      // A live frame may gain a block that announces, so it has the region already.
      liveRegion:
        live ||
        needsLiveRegion(new Set(ir.nodes.flatMap((node) => node.runtimeFeatures)), moduleFeatures),
      ...(edit === undefined
        ? {}
        : {
            editSource: edit.source,
            editDocument: edit.document,
            editManifest: serializeJsonForScript(editorManifest(registry)),
            ...(edit.compiler === undefined ? {} : { editCompiler: edit.compiler }),
            ...(edit.history === undefined ? {} : { editHistory: edit.history }),
          }),
    }),
  );

  stage('compile.verify', () => {
    const verification = verifyDocument({
      html: assembled.html,
      ir,
      csp: assembled.csp,
      styleNonce: assembled.styleNonce,
      scriptNonce: assembled.scriptNonce,
      features,
      css,
      js,
      moduleFeatures,
    });
    const verificationErrors = verification.filter((diagnostic) => diagnostic.severity === 'error');
    if (verificationErrors.length > 0) {
      throw new RenderError('INTERNAL_ERROR', 'emitted document failed verification', {
        path: '$',
        details: { diagnostics: verificationErrors },
      });
    }
  });

  // A live frame records its asset manifest on the root element; the cut
  // regions are exactly what the preview may swap without a reload.
  let livePartsResult: LiveFrameParts | undefined;
  if (liveBody !== undefined) {
    const outline = renderOutline(ir);
    const manifest = liveManifest(assembled.html, {
      // The title stands right before the list, and comes and goes with a hero.
      list: `${liveBody.title}${liveBody.list}`,
      sprite: liveBody.sprite,
      outline,
    });
    assembled.html = withLiveManifest(assembled.html, manifest);
    const { blocks, sprite, title } = liveBody;
    livePartsResult = { manifest, blocks, sprite, outline, title };
  }
  const { hash, bytes } = stage('compile.hash', () => ({
    hash: stableHash(assembled.html),
    bytes: new TextEncoder().encode(assembled.html).byteLength,
  }));
  const emittedFeatures = [
    ...FEATURE_ORDER.filter((feature) => features.has(feature)),
    ...moduleFeatures.map((feature) => feature.name),
  ];
  const warnings = [
    ...normalized.diagnostics.filter((diagnostic) => diagnostic.severity === 'warning'),
    ...themeBag.warnings(),
    ...renderWarnings,
  ];
  profiler?.count('outputBytes', bytes);
  profiler?.count('outputFeatures', emittedFeatures.length);
  profiler?.count('warnings', warnings.length);
  return {
    html: assembled.html,
    hash,
    bytes,
    ir,
    theme: resolved,
    features: emittedFeatures,
    warnings,
    ...(livePartsResult === undefined ? {} : { live: livePartsResult }),
  };
}

/**
 * Parse spec text. A parse failure is reported by normalizing the raw text,
 * which yields exactly the error compile has always thrown, so the throw
 * happens inside the `parse` stage. A document that parses to a bare string
 * hands the text on unchanged, and normalization reports it as before.
 */
function parseText(text: string, registry: BlockRegistry, source: { source?: string }): unknown {
  let document: unknown;
  try {
    document = parseSpec(text, source);
  } catch (error) {
    if (!(error instanceof RenderError)) throw error;
    throwFirstError(normalizeSpec(text, { registry, ...source }).diagnostics);
    throw error;
  }
  return typeof document === 'string' ? text : document;
}

/** Throw the first error-severity diagnostic, carrying all of them as details. */
function throwFirstError(diagnostics: readonly Diagnostic[]): void {
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  const first = errors[0];
  if (first === undefined) return;
  throw new RenderError(first.code, first.message, {
    path: first.path,
    ...(first.nodeId === undefined ? {} : { nodeId: first.nodeId }),
    details: { ...(first.details ?? {}), diagnostics: errors },
  });
}

/** Compile a spec to a standalone HTML artifact. */
export function render(spec: unknown, options: RenderOptions = {}): string {
  return compile(spec, options).html;
}

/** True when the emitted document needs the interaction runtime. */
export function documentNeedsRuntime(result: CompileResult): boolean {
  return result.html.includes('<script nonce=');
}

export { loadTheme, needsLiveRegion };
