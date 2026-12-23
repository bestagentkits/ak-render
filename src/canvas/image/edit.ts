/**
 * Image edits as design commands. Bytes are only ever added, never rewritten:
 * a crop is four numbers on the layer.
 */
import { effectiveLocks } from '../../design/commands/locks.js';
import type { Command } from '../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { nodeOf } from '../../design/tree.js';
import type { Asset, DesignDocument, ImageNode } from '../../design/types.js';
import { assetDigest, base64Bytes } from '../../spec/embedded-assets.js';
import { type Placement, unusedId } from '../vector/edit.js';
import type { Size, VectorEditResult, VectorProblem } from '../vector/types.js';
import { resolveImage } from './asset.js';
import { usedAssets } from './asset-use.js';
import { type Crop, type Fit, normalizeCrop } from './crop.js';
import { type ProbeCode, probeImage } from './probe.js';
import { cleanName } from './svg-values.js';

export type ImageEditResult =
  | VectorEditResult
  | { ok: false; code: ProbeCode; nodeId: string; message: string };

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

const refuse = (
  code: VectorProblem['code'],
  nodeId: string,
  message: string,
): VectorEditResult => ({ ok: false, code, nodeId, message });

export interface ImageAsset {
  id: string;
  /** `undefined` when the design already holds these bytes. */
  command?: Command;
  natural: Size;
}

/**
 * The asset for some picture bytes: probed, named by its hash, and added only
 * if the design does not hold it. `reserved` are bytes other new assets of the
 * same batch will add.
 */
export function imageAsset(
  doc: DesignDocument,
  bytes: Uint8Array,
  reserved = 0,
  name?: string,
): AssetResult {
  return shelve(shelfOf(doc), bytes, reserved, name);
}

type AssetResult = ({ ok: true } & ImageAsset) | { ok: false; code: ProbeCode; message: string };

/** The pictures and fonts a design holds, indexed once for many additions. */
export interface AssetShelf {
  bySha: Map<string, string>;
  ids: Record<string, Asset>;
  count: number;
  total: number;
}

/** A picture nothing uses is held for reuse, but takes no room: see `makeRoom`. */
export function shelfOf(doc: DesignDocument | undefined): AssetShelf {
  const shelf: AssetShelf = { bySha: new Map(), ids: {}, count: 0, total: 0 };
  const used = doc && usedAssets(doc);
  for (const [id, asset] of Object.entries(doc?.assets ?? {}))
    keep(shelf, id, asset, !asset.mime.startsWith('image/') || (used?.has(id) ?? true));
  return shelf;
}

function keep(shelf: AssetShelf, id: string, asset: Asset, counted = true): void {
  shelf.ids[id] = asset;
  if (!counted) {
    if (asset.data !== undefined && !shelf.bySha.has(asset.sha256))
      shelf.bySha.set(asset.sha256, id);
    return;
  }
  shelf.count += 1;
  if (asset.data === undefined) return;
  shelf.total += base64Bytes(asset.data);
  if (!shelf.bySha.has(asset.sha256)) shelf.bySha.set(asset.sha256, id);
}

/** `imageAsset` against an index, which takes in what it adds. */
export function shelve(
  shelf: AssetShelf,
  bytes: Uint8Array,
  reserved = 0,
  name?: string,
): AssetResult {
  const probed = probeImage(bytes);
  if (!probed.ok) return probed;
  const sha256 = assetDigest(bytes);
  const natural = { width: probed.width, height: probed.height };
  const held = shelf.bySha.get(sha256);
  if (held !== undefined) return { ok: true, id: held, natural };
  const refuse = (message: string) => ({ ok: false, code: 'IMAGE_TOO_LARGE', message }) as const;
  if (shelf.total + bytes.length + reserved > DESIGN_LIMITS.totalAssetBytes)
    return refuse('the pictures and fonts of this design would pass 32 MB');
  if (shelf.count >= DESIGN_LIMITS.assets)
    return refuse(`a design holds at most ${DESIGN_LIMITS.assets} pictures and fonts`);
  const id = unusedId(shelf.ids, `image-${sha256.slice(0, 16)}`);
  const asset: Asset = {
    mime: probed.mime,
    sha256,
    size: bytes.length,
    data: toBase64(bytes),
    ...(name ? { name: cleanName(name, DESIGN_LIMITS.nameLength) } : {}),
  };
  keep(shelf, id, asset);
  return { ok: true, id, natural, command: { type: 'setAsset', id, asset } };
}

