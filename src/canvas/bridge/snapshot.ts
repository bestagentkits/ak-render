/**
 * A pinned copy of one frame, as a small `.akdesign` of its own: what the frame
 * draws, the definitions its drawn instances use and the assets those name.
 * Layer ids are the source's, so a copy reopens in the Studio as the same
 * layers. Its canonical text is what a page carries and what "has the source
 * changed" compares. Browser-safe.
 */

import { DEFAULT_FONT_FAMILY } from '../../design/default-font.js';
import { parseDesign } from '../../design/parse.js';
import { serializeDesign } from '../../design/serialize.js';
import { nodeOf, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode, InstanceNode, LayoutItem } from '../../design/types.js';
import { decodeBase64 } from '../../spec/embedded-assets.js';
import { sha256Bytes } from '../../spec/sha256.js';
import { referencedAssets } from '../library/references.js';
import { resolveScene } from '../render/resolved.js';
import type { FontDecompressors } from '../text/font-container.js';
import { createFontRegistry, documentFonts } from '../text/fonts.js';
import { BridgeError } from './bridge-error.js';
import { detached } from './detach.js';
import { drawnNodes } from './drawn-only.js';
import { knownAsset } from './known-fields.js';
import { assertSameDrawing } from './same-drawing.js';
import { storedFont } from './stored-fonts.js';

/** The media type of a pinned copy among a page's embedded assets. */
export const SNAPSHOT_TYPE = 'application/vnd.akdesign+json';

/**
 * Largest pinned copy, in bytes of its text. A page holds it as base64, and
 * `ak-render patch` must still be able to rewrite that page.
 */
export const SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;

export { BridgeError };

const isFrame = (node: DesignNode | undefined): boolean =>
  node?.type === 'artboard' || node?.type === 'frame';

/** The frames a design has to offer, for a refusal to name. */
function frameList(doc: DesignDocument): string {
  const ids = Object.values(doc.nodes)
    .filter((node) => isFrame(node) && node.hidden !== true)
    .map((node) => node.id)
    .sort();
  const more = ids.length > 20 ? ` and ${ids.length - 20} more` : '';
  return ids.length ? `; its frames are ${ids.slice(0, 20).join(', ')}${more}` : '; it has none';
}

/** The frame's layers and the definitions they draw, with the roots they hang from. */
function closure(doc: DesignDocument, frameId: string): { ids: Set<string>; roots: string[] } {
  const ids = new Set(subtreeIds(doc, frameId));
  const extra = new Set<string>();
  const queue = [...ids];
  while (queue.length > 0) {
    const node = nodeOf(doc, queue.pop() as string);
    if (node?.type !== 'instance') continue;
    const definition = node.component as string;
    if (ids.has(definition) || !nodeOf(doc, definition)) continue;
    extra.add(definition);
    for (const id of subtreeIds(doc, definition)) {
      if (ids.has(id)) continue;
      ids.add(id);
      queue.push(id);
    }
  }
  // A definition inside another one that came along is listed by that one.
  for (const root of [...extra])
    for (const id of subtreeIds(doc, root)) if (id !== root) extra.delete(id);
  return { ids, roots: [frameId, ...[...extra].sort()] };
}

/** The assets as a page carries them: no file names, and no compressed fonts. */
function carried(assets: NonNullable<DesignDocument['assets']>, decompress: FontDecompressors) {
  return Object.fromEntries(
    Object.entries(assets).map(([id, asset]) => {
      if (asset.data === undefined)
        throw new BridgeError(
          'SNAPSHOT_ASSET_MISSING',
          `asset "${id}" has no bytes in the design file, so a page could not carry it`,
        );
      const kept = knownAsset(asset);
      if (!asset.mime.startsWith('font/')) return [id, kept];
      let bytes: Uint8Array;
      try {
        bytes = storedFont(decodeBase64(asset.data), decompress);
      } catch (error) {
        throw new BridgeError(
          'SNAPSHOT_FONT',
          `font asset "${id}" cannot be read (${(error as Error).message}); replace or remove that font in the design`,
        );
      }
      return [
        id,
        { ...kept, data: encodeBase64(bytes), size: bytes.length, sha256: sha256Bytes(bytes) },
      ];
    }),
  );
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 32_768)
    binary += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return btoa(binary);
}

export interface Snapshot {
  document: DesignDocument;
  /** Canonical text; its hash identifies the pinned content. */
  text: string;
}

/** The assets the carried layers name, with the fonts that stand in for the default one. */
function used(source: DesignDocument, nodes: DesignDocument['nodes']) {
  const named = referencedAssets(Object.values(nodes), [], source);
  return Object.fromEntries(
    Object.entries(source.assets ?? {}).filter(
      ([id, asset]) => named.has(id) || asset.family === DEFAULT_FONT_FAMILY,
    ),
  );
}

/**
 * A layer outside a flow is placed against the size its parent was authored at.
 * Where the copy stores another size for a parent, its layers there store the
 * place they have, and so on down.
 */
function keepPlaces(
  nodes: DesignDocument['nodes'],
  items: ReturnType<typeof resolveScene>['items'],
  key: string,
) {
  for (const childKey of items.get(key)?.shown.children ?? []) {
    const shown = items.get(childKey)?.shown;
    const node = nodes[childKey.split('/').at(-1) as string];
    if (!shown || !node || shown.inFlow) continue;
    const resized = node.width !== shown.width || node.height !== shown.height;
    Object.assign(node, { x: shown.x, y: shown.y, width: shown.width, height: shown.height });
    if (resized && node.type !== 'instance') keepPlaces(nodes, items, childKey);
  }
}

/**
 * A root that hugs is stored at a fixed size, against which a layer that fills
 * it would grow. Such a layer keeps the size it is drawn at.
 */
