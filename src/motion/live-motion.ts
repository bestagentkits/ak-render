/**
 * Live preview choreography: the compiler-owned reveal a live preview frame
 * plays as validated blocks arrive (#103, epic #101).
 *
 * It exists only in the preview frame a live session serves with `live=1`
 * (`RenderOptions.livePreview`). `compile(spec)` without that option, and so
 * every final page, CLI render and `finish`, never contains any of it.
 *
 * Nothing here is an agent input. The skeleton shape and the accents are
 * derived from each top-level block's type, and the spec has no field to pick,
 * tune or suppress them; the viewer's Animations toggle, the reader's
 * reduced-motion setting and the theme `motion-policy` turn them off.
 *
 * The presets reuse the recipe machinery instead of a second engine:
 *
 * - keyframes come from `MOTION_KEYFRAMES` (`ak-m-fade`, `ak-m-fade-out`,
 *   `ak-m-rise`, `ak-m-roll`, `ak-m-draw`), emitted once per page beside any
 *   recipe that shares them;
 * - timing comes from the semantic scale (`--ak-motion-*`) derived from the
 *   theme's `motion-duration`, so the still state zeroes every step;
 * - every animating rule sits behind `MOTION_ALLOWED` and passes
 *   `motionDiagnostics` on every compile, like any other page motion;
 * - the runtime (`live-motion-runtime.ts`) only sets transient attributes and
 *   clears them from the computed animation end, like the recipe lifecycle.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import { MOTION_ALLOWED } from '../render/motion.js';
import type { MotionRole, MotionState } from './recipes.js';
import { motionScaleCss } from './recipes.js';

/** The semantic skeleton classes the issue names, plus a neutral fallback. */
export type LiveSkeletonKind =
  | 'header'
  | 'text'
  | 'card'
  | 'list'
  | 'chart'
  | 'table'
  | 'media'
  | 'video'
  | 'block';

/** What a top-level block does in this frame. */
export type LiveBlockMode = 'enter' | 'change' | 'hold';

/** The blocks a preview frame reveals, keyed like live events (`id` or `#<index>`). */
export interface LivePreviewMarks {
  /** Blocks committed since the viewer's last frame: skeleton, then content, then accents. */
  enter?: readonly string[];
  /** Blocks replaced since the viewer's last frame: accents only. */
  change?: readonly string[];
}

/** Bounds every frame's choreography keeps, whatever the page holds. */
export const LIVE_MOTION_LIMITS = {
  /** Keys accepted per list in one frame request. */
  keysPerFrame: 32,
  /** Blocks that play at the same time. */
  concurrent: 3,
  /** Blocks that play in one frame at all; later ones are shown settled. */
  playsPerFrame: 8,
  /** Rows or items that stagger in one block; later ones arrive with the last. */
  staggerItems: 12,
  /** Figures that roll in one block. */
  figures: 8,
  /** Chart lines, areas, bars and diagram edges that draw in one block. */
  marks: 24,
} as const;

/** Block type to skeleton kind, for the types whose shape is known. */
export const LIVE_SKELETON_KINDS: Readonly<Record<string, LiveSkeletonKind>> = {
  hero: 'header',
  'publication-header': 'header',
  heading: 'header',
  text: 'text',
  'rich-text': 'text',
  quote: 'text',
  callout: 'text',
  alert: 'text',
  story: 'text',
  code: 'text',
  terminal: 'text',
  card: 'card',
  'card-grid': 'card',
  kpi: 'card',
  stats: 'card',
  'metric-breakdown': 'card',
  pricing: 'card',
  testimonial: 'card',
  cta: 'card',
  'key-value': 'card',
  progress: 'card',
  comparison: 'card',
  people: 'card',
  bento: 'card',
  'social-post': 'card',
  'diff-summary': 'card',
  'api-endpoint': 'card',
  list: 'list',
  steps: 'list',
  timeline: 'list',
  checklist: 'list',
  roadmap: 'list',
  kanban: 'list',
  references: 'list',
  'digest-list': 'list',
  'social-feed': 'list',
  'log-viewer': 'list',
  'file-tree': 'list',
  chart: 'chart',
  'diagram-panel': 'chart',
  'benchmark-comparison': 'chart',
  'risk-matrix': 'chart',
  'scatter-3d': 'chart',
  'bars-3d': 'chart',
  table: 'table',
  'data-table': 'table',
  'feature-matrix': 'table',
  'test-results': 'table',
  'schema-viewer': 'table',
  calendar: 'table',
  image: 'media',
  gallery: 'media',
  'annotated-image': 'media',
  'logo-cloud': 'media',
  'before-after': 'media',
  showcase: 'media',
  video: 'video',
  audio: 'card',
};

