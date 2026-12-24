/**
 * Embedded assets: files a spec carries inside itself, so a page and its
 * source travel as one portable file with no network and no sidecar files.
 *
 * A spec lists them once under the root `assets` map, by id, as base64 data
 * with a MIME type and an optional file name. A block refers to one with an
 * `asset:<id>` reference wherever it takes an image or media source (and the
 * `attachment` block for any file). The compiler resolves each reference to a
 * `data:` URI in the emitted page, so a block never repeats the bytes and an
 * agent editing the spec reads `asset:photo-1`, not megabytes of base64.
 *
 * Only an allowlisted MIME type is accepted, and the bytes must match it by
 * their signature, so a renamed executable or an HTML file cannot pass as an
 * image or a PDF. Size limits are explicit and the same in the compiler and
 * the in-page editor: this module is pure (no Node built-ins, no registry),
 * so the editor bundles it as is.
 */

import type { Diagnostic } from '../diagnostics.js';
import { sha256Bytes } from './sha256.js';

/** What a file is used as: shown inline as an image, played, or attached for download. */
export type EmbeddedAssetKind = 'image' | 'audio' | 'video' | 'file';

const MIB = 1024 * 1024;

/** Explicit bounds for embedded assets; decoded bytes, not base64 characters. */
export const EMBEDDED_ASSET_LIMITS = {
  /** Largest single embedded file. */
  perAssetBytes: 8 * MIB,
  /** Largest total of embedded files in one spec. */
  perSpecBytes: 24 * MIB,
  /** Most embedded files in one spec. */
  maxAssets: 32,
  /** Longest file name. */
  maxNameLength: 200,
} as const;

/** Allowlisted MIME types, by the kind of use each may serve. */
export const EMBEDDED_ASSET_TYPES: Readonly<Record<string, EmbeddedAssetKind>> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'image/gif': 'image',
  'image/avif': 'image',
  'audio/mpeg': 'audio',
  'audio/ogg': 'audio',
  'audio/wav': 'audio',
  'audio/webm': 'audio',
  'audio/mp4': 'audio',
  'audio/aac': 'audio',
  'audio/flac': 'audio',
  'video/mp4': 'video',
  'video/webm': 'video',
  'video/ogg': 'video',
  'application/pdf': 'file',
  'text/plain': 'file',
  'text/csv': 'file',
  'text/markdown': 'file',
  'application/json': 'file',
  // A pinned design frame, which the canvas-frame block draws.
  'application/vnd.akdesign+json': 'file',
  'application/rtf': 'file',
  'application/zip': 'file',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'file',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'file',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'file',
  'application/vnd.oasis.opendocument.text': 'file',
  'application/vnd.oasis.opendocument.spreadsheet': 'file',
  'application/vnd.oasis.opendocument.presentation': 'file',
};

/** File name extensions the editor maps to a type when the browser reports none. */
export const EMBEDDED_ASSET_EXTENSIONS: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  mp3: 'audio/mpeg',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  weba: 'audio/webm',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  md: 'text/markdown',
  json: 'application/json',
  akdesign: 'application/vnd.akdesign+json',
  rtf: 'application/rtf',
  zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
};

/** Browser aliases for an allowlisted type. */
const TYPE_ALIASES: Readonly<Record<string, string>> = {
  'image/jpg': 'image/jpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/x-m4a': 'audio/mp4',
  'audio/x-flac': 'audio/flac',
  'application/x-zip-compressed': 'application/zip',
  'text/x-markdown': 'text/markdown',
};

