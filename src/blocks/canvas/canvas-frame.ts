/**
 * A frame of an `.akdesign` drawn into the page from a pinned copy.
 *
 * The spec carries the copy as an embedded asset, so the page builds offline
 * and the same bytes every time; the compiler never reads the design file.
 * `source` only says where the copy came from, for `ak-render canvas frame`
 * to compare and refresh, one page at a time and only when asked.
 */

import { pathKey } from '../../diagnostics.js';
import { derivedNodeId } from '../../hash.js';
import type { IrNode } from '../../ir.js';
import type { BlockModule, CheckContext } from '../../registry/block-module.js';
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
import {
  figureCaption,
  nodeAttributes,
  sectionAnchor,
  stringProp,
} from '../../render/block-helpers.js';
import { escapeAttribute, escapeText, escapeUrl, renderAttributes } from '../../render/escape.js';
import type { RenderContext } from '../../render/render-context.js';
import { assetReferenceId, type EmbeddedAsset } from '../../spec/embedded-assets.js';
import {
  type DrawnFrame,
  drawFrame,
  loadSnapshot,
  mergeFontFaces,
  readSnapshotAsset,
} from './drawing.js';

interface WidgetLink {
  layer: string;
  block: string;
}

/**
 * The well-formed entries of `widgets`, each with its place in the list. An
 * entry of the wrong shape already has its own diagnostic, so it is left out.
 */
function widgetLinks(node: IrNode): (WidgetLink & { index: number })[] {
  const widgets: unknown = node.props.widgets;
  if (!Array.isArray(widgets)) return [];
  return widgets.flatMap((entry, index) =>
    typeof entry?.layer === 'string' && typeof entry?.block === 'string'
      ? [{ layer: entry.layer, block: entry.block, index }]
      : [],
  );
}

// Checking a block draws it, so the drawing is kept for the render that follows.
const drawings = new WeakMap<EmbeddedAsset, Map<string, DrawnFrame>>();

function draw(
  node: IrNode,
  assets: ReadonlyMap<string, EmbeddedAsset> | undefined,
  blockById: (id: string) => IrNode | undefined,
): DrawnFrame {
  const asset = readSnapshotAsset(stringProp(node, 'snapshot'), assets);
  const labels = new Map(
    widgetLinks(node).flatMap(({ layer, block }) => {
      const target = blockById(block);
      return target ? [[layer, titleOf(target, block)] as const] : [];
    }),
  );
  const key = JSON.stringify([node.id, ...labels]);
  const cached = drawings.get(asset)?.get(key);
  if (cached) return cached;
  const drawn = drawFrame(loadSnapshot(asset).document, `ak-cv-${node.id}-`, labels);
  const byNode = drawings.get(asset) ?? new Map<string, DrawnFrame>();
  drawings.set(asset, byNode.set(key, drawn));
  return drawn;
}

const assetMap = (assets: Record<string, EmbeddedAsset> | undefined) =>
  new Map(Object.entries(assets ?? {}));

/** What a mapped layer is called: the block's title, else the id that names it. */
const titleOf = (block: IrNode, id: string): string => {
  const title = block.props.title;
  return typeof title === 'string' && title.trim() !== '' ? title : id;
};

/**
 * How to get a readable copy back. A command names the block by its id, or by
 * its place when the author gave it none or an unusable one.
 */
function pinAgain(node: IrNode): string {
  const derived = derivedNodeId(node.type, node.path);
  const block =
    node.id === derived || node.id.startsWith(`${derived}-`)
      ? // The path starts at `$`, which a JSON Pointer does not name.
        node.path
          .slice(1)
          .replace(/\[(\d+)\]/g, '/$1')
          .replaceAll('.', '/')
      : node.id;
  const source = node.props.source as { frame?: string } | undefined;
  return source?.frame === undefined
    ? 'delete this block and pin the frame again with `ak-render canvas frame embed <spec> <design.akdesign> --frame <id> --alt <text>`'
    : `pin it again with \`ak-render canvas frame refresh <spec> --block ${block} --source <design.akdesign>\``;
}

/** A widget layer the page maps to one of its own blocks is named after it. */
function related(node: IrNode, context: RenderContext) {
  return widgetLinks(node).flatMap(({ block }) => {
    const target = context.byId(block);
    if (!target) return [];
    const text = titleOf(target, block);
    // Only sections carry an anchor a link can go to.
    const href = target.type === 'section' ? `#${sectionAnchor(target.id)}` : undefined;
    return [{ text, href }];
  });
}

function render(node: IrNode, context: RenderContext): string {
  const drawn = draw(node, assetMap(context.ir.assets), context.byId);
  if (context.fontFaces) mergeFontFaces(context.fontFaces, drawn.faces);
  const alt = stringProp(node, 'alt');
  // A mapped widget layer already reads as the title of its block.
  const words = drawn.text.map((entry) => `<li>${escapeText(entry.text)}</li>`);
  const links = [
    ...drawn.text.flatMap((entry) => entry.links ?? []),
    ...related(node, context).flatMap(({ text, href }) => (href ? [{ text, href }] : [])),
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

function check(node: IrNode, { bag, byId, assets }: CheckContext): void {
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
    drawn = draw(node, assets, (id) => byId.get(id));
    layers = new Set(
      Object.entries(loadSnapshot(readSnapshotAsset(reference, assets)).document.nodes)
        .filter(([, layer]) => layer.type === 'widget')
        .map(([id]) => id),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'the pinned copy could not be drawn';
    const nothingToDrawWith = (error as { akNoDrawing?: unknown } | null)?.akNoDrawing === true;
    refuse('snapshot', nothingToDrawWith ? message : `${message}; ${pinAgain(node)}`);
    return;
  }
  const source = node.props.source as { frame?: string } | undefined;
  const pinned = loadSnapshot(readSnapshotAsset(reference, assets)).frameId;
  if (source?.frame !== undefined && source.frame !== pinned)
    refuse('source', `source.frame is "${source.frame}" but the pinned copy is of "${pinned}"`);
  for (const { layer, block, index } of widgetLinks(node)) {
    const at = `widgets[${index}]`;
    const shown = drawn.text.some(
      // A layer drawn through instances is keyed by their path.
      (entry) => entry.kind === 'widget' && entry.layer.split('/').at(-1) === layer,
    );
    if (!layers.has(layer) || !shown)
      refuse(
        at,
        `the pinned frame shows no widget layer "${layer.slice(0, 64)}"; remove this entry from widgets, or show that layer in the design and refresh`,
      );
    if (!byId.has(block) || block === node.id)
      refuse(
        at,
        `this page has no other block with the id "${block.slice(0, 64)}"; restore that block, remove this entry from widgets, or delete this drawing`,
      );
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
