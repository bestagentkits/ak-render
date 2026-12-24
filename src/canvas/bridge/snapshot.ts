/**
 * A pinned copy of one frame, as a small `.akdesign` of its own: what the frame
 * draws, the definitions its drawn instances use and the assets those name.
 * Layer ids are the source's, so a copy reopens in the Studio as the same
 * layers. Its canonical text is what a page carries and what "has the source
 * changed" compares. Browser-safe.
 */

import { parseDesign } from '../../design/parse.js';
import { serializeDesign } from '../../design/serialize.js';
import { nodeOf, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { decodeBase64 } from '../../spec/embedded-assets.js';
import { sha256Bytes } from '../../spec/sha256.js';
import { withoutUnusedAssets } from '../io/unused-assets.js';
import { resolveScene } from '../render/resolved.js';
import type { FontDecompressors } from '../text/font-container.js';
import { createFontRegistry, documentFonts } from '../text/fonts.js';
import { drawnNodes } from './drawn-only.js';
import { storedFont } from './stored-fonts.js';

/** The media type of a pinned copy among a page's embedded assets. */
export const SNAPSHOT_TYPE = 'application/vnd.akdesign+json';

/**
 * Largest pinned copy, in bytes of its text. A page holds it as base64, and
 * `ak-render patch` must still be able to rewrite that page.
 */
export const SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;

export class BridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'BridgeError';
  }
}

const isFrame = (node: DesignNode | undefined): boolean =>
  node?.type === 'artboard' || node?.type === 'frame';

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
      const { name: _name, ...kept } = asset;
      if (!asset.mime.startsWith('font/')) return [id, kept];
      const bytes = storedFont(decodeBase64(asset.data), decompress);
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

/**
 * The frame as a design of its own. Where it sits on the canvas, and how it
 * stretches in a parent, are not part of it: its size is the size it has there.
 */
export function extractSnapshot(
  source: DesignDocument,
  frameId: string,
  decompress: FontDecompressors,
): Snapshot {
  const frame = nodeOf(source, frameId);
  if (!isFrame(frame))
    throw new BridgeError('FRAME_GONE', `the design has no artboard or frame "${frameId}"`);
  if (frame?.hidden === true || frame?.opacity === 0)
    throw new BridgeError('FRAME_HIDDEN', `frame "${frameId}" is hidden, so it draws nothing`);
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
  for (const id of [...ids].sort()) {
    const node = drawn[id];
    if (!node) continue;
    if (roots.includes(id)) {
      node.x = 0;
      node.y = 0;
      delete node.layoutItem;
      delete node.constraints;
    }
    nodes[id] = node;
  }
  const root = nodes[frameId] as DesignNode;
  root.width = shown.width;
  root.height = shown.height;
  const cut: DesignDocument = {
    format: source.format,
    version: source.version,
    id: source.id,
    children: roots,
    nodes,
    ...(source.assets ? { assets: source.assets } : {}),
  };
  const { document } = withoutUnusedAssets(cut);
  if (document.assets) document.assets = carried(document.assets, decompress);
  const text = serializeDesign(document);
  return { document: parseSnapshot(text).document, text };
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