/** The same pattern as a block id. */
export const ASSET_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const ASSET_SCHEME = 'asset:';
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;
const ENTRY_FIELDS = ['type', 'data', 'name', 'sha256'];
/** A SHA-256 digest as lowercase hex. */
export const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point.
const UNSAFE_NAME = /[\u0000-\u001f\u007f-\u009f/\\<>:"|?*]/u;

export interface EmbeddedAsset {
  id: string;
  type: string;
  kind: EmbeddedAssetKind;
  /** Base64, without a `data:` prefix. */
  data: string;
  name?: string;
  /**
   * SHA-256 of the decoded bytes, lowercase hex. Optional in a spec; when it
   * is there `validate` checks it, so a store may key the file by it.
   */
  sha256?: string;
  /** Decoded size. */
  bytes: number;
}

/** The id an `asset:<id>` reference names, or undefined for any other value. */
export function assetReferenceId(reference: unknown): string | undefined {
  if (typeof reference !== 'string' || !reference.startsWith(ASSET_SCHEME)) return undefined;
  return reference.slice(ASSET_SCHEME.length);
}

export function isAssetReference(reference: unknown): reference is string {
  return assetReferenceId(reference) !== undefined;
}

export function assetReference(id: string): string {
  return `${ASSET_SCHEME}${id}`;
}

/** The allowlisted type for a declared MIME type, or undefined. */
export function canonicalAssetType(type: string): string | undefined {
  const lower = type.trim().toLowerCase().split(';')[0] ?? '';
  const canonical = TYPE_ALIASES[lower] ?? lower;
  return Object.hasOwn(EMBEDDED_ASSET_TYPES, canonical) ? canonical : undefined;
}

/** Decoded size of a well-formed base64 string. */
export function base64Bytes(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

/** The bytes of a well-formed base64 string. */
export function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

/**
 * The content hash of an embedded file: SHA-256 of its decoded bytes,
 * lowercase hex. The same bytes always give the same digest, whatever the
 * asset id, name or type, so drafts and history can store a file once.
 */
export function assetDigest(bytes: Uint8Array): string {
  return sha256Bytes(bytes);
}

/**
 * The id the editor gives a new file: its kind and the first 16 hex digits of
 * its digest, so the same file picked twice gets the same id.
 */
export function contentAssetId(kind: EmbeddedAssetKind, sha256: string): string {
  return `${kind}-${sha256.slice(0, 16)}`;
}

function decodePrefix(data: string, bytes: number): Uint8Array {
  const chars = Math.min(data.length, Math.ceil(bytes / 3) * 4);
  const binary = atob(data.slice(0, chars));
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

function ascii(bytes: Uint8Array, start: number, text: string): boolean {
  if (bytes.length < start + text.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[start + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

function looksLikeText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, trimUtf8(bytes)));
    return true;
  } catch {
    return false;
  }
}

/** Length of `bytes` without a multi-byte character cut off at its end. */
function trimUtf8(bytes: Uint8Array): number {
  let end = bytes.length;
  for (let back = 1; back <= 3 && end - back >= 0; back += 1) {
    const byte = bytes[end - back] ?? 0;
    if ((byte & 0xc0) === 0x80) continue;
    const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    if (need > back) end -= back;
    break;
  }
  return end;
}

/** Bytes to read before deciding a type: enough for every signature and a text check. */
export const SNIFF_BYTES = 4096;

/**
 * Whether the first bytes of a file match the declared type. Signatures are
 * the ones each format starts with; text types must be UTF-8 without NUL.
 */
export function signatureMatches(type: string, bytes: Uint8Array): boolean {
  const ftyp = ascii(bytes, 4, 'ftyp');
  switch (type) {
    case 'image/png':
      return bytes[0] === 0x89 && ascii(bytes, 1, 'PNG\r\n\u001a\n');
    case 'image/jpeg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/gif':
      return ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a');
    case 'image/webp':
      return ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP');
    case 'image/avif':
      return ftyp && (ascii(bytes, 8, 'avif') || ascii(bytes, 8, 'avis'));
    case 'audio/mpeg':
      return ascii(bytes, 0, 'ID3') || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0);
    case 'audio/aac':
      return bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xf6) === 0xf0;
    case 'audio/wav':
      return ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE');
    case 'audio/flac':
      return ascii(bytes, 0, 'fLaC');
    case 'audio/ogg':
    case 'video/ogg':
      return ascii(bytes, 0, 'OggS');
    case 'audio/webm':
    case 'video/webm':
      return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    case 'audio/mp4':
    case 'video/mp4':
      return ftyp;
    case 'application/pdf':
      return ascii(bytes, 0, '%PDF-');
    case 'application/rtf':
      return ascii(bytes, 0, '{\\rtf');
    case 'application/zip':
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
    case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
    case 'application/vnd.oasis.opendocument.text':
    case 'application/vnd.oasis.opendocument.spreadsheet':
    case 'application/vnd.oasis.opendocument.presentation':
      return ascii(bytes, 0, 'PK\u0003\u0004');
    case 'text/plain':
    case 'text/csv':
    case 'text/markdown':
    case 'application/json':
    case 'application/vnd.akdesign+json':
      return looksLikeText(bytes);
    default:
      return false;
  }
}

