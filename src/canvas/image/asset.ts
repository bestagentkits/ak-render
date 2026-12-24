/** The picture behind an image layer, and whether it can be drawn. */
import type { Asset, DesignDocument, DesignNode } from '../../design/types.js';
import { assetDigest, base64Bytes, decodeBase64 } from '../../spec/embedded-assets.js';
import { IMAGE_LIMITS, type ProbeCode, type ProbedImage, probeImage } from './probe.js';

export type ImageProblemCode = ProbeCode | 'IMAGE_MISSING' | 'IMAGE_MISMATCH';

export type ResolvedImage =
  | ({ ok: true; href: string; assetId: string } & ProbedImage)
  | { ok: false; code: ImageProblemCode; message: string };

// Assets are immutable, so each is decoded once.
const seen = new WeakMap<Asset, ResolvedImage>();

export function imageHref(mime: string, base64: string): string {
  return `data:${mime};base64,${base64}`;
}

function read(assetId: string, asset: Asset): ResolvedImage {
  const fail = (code: ImageProblemCode, message: string): ResolvedImage => ({
    ok: false,
    code,
    message,
  });
  if (asset.data === undefined)
    return fail('IMAGE_MISSING', 'the picture bytes are not in this file');
  // Judged on the text, before it is expanded to bytes.
  if (base64Bytes(asset.data) > IMAGE_LIMITS.bytes)
    return fail('IMAGE_TOO_LARGE', 'the picture is larger than 16 MB');
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(asset.data);
  } catch {
    return fail('IMAGE_CORRUPT', 'the picture data is not base64');
  }
  if (assetDigest(bytes) !== asset.sha256)
    return fail('IMAGE_MISMATCH', 'the picture bytes do not match their hash');
  const probed = probeImage(bytes);
  if (!probed.ok) return probed;
  return { ...probed, href: imageHref(probed.mime, asset.data), assetId };
}

export function resolveImage(doc: DesignDocument, node: DesignNode): ResolvedImage {
  const id = (node as { asset?: unknown }).asset;
  const asset =
    typeof id === 'string' && doc.assets && Object.hasOwn(doc.assets, id)
      ? doc.assets[id]
      : undefined;
  if (!asset)
    return { ok: false, code: 'IMAGE_MISSING', message: 'the picture is not in this design' };
  let found = seen.get(asset);
  if (!found) {
    found = read(id as string, asset);
    seen.set(asset, found);
  }
  return found;
}
