/**
 * The reconcilable parts of a live preview frame (#104, epic #101).
 *
 * A live frame (`RenderOptions.livePreview`) is compiled from the whole
 * validated spec, like every other page. This module describes it in the terms
 * the preview needs to update a frame that is already open instead of loading
 * a new one:
 *
 * - each top-level block, keyed like live events (author `id`, or `#<index>`),
 *   with a hash of its compiled markup and the lifecycle its widgets need;
 * - the page-level regions that may change between revisions without touching
 *   any asset: the page title, the icon sprite and the outline navigation;
 * - a manifest: the hash of everything else in the document (head, CSP,
 *   stylesheet, fonts, runtime, theme attributes, page frame). Two frames with
 *   the same manifest load the same assets, so swapping blocks between them is
 *   safe; a different manifest means a new feature sheet, font subset, runtime
 *   module, CSP allowance or theme, and the preview loads the whole frame.
 *
 * Nothing here reaches a final page: `compile(spec)` without `livePreview` never
 * calls it. No Node-only import is allowed here; the Worker bundles this module.
 */

import { stableHash } from '../hash.js';
import type { IrDocument, IrNode } from '../ir.js';
import type { BlockRegistry } from '../registry/block-module.js';
import type { CoreRuntimeFeature, RuntimeFeature } from '../registry/roster.js';
import { DIAGRAM_VIEWER_MARKUP } from './diagram-viewer.js';
import { escapeAttribute } from './escape.js';

/**
 * How a block's widgets survive an in-place update:
 *
 * - `static`: nothing to wire, or wiring that works through document-level
 *   delegation (dialogs, copy, theme, bindings) or reads the DOM when used
 *   (diagram print): the markup is swapped and that is all.
 * - `mount`: a scoped mount exists (tabs, carousel, slider, search filter,
 *   before/after, 3D scenes): the frame mounts the new subtree and releases the
 *   old one, so no listener, observer or WebGL context is left behind.
 * - `remount`: the widget holds page-wide observers or references into other
 *   blocks (data table, review, controls, filter bar, lightbox, diagram viewer,
 *   lifecycle motion recipes). The preview reloads the frame instead, keeping
 *   the reader's scroll position, focus and edited fields.
 */
export type LiveLifecycle = 'static' | 'mount' | 'remount';

/**
 * The lifecycle of every core feature. A `Record` over `CoreRuntimeFeature`, so
 * a new core feature does not compile until it is classified here, and
 * `tests/unit/live-reconcile.test.ts` checks each `wire*()` call `buildRuntime`
 * emits against it.
 */
export const CORE_LIFECYCLES: Readonly<Record<CoreRuntimeFeature, LiveLifecycle>> = {
  // Per-element wiring with a scoped mount (`liveMount`).
  tabs: 'mount',
  carousel: 'mount',
  slider: 'mount',
  filter: 'mount',
  'before-after': 'mount',
  // Holds page-wide state: reload instead of patching.
  'diagram-viewer': 'remount',
  // Delegated at document level or CSS-only.
  accordion: 'static',
  copy: 'static',
  syntax: 'static',
  theme: 'static',
  dialog: 'static',
  chart: 'static',
  media: 'static',
  'media-size': 'static',
  bento: 'static',
  marquee: 'static',
  terminal: 'static',
  tree: 'static',
  kpi: 'static',
  showcase: 'static',
  cta: 'static',
  frame: 'static',
  checklist: 'static',
  state: 'static',
  cite: 'static',
  annotation: 'static',
  'source-kind': 'static',
  'story-exhibit': 'static',
  'story-chart': 'static',
  'story-kpi': 'static',
  signal: 'static',
  'chart-highlight': 'static',
  'stat-link': 'static',
  'stat-fit': 'static',
  'stat-hold': 'static',
  'quote-break': 'static',
  'code-wrap': 'static',
  'table-fit': 'static',
  'hero-text': 'static',
  // Lifecycle motion recipes are caught from the markup (`LIFECYCLE_MOTION`).
  motion: 'static',
  // Page-level wiring that reads the whole document: the print handler queries
  // diagrams when printing, and the frame re-wires the outline after each patch.
  diagram: 'static',
  outline: 'static',
};

const isCoreFeature = (feature: RuntimeFeature): feature is CoreRuntimeFeature =>
  Object.hasOwn(CORE_LIFECYCLES, feature);

/** Registry features with a scoped mount; every other scripted one remounts. */
const MOUNTED_MODULES: ReadonlySet<string> = new Set(['three']);

/** Motion recipes driven by a runtime lifecycle rather than CSS alone. */
const LIFECYCLE_MOTION = /\sdata-ak-motion="(?:tabs-slide|fade-swap|dialog-pop|diagram-[a-z-]+)"/u;

/** One top-level block of a live frame. */
export interface LiveFrameBlock {
  /** The live key: author `id`, or `#<index>`. */
  key: string;
  /** Hash of the block's compiled markup, independent of its live marks. */
  hash: string;
  life: LiveLifecycle;
  /** The keyed outer element, marks included. */
  html: string;
}

