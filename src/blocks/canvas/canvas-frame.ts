/**
 * A frame of an `.akdesign` drawn into the page from a pinned copy.
 *
 * The spec carries the copy as an embedded asset, so the page builds offline
 * and the same bytes every time; the compiler never reads the design file.
 * `source` only says where the copy came from, for `ak-render canvas frame`
 * to compare and refresh, one page at a time and only when asked.
 */

import { loadSnapshot, readSnapshotAsset } from '../../canvas/bridge/asset.js';
import { runtimeDecompressors } from '../../canvas/bridge/decompress.js';
import { type DrawnFrame, drawSnapshot } from '../../canvas/bridge/draw.js';
import { pathKey } from '../../diagnostics.js';
import type { IrNode } from '../../ir.js';
import type { BlockModule, BlockRegistry, CheckContext } from '../../registry/block-module.js';
import {
  anchorProps,
  bool,
  define,
  list,
  obj,
  str,
  txt,
  urlProp,
} from '../../registry/define-helpers.js';
import { figureCaption, nodeAttributes, stringProp } from '../../render/block-helpers.js';
import { sectionAnchor } from '../../render/blocks.js';
import { escapeAttribute, escapeText, escapeUrl, renderAttributes } from '../../render/escape.js';
import type { RenderContext } from '../../render/render-context.js';
import { assetReferenceId, type EmbeddedAsset } from '../../spec/embedded-assets.js';

interface WidgetLink {
  layer: string;
  block: string;
}

function widgetLinks(node: IrNode): WidgetLink[] {
  return (node.props.widgets ?? []) as unknown as WidgetLink[];
}

// Checking a block draws it, so the drawing is kept for the render that follows.
const drawings = new WeakMap<EmbeddedAsset, Map<string, DrawnFrame>>();

function draw(
  node: IrNode,
  assets: ReadonlyMap<string, EmbeddedAsset> | undefined,
  blockById: (id: string) => IrNode | undefined,
  registry: BlockRegistry,
): DrawnFrame {
  const asset = readSnapshotAsset(stringProp(node, 'snapshot'), assets);
  const labels = new Map(
    widgetLinks(node).flatMap(({ layer, block }) => {
      const target = blockById(block);
      return target ? [[layer, titleOf(target, registry)] as const] : [];
    }),
  );
  const key = JSON.stringify([node.id, ...labels]);
  const cached = drawings.get(asset)?.get(key);
  if (cached) return cached;
  const drawn = drawSnapshot(
    loadSnapshot(asset).document,
    `ak-cv-${node.id}-`,
    runtimeDecompressors,
    labels,
  );
  const byNode = drawings.get(asset) ?? new Map<string, DrawnFrame>();
  drawings.set(asset, byNode.set(key, drawn));
  return drawn;
}

const assetMap = (assets: Record<string, EmbeddedAsset> | undefined) =>
  new Map(Object.entries(assets ?? {}));

const titleOf = (block: IrNode, registry: BlockRegistry): string => {
  const title = block.props.title;
  return typeof title === 'string' && title.trim() !== ''
    ? title
    : (registry.modules.get(block.type)?.definition.type ?? block.type);
};

/** A widget layer the page maps to one of its own blocks is named after it. */
function related(node: IrNode, context: RenderContext) {
  return widgetLinks(node).flatMap(({ layer, block }) => {
    const target = context.byId(block);
    if (!target) return [];
    const text = titleOf(target, context.registry);
    // Only sections carry an anchor a link can go to.
    const href = target.type === 'section' ? `#${sectionAnchor(target.id)}` : undefined;
    return [{ layer, text, href }];
  });
}

function render(node: IrNode, context: RenderContext): string {
  const drawn = draw(node, assetMap(context.ir.assets), context.byId, context.registry);
  for (const [family, rules] of drawn.faces) context.fontFaces?.set(family, rules);
  const alt = stringProp(node, 'alt');
  const blocks = new Map(related(node, context).map((entry) => [entry.layer, entry]));
  const words = drawn.text.map((entry) => {
    const named = blocks.get(entry.layer);
    return `<li>${escapeText(named ? `${named.text}, on this page` : entry.text)}</li>`;
  });
  const links = [
    ...drawn.text.flatMap((entry) => entry.links ?? []),
    ...[...blocks.values()].flatMap(({ text, href }) => (href ? [{ text, href }] : [])),
  ].map(
    ({ text, href }) =>
      `<li><a href="${escapeAttribute(escapeUrl(href))}" rel="noreferrer noopener">${escapeText(text)}</a></li>`,
  );
  const svg = renderAttributes({
    class: 'ak-canvas-art',
    role: 'img',
    'aria-label': alt,
    viewBox: drawn.viewBox,
    width: String(drawn.width),
    height: String(drawn.height),
  });
  return [
    `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-canvas' }))}>`,
    `<svg${svg}>${drawn.body}</svg>`,
    words.length ? `<ul class="ak-sr">${words.join('')}</ul>` : '',
    links.length ? `<ul class="ak-canvas-links">${links.join('')}</ul>` : '',
    figureCaption(node.props.caption),
    '</figure>',
  ].join('');
}