/** Fallback by catalog category, for a type the table does not name. */
const KIND_BY_CATEGORY: Readonly<Record<string, LiveSkeletonKind>> = {
  content: 'text',
  data: 'card',
  media: 'media',
  showcase: 'card',
  engineering: 'card',
  product: 'card',
};

/**
 * The skeleton kind of a block type. A type whose content cannot be predicted
 * (layout containers, controls) gets the neutral `block` panel, never a fake
 * chart or table.
 */
export function liveSkeletonKind(type: string, category?: string): LiveSkeletonKind {
  return (
    LIVE_SKELETON_KINDS[type] ??
    (category === undefined ? undefined : KIND_BY_CATEGORY[category]) ??
    'block'
  );
}

/** Kinds that draw a frame trace: content that sits on its own surface. */
export const FRAMED_KINDS: readonly LiveSkeletonKind[] = [
  'card',
  'chart',
  'table',
  'media',
  'video',
];

export interface LiveMotionPreset {
  id: string;
  /** Effective states it plays in (ADR 0002); it settles in every other. */
  states: readonly MotionState[];
  role: MotionRole;
  purpose: string;
  /** Skeleton kinds it plays on. */
  kinds: readonly LiveSkeletonKind[];
  /** Which marks trigger it. */
  modes: readonly Exclude<LiveBlockMode, 'hold'>[];
  keyframes: readonly string[];
  /** Upper bound on what one block animates with it. */
  bound: string;
  /** What the viewer sees with motion off, in print and without scripts. */
  reduced: string;
}

const ALL_KINDS: readonly LiveSkeletonKind[] = [
  'header',
  'text',
  'card',
  'list',
  'chart',
  'table',
  'media',
  'video',
  'block',
];

/**
 * The live presets, in the order a block plays them. Derived, never chosen:
 * the compiler maps each block's type to the presets that suit it.
 */
export const LIVE_MOTION_PRESETS: readonly LiveMotionPreset[] = Object.freeze([
  {
    id: 'skeleton-to-content',
    states: ['full'],
    role: 'decoration',
    purpose:
      'A new block first shows the planned shape of its kind over its own laid-out box, then the content fades in as the skeleton fades out.',
    kinds: ALL_KINDS,
    modes: ['enter'],
    keyframes: ['ak-m-fade', 'ak-m-fade-out'],
    bound: 'one skeleton per block, no shimmer, gone after one emphasis step plus one relaxed step',
    reduced: 'The content is shown in place at once; no skeleton is drawn.',
  },
  {
    id: 'frame-trace',
    states: ['full'],
    role: 'decoration',
    purpose: "A one-shot accent line runs once around a new or updated block's frame, then fades.",
    kinds: FRAMED_KINDS,
    modes: ['enter', 'change'],
    keyframes: ['ak-m-draw', 'ak-m-fade-out'],
    bound: 'one trace per block, never looping',
    reduced: 'No trace; the block keeps its own border.',
  },
  {
    id: 'line-draw',
    states: ['full'],
    role: 'decoration',
    purpose:
      'Chart lines, sparklines and diagram relationships draw once; areas, bars and points fade in. Axes, labels and values stay in place throughout.',
    kinds: ['chart', 'card'],
    modes: ['enter', 'change'],
    keyframes: ['ak-m-draw', 'ak-m-fade'],
    bound: `at most ${LIVE_MOTION_LIMITS.marks} marks per block; dashed strokes are left alone`,
    reduced: 'Every line, bar and relationship is drawn in place.',
  },
  {
    id: 'stagger-reveal',
    states: ['full'],
    role: 'decoration',
    purpose: 'Rows and list items arrive one after another.',
    kinds: ['list', 'table', 'card'],
    modes: ['enter'],
    keyframes: ['ak-m-rise', 'ak-m-fade'],
    bound: `the first ${LIVE_MOTION_LIMITS.staggerItems} items stagger; every later item is shown with no animation`,
    reduced: 'Every row and item at once.',
  },
  {
    id: 'figure-roll',
    states: ['full'],
    role: 'decoration',
    purpose:
      'Figures settle upward into place. The text is the final value throughout, so no intermediate number ever reaches the page or assistive technology.',
    kinds: ['card', 'chart', 'table'],
    modes: ['enter', 'change'],
    keyframes: ['ak-m-roll'],
    bound: `at most ${LIVE_MOTION_LIMITS.figures} figures per block`,
    reduced: 'Figures in place.',
  },
  {
    id: 'value-tween',
    states: ['full'],
    role: 'decoration',
    purpose:
      'A figure an update changed counts from its old value to its new one in a hidden layer drawn over it. The real text is the new value from the start, so assistive technology, copy and print never read an intermediate number.',
    kinds: ['card', 'chart', 'table'],
    modes: ['change'],
    keyframes: [],
    bound: `at most ${LIVE_MOTION_LIMITS.figures} figures per block, about 0.9 s, only when the old and new text share a format`,
    reduced: 'The new value in place at once.',
  },
]);