function keepFills(
  nodes: DesignDocument['nodes'],
  items: ReturnType<typeof resolveScene>['items'],
  frameId: string,
  hugs: LayoutItem,
) {
  const axes = (['width', 'height'] as const).filter((axis) => hugs[axis] === 'hug');
  if (axes.length === 0) return;
  for (const childKey of items.get(frameId)?.shown.children ?? []) {
    const shown = items.get(childKey)?.shown;
    const node = nodes[childKey.split('/').at(-1) as string];
    if (!shown?.inFlow || !node) continue;
    const definition =
      node.type === 'instance' ? nodes[(node as InstanceNode).component] : undefined;
    const fills = axes.filter(
      (axis) => (node.layoutItem?.[axis] ?? definition?.layoutItem?.[axis]) === 'fill',
    );
    if (fills.length === 0) continue;
    for (const axis of fills) node.layoutItem = { ...node.layoutItem, [axis]: 'fixed' };
    Object.assign(node, { width: shown.width, height: shown.height });
    if (node.type !== 'instance') keepPlaces(nodes, items, childKey);
  }
}

/** The frame cut out of `source`, with only what it draws. */
function cutOut(source: DesignDocument, frameId: string, decompress: FontDecompressors): Snapshot {
  const scene = resolveScene(source, createFontRegistry(documentFonts(source, decompress).faces));
  const shown = scene.items.get(frameId)?.shown;
  if (!shown) throw new BridgeError('FRAME_GONE', 'the layout did not place that frame');
  const drawn = drawnNodes(
    source,
    frameId,
    closure(source, frameId).ids,
    (key) => scene.items.get(key)?.shown,
  );
  if (!drawn) throw new BridgeError('SNAPSHOT_INVALID', 'the frame holds too many layers to pin');
  // What is left may use fewer definitions than the frame in the design did.
  const { ids, roots } = closure({ ...source, nodes: drawn }, frameId);
  const nodes: DesignDocument['nodes'] = {};
  const hugs = drawn[frameId]?.layoutItem ?? {};
  for (const id of [...ids].sort()) {
    const node = drawn[id];
    if (!node) continue;
    if (roots.includes(id)) {
      node.x = 0;
      node.y = 0;
    }
    // A definition keeps how it sizes itself, which its instances take after.
    if (id === frameId) {
      delete node.layoutItem;
      delete node.constraints;
    }
    nodes[id] = node;
  }
  const root = nodes[frameId] as DesignNode;
  if (root.width !== shown.width || root.height !== shown.height) {
    root.width = shown.width;
    root.height = shown.height;
    keepPlaces(nodes, scene.items, frameId);
  }
  keepFills(nodes, scene.items, frameId, hugs);
  const assets = used(source, nodes);
  const document: DesignDocument = {
    format: source.format,
    version: source.version,
    id: source.id,
    children: roots,
    nodes,
    ...(Object.keys(assets).length ? { assets: carried(assets, decompress) } : {}),
  };
  const text = serializeDesign(document);
  return { document: parseSnapshot(text).document, text };
}

/**
 * The frame as a design of its own. Where it sits on the canvas, and how it
 * stretches in a parent, are not part of it: its size is the size it has there.
 * A copy that would not draw like the design is refused.
 */
export function extractSnapshot(
  source: DesignDocument,
  frameId: string,
  decompress: FontDecompressors,
): Snapshot {
  const frame = nodeOf(source, frameId);
  if (!isFrame(frame))
    throw new BridgeError(
      'FRAME_GONE',
      `the design has no artboard or frame "${frameId}"${frameList(source)}`,
    );
  if (frame?.hidden === true || frame?.opacity === 0)
    throw new BridgeError('FRAME_HIDDEN', `frame "${frameId}" is hidden, so it draws nothing`);
  const whole = cutOut(source, frameId, decompress);
  try {
    assertSameDrawing(source, frameId, whole.document, decompress);
    return whole;
  } catch (error) {
    if (!(error instanceof BridgeError) || error.code !== 'SNAPSHOT_DIFFERS') throw error;
    const scene = resolveScene(source, createFontRegistry(documentFonts(source, decompress).faces));
    const apart = detached(source, frameId, scene);
    if (!apart) throw error;
    const copy = cutOut(apart, frameId, decompress);
    assertSameDrawing(source, frameId, copy.document, decompress);
    return copy;
  }
}

/** Read a pinned copy. It is checked like any design, and holds its frame first. */
export function parseSnapshot(text: string): { document: DesignDocument; frameId: string } {
  if (new TextEncoder().encode(text).byteLength > SNAPSHOT_MAX_BYTES)
    throw new BridgeError(
      'SNAPSHOT_TOO_LARGE',
      `a pinned frame holds at most ${SNAPSHOT_MAX_BYTES} bytes; use smaller pictures or fonts in that frame`,
    );
  const parsed = parseDesign(text);
  if (!parsed.ok) {
    const first = parsed.diagnostics.find((d) => d.severity === 'error');
    throw new BridgeError(
      'SNAPSHOT_INVALID',
      `the pinned copy is not a valid design: ${first?.path} ${first?.message}`,
    );
  }
  const frameId = parsed.document.children[0];
  if (frameId === undefined || !isFrame(nodeOf(parsed.document, frameId)))
    throw new BridgeError('SNAPSHOT_INVALID', 'the pinned copy must start with a frame');
  // Anything the frame does not draw would travel unseen with the page.
  const { ids } = closure(parsed.document, frameId);
  const stray = Object.keys(parsed.document.nodes).find((id) => !ids.has(id));
  if (stray !== undefined)
    throw new BridgeError(
      'SNAPSHOT_INVALID',
      `the pinned copy holds layer "${stray}", which its frame does not draw`,
    );
  return { document: parsed.document, frameId };
}