/** Human-readable size, e.g. `1.2 MB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MIB) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / MIB).toFixed(1)} MB`;
}

/** A clean file name, or undefined when it cannot be kept as is. */
export function safeAssetName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  const trimmed = name.trim();
  if (trimmed === '' || trimmed.length > EMBEDDED_ASSET_LIMITS.maxNameLength) return undefined;
  if (UNSAFE_NAME.test(trimmed) || trimmed.startsWith('.')) return undefined;
  return trimmed;
}

export type AssetProblem =
  | { code: 'unsupported-type'; type: string }
  | { code: 'signature-mismatch'; type: string }
  | { code: 'too-large'; bytes: number; limit: number }
  | { code: 'total-too-large'; bytes: number; limit: number }
  | { code: 'too-many'; limit: number };

/** One sentence per problem, with the remedy; shared by `validate` and the editor. */
export function assetProblemMessage(problem: AssetProblem): string {
  switch (problem.code) {
    case 'unsupported-type':
      return `"${problem.type}" files cannot be embedded; use PNG, JPEG, WebP, GIF or AVIF images, MP3, M4A, OGG, WAV, WebM or FLAC audio, MP4, WebM or OGG video, or a PDF, text, CSV, Markdown, JSON, RTF, ZIP or Office document`;
    case 'signature-mismatch':
      return `the file content is not ${problem.type}; export it again in that format`;
    case 'too-large':
      return `the file is ${formatBytes(problem.bytes)}, the limit for one embedded file is ${formatBytes(problem.limit)}; compress it or link to it instead`;
    case 'total-too-large':
      return `embedded files would total ${formatBytes(problem.bytes)}, the limit for one page is ${formatBytes(problem.limit)}; remove or compress some first`;
    case 'too-many':
      return `a page embeds at most ${problem.limit} files; remove one first`;
  }
}

/** Check a candidate file before it is embedded. */
export function checkEmbeddable(
  type: string,
  prefix: Uint8Array,
  bytes: number,
  existing: { count: number; bytes: number },
): AssetProblem | undefined {
  const canonical = canonicalAssetType(type);
  if (canonical === undefined) return { code: 'unsupported-type', type: type || 'unknown' };
  if (!signatureMatches(canonical, prefix)) return { code: 'signature-mismatch', type: canonical };
  if (bytes > EMBEDDED_ASSET_LIMITS.perAssetBytes) {
    return { code: 'too-large', bytes, limit: EMBEDDED_ASSET_LIMITS.perAssetBytes };
  }
  return checkCapacity(bytes, existing);
}

/**
 * Whether one more file of `bytes` fits next to `existing` (the files the
 * spec already embeds): at most `maxAssets` files and `perSpecBytes` in all.
 */
export function checkCapacity(
  bytes: number,
  existing: { count: number; bytes: number },
): AssetProblem | undefined {
  if (existing.count + 1 > EMBEDDED_ASSET_LIMITS.maxAssets) {
    return { code: 'too-many', limit: EMBEDDED_ASSET_LIMITS.maxAssets };
  }
  if (existing.bytes + bytes > EMBEDDED_ASSET_LIMITS.perSpecBytes) {
    return {
      code: 'total-too-large',
      bytes: existing.bytes + bytes,
      limit: EMBEDDED_ASSET_LIMITS.perSpecBytes,
    };
  }
  return undefined;
}