/** What the preview needs to reconcile a frame; set only on live frames. */
export interface LiveFrameParts {
  manifest: string;
  blocks: LiveFrameBlock[];
  /** The icon sprite element, or '' when the page has no icon. */
  sprite: string;
  /** The outline navigation, or '' when the page is too short for one. */
  outline: string;
  /** The page title heading, or '' when a block heads the page. */
  title: string;
}

/** Every feature a node and its nested blocks declare. */
function subtreeFeatures(node: IrNode, byId: ReadonlyMap<string, IrNode>): Set<RuntimeFeature> {
  const features = new Set<RuntimeFeature>();
  const visit = (current: IrNode): void => {
    for (const feature of current.runtimeFeatures) features.add(feature);
    const nested = [...current.children, ...Object.values(current.slots ?? {}).flat()];
    for (const id of nested) {
      const child = byId.get(id);
      if (child !== undefined) visit(child);
    }
  };
  visit(node);
  return features;
}

/**
 * The lifecycle one runtime feature needs in a live frame: a core feature's
 * from `CORE_LIFECYCLES`; a registry feature with a script lands in `mount` or
 * `remount`, and one without a script is `static`.
 */
export function featureLifecycle(feature: RuntimeFeature, registry: BlockRegistry): LiveLifecycle {
  if (isCoreFeature(feature)) return CORE_LIFECYCLES[feature];
  const module = registry.features.find((candidate) => candidate.name === feature);
  if (module?.script === undefined) return 'static';
  return MOUNTED_MODULES.has(feature) ? 'mount' : 'remount';
}

/** The lifecycle a top-level block needs, from its features and its markup. */
export function blockLifecycle(
  node: IrNode,
  byId: ReadonlyMap<string, IrNode>,
  registry: BlockRegistry,
  html: string,
): LiveLifecycle {
  if (html.includes(DIAGRAM_VIEWER_MARKUP) || LIFECYCLE_MOTION.test(html)) return 'remount';
  let life: LiveLifecycle = 'static';
  for (const feature of subtreeFeatures(node, byId)) {
    const needs = featureLifecycle(feature, registry);
    if (needs === 'remount') return 'remount';
    if (needs === 'mount') life = 'mount';
  }
  return life;
}

/**
 * The live keys of the root's children, in order: author `id` or `#<index>`,
 * read from the spec exactly as live events key blocks. Falls back to the IR
 * ids when the spec and the IR disagree on the count.
 */
export function liveBlockKeys(spec: unknown, ir: IrDocument): string[] {
  const root = ir.nodes.find((node) => node.id === ir.rootId);
  const ids = root?.children ?? [];
  const blocks =
    spec !== null &&
    typeof spec === 'object' &&
    Array.isArray((spec as { blocks?: unknown }).blocks)
      ? ((spec as { blocks: unknown[] }).blocks as unknown[])
      : [];
  if (blocks.length !== ids.length) return [...ids];
  return blocks.map((block, index) => {
    const id =
      block !== null && typeof block === 'object' ? (block as { id?: unknown }).id : undefined;
    return typeof id === 'string' && id !== '' ? id : `#${index}`;
  });
}

const OPENING_TAG = /^(\s*<[a-zA-Z][\w-]*)([^>]*)>/u;

/** The two attributes a frame patches a block by. */
export function liveStamp(key: string, hash: string): string {
  return `data-ak-live-key="${escapeAttribute(key)}" data-ak-live-hash="${hash}"`;
}

/** Key a top-level block's outer element (its `visibleWhen` wrapper, if any). */
export function withLiveKey(html: string, block: Omit<LiveFrameBlock, 'html'>): string {
  return html.replace(
    OPENING_TAG,
    (_match, open: string, rest: string) =>
      `${open}${rest} ${liveStamp(block.key, block.hash)} data-ak-live-life="${block.life}">`,
  );
}

/** A stamp inside an opening tag, so page text that quotes one is left as written. */
const LIVE_STAMP = /(<[a-zA-Z][^<>]*?\s)(data-ak-live-key="[^"]*" data-ak-live-hash="[a-z0-9]+")/gu;

/** Replace the stamps named in `stamps`, each keyed by the stamp it replaces. */
export function restamp(html: string, stamps: ReadonlyMap<string, string>): string {
  if (stamps.size === 0) return html;
  return html.replace(
    LIVE_STAMP,
    (_match, tag: string, stamp: string) => `${tag}${stamps.get(stamp) ?? stamp}`,
  );
}

/** Hash of a block's markup before any live attribute was added. */
export function blockHash(html: string): string {
  return stableHash(html);
}

/**
 * The frame's manifest: its document with every reconcilable region cut out.
 * `list` is the page title heading, if any, and the top-level block list, as the
 * page renderer emitted them.
 */
export function liveManifest(
  html: string,
  regions: { list: string; sprite: string; outline: string },
): string {
  let rest = html;
  for (const region of [regions.list, regions.sprite, regions.outline]) {
    if (region === '') continue;
    const at = rest.lastIndexOf(region);
    if (at >= 0) rest = `${rest.slice(0, at)}\u0000${rest.slice(at + region.length)}`;
  }
  return stableHash(rest);
}

/** Record the manifest on the root element, where the frame runtime reads it. */
export function withLiveManifest(html: string, manifest: string): string {
  return html.replace('<html ', `<html data-ak-live-manifest="${manifest}" `);
}
