/**
 * Image edits as design commands. Bytes are only ever added, never rewritten:
 * a crop is four numbers on the layer.
 */
import { freshId } from '../../design/clone.js';
import { effectiveLocks } from '../../design/commands/locks.js';
import type { Command } from '../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { nodeOf } from '../../design/tree.js';
import type { Asset, DesignDocument, ImageNode } from '../../design/types.js';
import { assetDigest, base64Bytes } from '../../spec/embedded-assets.js';
import type { Placement } from '../vector/edit.js';
import type { Size, VectorEditResult, VectorProblem } from '../vector/types.js';
import { resolveImage } from './asset.js';
import { type Crop, type Fit, normalizeCrop } from './crop.js';
import { type ProbeCode, probeImage } from './probe.js';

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
): ({ ok: true } & ImageAsset) | { ok: false; code: ProbeCode; message: string } {
  const probed = probeImage(bytes);
  if (!probed.ok) return probed;
  const sha256 = assetDigest(bytes);
  const natural = { width: probed.width, height: probed.height };
  const assets = Object.entries(doc.assets ?? {});
  const held = assets.find(([, a]) => a.sha256 === sha256 && a.data !== undefined);
  if (held) return { ok: true, id: held[0], natural };
  const total = assets.reduce(
    (sum, [, a]) => sum + (a.data === undefined ? 0 : base64Bytes(a.data)),
    bytes.length + reserved,
  );
  if (total > DESIGN_LIMITS.totalAssetBytes)
    return {
      ok: false,
      code: 'IMAGE_TOO_LARGE',
      message: 'the pictures and fonts of this design would pass 32 MB',
    };
  const id = freshId(`image-${sha256.slice(0, 16)}`, (c) => Object.hasOwn(doc.assets ?? {}, c));
  const asset: Asset = {
    mime: probed.mime,
    sha256,
    size: bytes.length,
    data: toBase64(bytes),
    ...(name ? { name: name.slice(0, 200) } : {}),
  };
  return { ok: true, id, natural, command: { type: 'setAsset', id, asset } };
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
  const id = spec.id ?? freshId('image', (c) => Object.hasOwn(doc.nodes, c));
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
    commands: asset.command ? [asset.command, insert] : [insert],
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