/** A damaged design frame is repaired by pinning it again, never by hand. */
function aboutFrame(found: Diagnostic, assets: object): Diagnostic {
  if (found.code !== 'SPEC_VALIDATION_ERROR') return found;
  const id = found.path.split('.')[2];
  const entry = id === undefined ? undefined : (assets as Record<string, unknown>)[id];
  if ((entry as { type?: unknown } | undefined)?.type !== 'application/vnd.akdesign+json')
    return found;
  return {
    ...found,
    message:
      'this pinned copy of a design frame is damaged; run `ak-render canvas frame status <spec>` to see how to pin it again',
  };
}

function error(path: string, message: string, details?: Diagnostic['details']): Diagnostic {
  const diagnostic: Diagnostic = {
    code: 'SPEC_VALIDATION_ERROR',
    severity: 'error',
    path,
    message,
  };
  if (details !== undefined) diagnostic.details = details;
  return diagnostic;
}

/**
 * Validate the root `assets` map. Every problem is reported at its own path;
 * only valid entries are returned.
 */
export function parseEmbeddedAssets(value: unknown): {
  assets: Map<string, EmbeddedAsset>;
  diagnostics: Diagnostic[];
} {
  const assets = new Map<string, EmbeddedAsset>();
  const diagnostics: Diagnostic[] = [];
  if (value === undefined) return { assets, diagnostics };
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    diagnostics.push(
      error('$.assets', 'expected a map of asset ids to {type, data, name?, sha256?}'),
    );
    return { assets, diagnostics };
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > EMBEDDED_ASSET_LIMITS.maxAssets) {
    diagnostics.push({
      ...error(
        '$.assets',
        assetProblemMessage({ code: 'too-many', limit: EMBEDDED_ASSET_LIMITS.maxAssets }),
      ),
      code: 'SPEC_BOUNDS_ERROR',
    });
    return { assets, diagnostics };
  }
  let total = 0;
  for (const [id, entry] of entries) {
    const path = `$.assets.${id}`;
    if (!ASSET_ID_PATTERN.test(id)) {
      diagnostics.push(error(path, 'an asset id must match ^[a-z0-9][a-z0-9-]{0,63}$'));
      continue;
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      diagnostics.push(error(path, 'expected {type, data, name?, sha256?}'));
      continue;
    }
    const record = entry as Record<string, unknown>;
    let ok = true;
    for (const key of Object.keys(record)) {
      if (!ENTRY_FIELDS.includes(key)) {
        diagnostics.push(
          error(`${path}.${key}`, `unknown asset field "${key.slice(0, 40)}"`, {
            allowed: ENTRY_FIELDS,
          }),
        );
        ok = false;
      }
    }
    const declared = typeof record.type === 'string' ? record.type : '';
    const type = canonicalAssetType(declared);
    if (type === undefined || type !== declared) {
      diagnostics.push(
        error(
          `${path}.type`,
          type === undefined
            ? assetProblemMessage({ code: 'unsupported-type', type: declared.slice(0, 80) })
            : `write the type as "${type}"`,
          { allowed: Object.keys(EMBEDDED_ASSET_TYPES) },
        ),
      );
      ok = false;
    }
    const data = record.data;
    if (typeof data !== 'string' || data === '' || data.length % 4 !== 0 || !BASE64.test(data)) {
      diagnostics.push(
        error(`${path}.data`, 'expected the file as standard base64, without a data: prefix'),
      );
      ok = false;
    }
    if (record.name !== undefined && safeAssetName(record.name) !== record.name) {
      diagnostics.push(
        error(
          `${path}.name`,
          'a file name is 1-200 characters, without a path, control characters or <>:"|?*',
        ),
      );
      ok = false;
    }
    const digest = record.sha256;
    if (digest !== undefined && (typeof digest !== 'string' || !SHA256_PATTERN.test(digest))) {
      diagnostics.push(
        error(
          `${path}.sha256`,
          'expected the SHA-256 of the decoded file as 64 lowercase hex digits',
        ),
      );
      ok = false;
    }
    if (!ok || type === undefined || typeof data !== 'string') continue;
    const bytes = base64Bytes(data);
    if (bytes > EMBEDDED_ASSET_LIMITS.perAssetBytes) {
      diagnostics.push({
        ...error(
          `${path}.data`,
          assetProblemMessage({
            code: 'too-large',
            bytes,
            limit: EMBEDDED_ASSET_LIMITS.perAssetBytes,
          }),
        ),
        code: 'SPEC_BOUNDS_ERROR',
      });
      continue;
    }
    if (!signatureMatches(type, decodePrefix(data, SNIFF_BYTES))) {
      diagnostics.push(
        error(`${path}.data`, assetProblemMessage({ code: 'signature-mismatch', type })),
      );
      continue;
    }
    if (typeof digest === 'string' && assetDigest(decodeBase64(data)) !== digest) {
      diagnostics.push(
        error(
          `${path}.sha256`,
          'sha256 does not match the file; remove it or set it to the SHA-256 of the decoded data',
        ),
      );
      continue;
    }
    total += bytes;
    const kind = EMBEDDED_ASSET_TYPES[type] as EmbeddedAssetKind;
    const asset: EmbeddedAsset = { id, type, kind, data, bytes };
    if (typeof record.name === 'string') asset.name = record.name;
    if (typeof digest === 'string') asset.sha256 = digest;
    assets.set(id, asset);
  }
  if (total > EMBEDDED_ASSET_LIMITS.perSpecBytes) {
    diagnostics.push({
      ...error(
        '$.assets',
        assetProblemMessage({
          code: 'total-too-large',
          bytes: total,
          limit: EMBEDDED_ASSET_LIMITS.perSpecBytes,
        }),
      ),
      code: 'SPEC_BOUNDS_ERROR',
    });
    assets.clear();
  }
  return { assets, diagnostics: diagnostics.map((found) => aboutFrame(found, value)) };
}