function check(node: IrNode, { bag, byId, assets, registry }: CheckContext): void {
  const refuse = (field: string, message: string): void =>
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path: pathKey(node.path, field),
      nodeId: node.id,
      message,
    });
  const reference = stringProp(node, 'snapshot');
  if (assetReferenceId(reference) === undefined) {
    refuse(
      'snapshot',
      'snapshot must be asset:<id>; write the block with `ak-render canvas frame embed`',
    );
    return;
  }
  // A missing asset is already reported at this path.
  if (!assets.has(assetReferenceId(reference) as string)) return;
  let drawn: DrawnFrame;
  let layers: ReadonlySet<string>;
  try {
    drawn = draw(node, assets, (id) => byId.get(id), registry);
    layers = new Set(
      Object.entries(loadSnapshot(readSnapshotAsset(reference, assets)).document.nodes)
        .filter(([, layer]) => layer.type === 'widget')
        .map(([id]) => id),
    );
  } catch (error) {
    refuse(
      'snapshot',
      `${error instanceof Error ? error.message : 'the pinned copy could not be drawn'}; pin it again with \`ak-render canvas frame refresh <spec> --block ${node.id}\``,
    );
    return;
  }
  const source = node.props.source as { frame?: string } | undefined;
  const pinned = loadSnapshot(readSnapshotAsset(reference, assets)).frameId;
  if (source?.frame !== undefined && source.frame !== pinned)
    refuse('source', `source.frame is "${source.frame}" but the pinned copy is of "${pinned}"`);
  for (const [index, { layer, block }] of widgetLinks(node).entries()) {
    const at = `widgets[${index}]`;
    const shown = drawn.text.some(
      (entry) => entry.kind === 'widget' && entry.layer.endsWith(layer),
    );
    if (!layers.has(layer) || !shown)
      refuse(at, `the pinned frame shows no widget layer "${layer.slice(0, 64)}"`);
    if (!byId.has(block) || block === node.id)
      refuse(at, `this page has no other block with the id "${block.slice(0, 64)}"`);
  }
}

const locks = obj(
  {
    content: bool({ description: 'Refuse a refresh until this is removed.' }),
    geometry: bool({ description: 'Refuse a refresh that changes the frame size.' }),
  },
  { description: 'What a refresh of the pinned copy may not change.' },
);

export const canvasFrameBlock: BlockModule = {
  definition: define({
    type: 'canvas-frame',
    category: 'media',
    tags: ['diagram'],
    useCases: ['place a design canvas illustration'],
    purpose: 'A frame of an .akdesign, drawn offline from a pinned copy.',
    summary: 'Canvas frame: a pinned design drawing with its text alternative.',
    props: {
      alt: str({
        required: true,
        maxLength: 2000,
        description: 'What the drawing shows. Its own text is also read out, in order.',
      }),
      snapshot: urlProp({
        required: true,
        embedded: true,
        description:
          'asset:<id> of the pinned copy, written by `ak-render canvas frame embed`. Do not hand-write.',
      }),
      source: obj(
        {
          document: str({ maxLength: 500, description: 'Design file, relative to the spec.' }),
          documentId: str({ maxLength: 64 }),
          frame: str({ maxLength: 64 }),
        },
        { description: 'Where the copy came from. Never read while building the page.' },
      ),
      caption: txt(),
      widgets: list(
        obj({
          layer: str({ required: true, maxLength: 64 }),
          block: str({ required: true, maxLength: 64 }),
        }),
        { maxItems: 50, description: 'Widget layers that stand for blocks of this page.' },
      ),
      locks,
      ...anchorProps,
    },
    runtimeFeatures: ['canvas-frame'],
    sizing: {
      sizes: ['medium', 'large'],
      default: 'medium',
      responsive: 'Scales down to its column; never wider than the frame itself.',
    },
    a11y: 'One image named by alt, followed by its text layers and picture descriptions in reading order; its links are listed below it.',
  }),
  render,
  check,
  authoring: {
    editing: 'opaque',
    category: 'media',
    insertable: false,
  },
};