/** Every keyframes name the live choreography animates with. */
export const LIVE_MOTION_KEYFRAMES: ReadonlySet<string> = new Set(
  LIVE_MOTION_PRESETS.flatMap((preset) => preset.keyframes),
);

const SK = 'var(--ak-live-sk)';
const bar = (color = SK) => `linear-gradient(${color},${color})`;

/** Each kind's planned shape, drawn with gradients over the block's real box. */
const SKELETON_SHAPES: Readonly<Record<LiveSkeletonKind, string>> = {
  header: `background-image:${bar()},${bar()},${bar()};background-size:62% 2.1rem,42% .9rem,24% .9rem;background-position:0 0,0 3.1rem,0 4.6rem`,
  text: `background-image:${bar()},${bar()},${bar()},${bar()};background-size:92% .85rem,86% .85rem,90% .85rem,58% .85rem;background-position:0 0,0 1.5rem,0 3rem,0 4.5rem`,
  card: `border:1px solid var(--ak-color-border);background-color:var(--ak-color-surface);background-image:${bar()},${bar()},${bar()};background-size:34% .75rem,46% 1.9rem,72% .75rem;background-position:0 0,0 1.5rem,0 4.2rem`,
  list: `background-image:radial-gradient(circle,${SK} 0 .32rem,transparent .36rem),repeating-linear-gradient(to bottom,${SK} 0 .8rem,transparent .8rem 2.1rem);background-size:1rem 2.1rem,calc(100% - 1.8rem) 100%;background-repeat:repeat-y,no-repeat;background-position:0 -.1rem,1.8rem 0`,
  chart: `border:1px solid var(--ak-color-border);background-color:var(--ak-color-surface);background-image:${bar()},${bar()},repeating-linear-gradient(to top,transparent 0 calc(25% - 1px),var(--ak-live-sk-soft) calc(25% - 1px) 25%);background-size:2px 100%,100% 2px,100% 100%;background-position:0 0,0 100%,0 0`,
  table: `border:1px solid var(--ak-color-border);background-color:var(--ak-color-surface);background-image:${bar()},repeating-linear-gradient(to bottom,transparent 0 .7rem,var(--ak-live-sk-soft) .7rem 1.55rem,transparent 1.55rem 2.3rem);background-size:100% 1.9rem,100% calc(100% - 2.6rem);background-position:0 0,0 2.6rem`,
  media: `background-color:var(--ak-live-sk-soft);background-image:radial-gradient(circle at 50% 50%,${SK} 0 1.25rem,transparent 1.3rem)`,
  video: `background-color:var(--ak-live-sk-soft);background-image:radial-gradient(circle at 50% 50%,transparent 0 1.1rem,${SK} 1.15rem 1.55rem,transparent 1.6rem)`,
  block: `border:1px solid var(--ak-color-border);background-image:${bar()},${bar()};background-size:44% .85rem,70% .85rem;background-position:0 0,0 1.5rem`,
};

/** A block's choreography delays: enter holds the skeleton first. */
const BLOCK_VARS =
  '[data-ak-live-block]{--ak-live-hold:0s;--ak-live-accent:0s}[data-ak-live-block="enter"]{--ak-live-hold:var(--ak-motion-emphasis);--ak-live-accent:calc(var(--ak-motion-emphasis) + var(--ak-motion-fast))}';

const PLAY = '[data-ak-live-play]';