/** The kinds of file a reference may name, by the network capability of its prop. */
export function kindsForCapability(capability: string | undefined): readonly EmbeddedAssetKind[] {
  if (capability === 'images') return ['image'];
  if (capability === 'media') return ['audio', 'video'];
  return ['image', 'audio', 'video', 'file'];
}

/** The `data:` URI a reference resolves to in the emitted page. */
export function embeddedDataUri(asset: EmbeddedAsset): string {
  return `data:${asset.type};base64,${asset.data}`;
}

/** Every `asset:<id>` string anywhere in `value` (the root `assets` map aside). */
export function referencedAssetIds(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    const id = assetReferenceId(value);
    if (id !== undefined) into.add(id);
  } else if (Array.isArray(value)) {
    for (const item of value) referencedAssetIds(item, into);
  } else if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) referencedAssetIds(child, into);
  }
  return into;
}

/**
 * The spec without assets no block refers to any more, so a removed image
 * does not travel on in the saved copy. Key order of the kept assets is kept;
 * an empty map is removed.
 */
export function pruneAssets<T>(spec: T): T {
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) return spec;
  const record = spec as Record<string, unknown>;
  const assets = record.assets;
  if (assets === null || typeof assets !== 'object' || Array.isArray(assets)) return spec;
  const used = referencedAssetIds(record.blocks);
  const kept: Record<string, unknown> = {};
  for (const [id, entry] of Object.entries(assets as Record<string, unknown>)) {
    if (used.has(id)) kept[id] = entry;
  }
  const { assets: _dropped, ...rest } = record;
  return (Object.keys(kept).length === 0 ? rest : { ...rest, assets: kept }) as T;
}
