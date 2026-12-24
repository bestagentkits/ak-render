/**
 * Whether a pinned copy draws what the design draws: both are drawn with the
 * renderer the exports use and compared without what nobody sees, and every
 * layer that takes a place, seen or not, is compared for that place. Browser-safe.
 */

import { nodeOf } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { anonymise } from '../io/export-svg.js';
import { resolveScene } from '../render/resolved.js';
import { itemSvg } from '../render/scene-svg.js';
import type { FontDecompressors } from '../text/font-container.js';
import { createFontRegistry, documentFonts } from '../text/fonts.js';
import { BridgeError } from './bridge-error.js';

const drawable = (svg: string) => anonymise(svg.replace(/ data-key="[^"]*"/g, ''), new Map());

const tidy = (value: number) => Math.round(value * 1e3) / 1e3;

/** The frame's whole drawing, and each layer's place and part of it in paint order. */
function picture(source: DesignDocument, frameId: string, decompress: FontDecompressors) {
  // A widget is named by the page, and a layer's name is not drawn.
  const nodes = Object.fromEntries(
    Object.entries(source.nodes).map(([id, node]) => {
      const { name: _name, ...kept } = node as DesignNode & { ref?: object };
      if (kept.ref) kept.ref = { ...kept.ref, document: 'page' };
      return [id, kept as DesignNode];
    }),
  );
  const document = { ...source, nodes };
  const fonts = documentFonts(document, decompress).faces;
  const scene = resolveScene(document, createFontRegistry(fonts));
  const root = scene.items.get(frameId);
  // Where the frame stands on the canvas is not part of the drawing.
  if (root) root.shown = { ...root.shown, x: 0, y: 0 };
  const layers: Array<{ key: string; place: string; drawn: string }> = [];
  // A transparent layer is not drawn but takes a place; a hidden one takes none.
  const clear = new Set<string>();
  for (const [key, item] of scene.items)
    if (item.node.opacity === 0 && item.node.hidden !== true) {
      clear.add(key);
      item.node = { ...item.node, hidden: true };
    }
  const walk = (key: string, depth: number) => {
    const item = scene.items.get(key);
    const unseen = clear.has(key);
    if (!item || (item.node.hidden && !unseen)) return;
    const { x, y, width, height } = item.shown;
    const place = `${depth} ${[x, y, width, height].map(tidy).join(' ')}`;
    if (unseen) {
      layers.push({ key, place, drawn: '' });
      return;
    }
    scene.items.set(key, { ...item, shown: { ...item.shown, children: [] } });
    layers.push({ key, place, drawn: drawable(itemSvg(scene, key, { links: true })) });
    scene.items.set(key, item);
    for (const child of item.shown.children) walk(child, depth + 1);
  };
  walk(frameId, 0);
  return { whole: drawable(itemSvg(scene, frameId, { links: true })), layers };
}

export function assertSameDrawing(
  source: DesignDocument,
  frameId: string,
  pinned: DesignDocument,
  decompress: FontDecompressors,
): void {
  const want = picture(source, frameId, decompress);
  const got = picture(pinned, frameId, decompress);
  const differs = (i: number) =>
    want.layers[i]?.place !== got.layers[i]?.place ||
    want.layers[i]?.drawn !== got.layers[i]?.drawn;
  const length = Math.max(want.layers.length, got.layers.length);
  let at = 0;
  while (at < length && !differs(at)) at += 1;
  if (at === length && want.whole === got.whole) return;
  const key = want.layers[at]?.key ?? got.layers[at]?.key ?? frameId;
  const layer = key.split('/').at(-1) as string;
  const within = key.includes('/') ? ` (in instance "${key.split('/')[0]}")` : '';
  const kind = nodeOf(source, layer)?.type ?? 'layer';
  throw new BridgeError(
    'SNAPSHOT_DIFFERS',
    `the pinned copy would not draw ${kind} layer "${layer}"${within} as the design does; give that layer and the transparent layers beside it a fixed size, or hide them instead, then pin it again`,
  );
}
