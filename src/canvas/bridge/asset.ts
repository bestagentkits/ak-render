/** The pinned copy as an embedded asset of a page. Browser-safe. */

import { assetReferenceId, decodeBase64, type EmbeddedAsset } from '../../spec/embedded-assets.js';
import { sha256Bytes } from '../../spec/sha256.js';
import { BridgeError, parseSnapshot, SNAPSHOT_TYPE } from './snapshot.js';

export function readSnapshotAsset(
  reference: string,
  assets: ReadonlyMap<string, EmbeddedAsset> | undefined,
): EmbeddedAsset {
  const id = assetReferenceId(reference);
  const asset = id === undefined ? undefined : assets?.get(id);
  if (!asset)
    throw new BridgeError('SNAPSHOT_MISSING', `the spec holds no pinned copy "${reference}"`);
  if (typeof asset.type !== 'string' || typeof asset.data !== 'string')
    throw new BridgeError(
      'SNAPSHOT_INVALID',
      `asset "${asset.id}" needs a type and base64 data, both text`,
    );
  if (asset.type !== SNAPSHOT_TYPE)
    throw new BridgeError(
      'SNAPSHOT_INVALID',
      `asset "${asset.id}" is ${asset.type}, not a pinned design (${SNAPSHOT_TYPE})`,
    );
  return asset;
}

export function loadSnapshot(asset: EmbeddedAsset): ReturnType<typeof parseSnapshot> & {
  text: string;
} {
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64(asset.data);
  } catch {
    throw new BridgeError('SNAPSHOT_INVALID', `asset "${asset.id}" does not hold base64 data`);
  }
  if (asset.sha256 !== undefined && sha256Bytes(bytes) !== asset.sha256)
    throw new BridgeError(
      'SNAPSHOT_INVALID',
      `asset "${asset.id}" does not match its sha256, so it was changed by hand`,
    );
  const text = new TextDecoder().decode(bytes);
  return { ...parseSnapshot(text), text };
}