/**
 * `commands`, also removing the pictures nothing will use when the design would
 * otherwise hold more than it may. One batch, so one undo brings them back.
 */
export function makeRoom(doc: DesignDocument, commands: readonly Command[]): Command[] {
  const held = doc.assets ?? {};
  let count = Object.keys(held).length;
  let total = 0;
  for (const asset of Object.values(held))
    if (asset.data !== undefined) total += base64Bytes(asset.data);
  const nodes = { ...doc.nodes };
  const taken = new Set<string>();
  for (const command of commands)
    if (command.type === 'setAsset' && command.asset?.data !== undefined) {
      count += 1;
      total += base64Bytes(command.asset.data);
    } else if (command.type === 'set') {
      const node = nodes[command.id];
      if (node) nodes[command.id] = { ...node, ...command.props } as typeof node;
    } else if (command.type === 'insert')
      for (const node of command.nodes) if (node.type === 'image') taken.add(String(node.asset));
  if (total <= DESIGN_LIMITS.totalAssetBytes && count <= DESIGN_LIMITS.assets) return [...commands];
  const used = usedAssets({ ...doc, nodes });
  const unused = Object.entries(held).filter(
    ([id, asset]) => asset.mime.startsWith('image/') && !used.has(id) && !taken.has(id),
  );
  return [...commands, ...unused.map(([id]) => ({ type: 'setAsset' as const, id, asset: null }))];
}

export type ImageSpec = Placement & {
  x: number;
  y: number;
  /** Omitted sides keep the picture's proportions; both omitted, its own size. */
  width?: number;
  height?: number;
  alt?: string;
  fit?: Fit;
};

export function insertImageCommands(
  doc: DesignDocument,
  bytes: Uint8Array,
  spec: ImageSpec,
): ImageEditResult {
  const id = spec.id ?? unusedId(doc.nodes, 'image');
  if (Object.hasOwn(doc.nodes, id)) return refuse('VECTOR_INPUT', id, 'the id is taken');
  const asset = imageAsset(doc, bytes, 0, spec.name);
  if (!asset.ok) return { ...asset, nodeId: id };
  const { width: w, height: h } = asset.natural;
  const width = spec.width ?? (spec.height === undefined ? w : (spec.height * w) / h);
  const height = spec.height ?? (width * h) / w;
  const node: ImageNode = {
    id,
    type: 'image',
    x: spec.x,
    y: spec.y,
    width,
    height,
    asset: asset.id,
    ...(spec.name ? { name: spec.name } : {}),
    ...(spec.alt ? { alt: spec.alt } : {}),
    ...(spec.fit ? { fit: spec.fit } : {}),
  };
  const insert: Command = {
    type: 'insert',
    parent: spec.parent ?? null,
    ...(spec.index === undefined ? {} : { index: spec.index }),
    nodes: [node],
  };
  return {
    ok: true,
    commands: makeRoom(doc, asset.command ? [asset.command, insert] : [insert]),
    notes: [],
    id,
  };
}

/** Choose the shown part of the picture, or `null` for all of it, and how it fits. */
export function cropImageCommands(
  doc: DesignDocument,
  id: string,
  change: { crop?: Crop | null; fit?: Fit },
): VectorEditResult {
  const node = nodeOf(doc, id);
  if (node?.type !== 'image')
    return refuse('VECTOR_TARGET', id, 'only an image layer of this design can be cropped');
  if (effectiveLocks(doc, id).includes('style'))
    return refuse('VECTOR_LOCKED', id, 'the style of this layer is locked');
  const props: Record<string, unknown> = {};
  if (change.fit) props.fit = change.fit;
  if (change.crop !== undefined) {
    const found = change.crop === null ? undefined : resolveImage(doc, node);
    const crop =
      change.crop === null ? null : normalizeCrop(change.crop, found?.ok ? found : undefined);
    const whole = crop && crop.x === 0 && crop.y === 0 && crop.width === 1 && crop.height === 1;
    props.crop = whole ? null : crop;
  }
  return {
    ok: true,
    commands: Object.keys(props).length ? [{ type: 'set', id, props }] : [],
    notes: [],
    id,
  };
}
