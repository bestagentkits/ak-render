/**
 * A pinned copy of one frame, as a small `.akdesign` of its own: the frame, the
 * definitions its instances use, and only the tokens and assets those name.
 * Layer ids are the source's, so a copy reopens in the Studio as the same
 * layers. Its canonical text is what a page carries and what "has the source
 * changed" compares. Browser-safe.
 */

import { parseDesign } from '../../design/parse.js';
import { serializeDesign } from '../../design/serialize.js';
import { nodeOf, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { withoutUnusedAssets } from '../io/unused-assets.js';
import { resolveScene } from '../render/resolved.js';
import type { FontDecompressors } from '../text/font-container.js';
import { createFontRegistry, documentFonts } from '../text/fonts.js';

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

function tokenNames(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) for (const item of value) tokenNames(item, into);
  else if (value !== null && typeof value === 'object') {
    const { token } = value as { token?: unknown };
    if (typeof token === 'string') into.add(token);
    for (const item of Object.values(value)) tokenNames(item, into);
  }
}

function usedTokens(doc: DesignDocument, nodes: DesignDocument['nodes']) {
  const names = new Set<string>();
  tokenNames(nodes, names);
  // A set visits what is added while it is walked, which follows token chains.
  for (const name of names) tokenNames(doc.tokens?.[name], names);
  return Object.fromEntries(
    Object.entries(doc.tokens ?? {}).filter(([name]) => names.has(name)),
  ) as NonNullable<DesignDocument['tokens']>;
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
  if (!isFrame(nodeOf(source, frameId)))
    throw new BridgeError('FRAME_GONE', `the design has no artboard or frame "${frameId}"`);
  const scene = resolveScene(source, createFontRegistry(documentFonts(source, decompress).faces));
  const shown = scene.items.get(frameId)?.shown;
  if (!shown) throw new BridgeError('FRAME_GONE', 'the layout did not place that frame');
  const { ids, roots } = closure(source, frameId);
  const nodes: DesignDocument['nodes'] = {};
  for (const id of [...ids].sort()) {
    const node = structuredClone(nodeOf(source, id) as DesignNode);
    const links = node.links?.filter((link) => ids.has(link.to));
    if (links?.length) node.links = links;
    else delete node.links;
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
  const tokens = usedTokens(source, nodes);
  const cut: DesignDocument = {
    format: source.format,
    version: source.version,
    id: source.id,
    children: roots,
    nodes,
    ...(Object.keys(tokens).length ? { tokens } : {}),
    ...(source.assets ? { assets: source.assets } : {}),
    ...(source.mode === undefined ? {} : { mode: source.mode }),
  };
  const { document } = withoutUnusedAssets(cut);
  for (const [id, asset] of Object.entries(document.assets ?? {}))
    if (asset.data === undefined)
      throw new BridgeError(
        'SNAPSHOT_ASSET_MISSING',
        `asset "${id}" has no bytes in the design file, so a page could not carry it`,
      );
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
