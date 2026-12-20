/**
 * Local files embedded in the spec. A file a person picks is read in the
 * page, checked against the same allowlist, signatures and size limits as
 * `validate` (`src/spec/embedded-assets.ts`), and kept as base64 under the
 * spec's root `assets` map. Nothing is uploaded: the file never leaves the
 * page except in the copy the person downloads.
 */

import {
  canonicalAssetType,
  checkEmbeddable,
  EMBEDDED_ASSET_EXTENSIONS,
  EMBEDDED_ASSET_TYPES,
  embeddedDataUri,
  SNIFF_BYTES,
  safeAssetName,
} from '../../spec/embedded-assets.ts';

function extension(name) {
  const match = /\.([a-z0-9]{1,8})$/iu.exec(name ?? '');
  return match === null ? '' : match[1].toLowerCase();
}

/** The type to embed a file as: its declared type, else its extension. */
export function typeOfFile(file) {
  return (
    canonicalAssetType(file.type ?? '') ??
    EMBEDDED_ASSET_EXTENSIONS[extension(file.name)] ??
    (file.type || extension(file.name) || 'unknown')
  );
}

function base64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/** A short content hash, so the same file embedded twice is stored once. */
function contentHash(bytes) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(7, '0');
}

/** Decoded size of the spec's current assets. */
export function assetTotals(assets) {
  let bytes = 0;
  let count = 0;
  for (const entry of Object.values(assets ?? {})) {
    count += 1;
    const data = String(entry?.data ?? '');
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    bytes += (data.length / 4) * 3 - padding;
  }
  return { bytes, count };
}

/**
 * Read and check a picked file for a block that takes `kinds`. Resolves to
 * `{ asset }` (id, type, kind, data, name) or `{ problem }`, never throws.
 */
export async function readAsset(file, kinds, existing) {
  const type = typeOfFile(file);
  const kind = EMBEDDED_ASSET_TYPES[type];
  if (kind !== undefined && !kinds.includes(kind)) {
    return { problem: { code: 'wrong-kind', type, kinds } };
  }
  if (file.size > 0 && file.size > 64 * 1024 * 1024) {
    // Refuse before reading a huge file into memory.
    return { problem: { code: 'too-large', bytes: file.size, limit: 8 * 1024 * 1024 } };
  }
  const prefix = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
  const problem = checkEmbeddable(type, prefix, file.size, existing);
  if (problem !== undefined) return { problem };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = contentHash(bytes);
  const asset = {
    id: `${kind}-${hash}`,
    type,
    kind,
    data: base64(bytes),
    bytes: bytes.length,
  };
  const name = safeAssetName(file.name);
  if (name !== undefined) asset.name = name;
  return { asset };
}

/** The spec entry for an asset. */
export function assetEntry(asset) {
  const entry = { type: asset.type, data: asset.data };
  if (asset.name !== undefined) entry.name = asset.name;
  return entry;
}

/** The `data:` URI of an `asset:<id>` reference, a relative path as is, else ''. */
export function previewSource(reference, assets) {
  const value = String(reference ?? '');
  if (value.startsWith('asset:')) {
    const entry = assets?.[value.slice('asset:'.length)];
    return entry === undefined ? '' : embeddedDataUri(entry);
  }
  return /^[a-z][a-z0-9+.-]*:/iu.test(value) ? '' : value;
}

/** Ask the person for one file; resolves to the File or null when they cancel. */
export function pickFile(accept, signal) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.className = 'ak-ed-file';
    input.hidden = true;
    if (accept !== '') input.accept = accept;
    let settled = false;
    const done = (file) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => done(input.files?.[0] ?? null), { signal });
    input.addEventListener('cancel', () => done(null), { signal });
    document.body.append(input);
    input.click();
  });
}