/** Rules that never animate: the overlay layer's placement and look. */
const PLAIN_CSS = [
  '.ak-live-layer{position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;z-index:40;--ak-live-sk:color-mix(in srgb,var(--ak-color-text) 10%,transparent);--ak-live-sk-soft:color-mix(in srgb,var(--ak-color-text) 5%,transparent)}',
  '.ak-live-sk{position:absolute;box-sizing:border-box;overflow:hidden;padding:clamp(.7rem,3%,1.4rem);background-origin:content-box;background-repeat:no-repeat;background-color:var(--ak-color-background);border-radius:var(--ak-radius-medium)}',
  ...Object.entries(SKELETON_SHAPES).map(
    ([kind, shape]) => `.ak-live-sk[data-kind="${kind}"]{${shape}}`,
  ),
  '.ak-live-trace{--ak-live-accent:calc(var(--ak-motion-emphasis) + var(--ak-motion-fast))}.ak-live-trace[data-mode="change"]{--ak-live-accent:0s}',
  '.ak-live-trace{position:absolute;overflow:visible;fill:none;stroke:var(--ak-color-accent);stroke-width:1.5;stroke-linecap:round;filter:drop-shadow(0 0 .35rem color-mix(in srgb,var(--ak-color-accent) 55%,transparent))}',
].join('');

/** Rules that animate; all behind the guard. */
const GUARDED_CSS = [
  `${PLAY}="enter"{animation:ak-m-fade var(--ak-motion-relaxed) var(--ak-ease-enter) var(--ak-live-hold) backwards}`,
  '.ak-live-sk{animation:ak-m-fade-out var(--ak-motion-relaxed) var(--ak-ease-standard) var(--ak-motion-emphasis) both}',
  '.ak-live-trace rect{stroke-dasharray:1;animation:ak-m-draw calc(var(--ak-motion-emphasis) * 2) var(--ak-ease-enter) var(--ak-live-accent) backwards}',
  '.ak-live-trace{animation:ak-m-fade-out var(--ak-motion-relaxed) var(--ak-ease-standard) calc(var(--ak-live-accent) + var(--ak-motion-emphasis) * 2) both}',
  `${PLAY} [data-ak-live-line]{stroke-dasharray:1;animation:ak-m-draw calc(var(--ak-motion-emphasis) * 2) var(--ak-ease-enter) calc(var(--ak-live-accent) + var(--ak-motion-micro) * var(--ak-live-i,0)) backwards}`,
  `${PLAY} [data-ak-live-fade]{animation:ak-m-fade var(--ak-motion-relaxed) var(--ak-ease-enter) calc(var(--ak-live-accent) + var(--ak-motion-micro) * var(--ak-live-i,0)) backwards}`,
  `${PLAY} [data-ak-live-item]{animation:ak-m-rise var(--ak-motion-relaxed) var(--ak-ease-enter) calc(var(--ak-live-accent) + var(--ak-motion-micro) * var(--ak-live-i,0)) backwards}`,
  `${PLAY} tr[data-ak-live-item]{animation-name:ak-m-fade}`,
  `${PLAY} [data-ak-live-fig]{animation:ak-m-roll var(--ak-motion-relaxed) var(--ak-ease-enter) calc(var(--ak-live-accent) + var(--ak-motion-micro) * var(--ak-live-i,0)) backwards}`,
].join('');

/**
 * The live preview stylesheet. The animating keyframes are not here: the
 * caller emits them through `motionRecipeCss(used, LIVE_MOTION_KEYFRAMES)`, so a
 * page that also uses a recipe defines each name once.
 */
export const LIVE_MOTION_CSS = [
  motionScaleCss('[data-ak-live-block],.ak-live-layer'),
  BLOCK_VARS,
  PLAIN_CSS,
  `@media ${MOTION_ALLOWED}{${GUARDED_CSS}}`,
  '@media print{.ak-live-layer{display:none!important}}',
].join('\n');

/** Normalize a frame request's key list: unique, non-empty, bounded. */
export function liveKeys(value: string | null | undefined): string[] {
  if (value === null || value === undefined || value === '') return [];
  const keys: string[] = [];
  for (const raw of value.split(',')) {
    const key = raw.trim();
    if (key === '' || key.length > 128 || keys.includes(key)) continue;
    keys.push(key);
    if (keys.length >= LIVE_MOTION_LIMITS.keysPerFrame) break;
  }
  return keys;
}
