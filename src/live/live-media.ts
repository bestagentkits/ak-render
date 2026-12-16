/**
 * The media lifecycle of a live preview (#105, epic #101): what a writer may
 * report about an image, video or audio block, which blocks a report may
 * name, and the rules a preview follows to serve the local files a page
 * references.
 *
 * Trust boundary. A report is metadata only: a state, a stage, a reason
 * category and a declared size. It never carries a URL, a path or a token.
 * The asset reference itself lives in the Page Spec, where validation, the
 * network policy, the provider allowlist and the page CSP already gate it,
 * so a report can only change how the preview presents a reference the page
 * already has, never add one.
 *
 * Local files. The local loopback surface serves a session's local image and
 * media files to its own preview frame, read from the MCP server's working
 * directory and nothing else: only files the current revision references,
 * only known image, video and audio types whose bytes match their extension,
 * within a byte budget, behind a per-session asset key that names the viewer
 * epoch (so `disable`, `cancel` and expiry revoke it). Nothing is uploaded,
 * copied or inlined, and the final page still refers to the same relative
 * paths. The hosted surface has no files and serves none.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import type { IrDocument, IrNode } from '../ir.js';
import { isPlainObject, type JsonValue } from '../json.js';
import type { BlockRegistry } from '../registry/block-module.js';
import { assetReferences } from '../spec/asset-references.js';
import { isLocalAssetReference } from '../spec/local-asset-references.js';
import {
  LIVE_LIMITS,
  LIVE_MEDIA_REASONS,
  LIVE_MEDIA_STAGES,
  LIVE_MEDIA_STATES,
  type LiveFailure,
  type LiveMediaInfo,
  type LiveMediaReason,
  type LiveMediaReport,
  type LiveMediaStage,
  liveFailure,
} from './live-contract.js';

const REPORT_KEYS: ReadonlySet<string> = new Set([
  'key',
  'state',
  'stage',
  'reason',
  'width',
  'height',
]);

const dimension = (value: unknown): boolean =>
  Number.isInteger(value) &&
  (value as number) >= 1 &&
  (value as number) <= LIVE_LIMITS.mediaDimension;

/** Validate `update.media`: shape, closed vocabularies, and fields that fit their state. */
export function checkMediaReports(media: unknown): LiveMediaReport[] | LiveFailure {
  if (media === undefined) return [];
  if (!Array.isArray(media) || media.length > LIVE_LIMITS.mediaPerUpdate) {
    return liveFailure(
      'LIVE_BAD_REQUEST',
      `media must be an array of at most ${LIVE_LIMITS.mediaPerUpdate} reports`,
    );
  }
  const reports: LiveMediaReport[] = [];
  const seen = new Set<string>();
  for (const entry of media) {
    const shape = `each media report is { key, state, stage?, reason?, width?, height? } with state one of ${LIVE_MEDIA_STATES.join(', ')}`;
    if (
      !isPlainObject(entry) ||
      Object.keys(entry).some((name) => !REPORT_KEYS.has(name)) ||
      typeof entry.key !== 'string' ||
      entry.key === '' ||
      entry.key.length > 128 ||
      !(LIVE_MEDIA_STATES as readonly unknown[]).includes(entry.state)
    ) {
      return liveFailure('LIVE_BAD_REQUEST', shape);
    }
    if (seen.has(entry.key)) {
      return liveFailure('LIVE_BAD_REQUEST', `media key "${entry.key}" is reported twice`);
    }
    seen.add(entry.key);
    const report: LiveMediaReport = {
      key: entry.key,
      state: entry.state as LiveMediaReport['state'],
    };
    if (entry.stage !== undefined) {
      if (
        entry.state !== 'processing' ||
        !(LIVE_MEDIA_STAGES as readonly unknown[]).includes(entry.stage)
      ) {
        return liveFailure(
          'LIVE_BAD_REQUEST',
          `stage is only for state processing and is one of ${LIVE_MEDIA_STAGES.join(', ')}; leave it out when the pipeline names none`,
        );
      }
      report.stage = entry.stage as LiveMediaStage;
    }
    if (entry.reason !== undefined) {
      if (
        (entry.state !== 'failed' && entry.state !== 'blocked') ||
        !(LIVE_MEDIA_REASONS as readonly unknown[]).includes(entry.reason)
      ) {
        return liveFailure(
          'LIVE_BAD_REQUEST',
          `reason is only for state failed or blocked and is one of ${LIVE_MEDIA_REASONS.join(', ')}`,
        );
      }
      report.reason = entry.reason as LiveMediaReason;
    }
    if (entry.width !== undefined || entry.height !== undefined) {
      if (!dimension(entry.width) || !dimension(entry.height)) {
        return liveFailure(
          'LIVE_BAD_REQUEST',
          `width and height go together, each an integer from 1 to ${LIVE_LIMITS.mediaDimension}`,
        );
      }
      report.width = entry.width as number;
      report.height = entry.height as number;
    }
    reports.push(report);
  }
  return reports;
}

/** The stored state of a report: the report without its key. */
export function mediaInfo(report: LiveMediaReport): LiveMediaInfo {
  const { key: _key, ...info } = report;
  return info;
}

/** True when two stored states are the same, so a repeated report adds no event. */
export function sameMediaInfo(a: LiveMediaInfo | undefined, b: LiveMediaInfo): boolean {
  return (
    a !== undefined &&
    a.state === b.state &&
    a.stage === b.stage &&
    a.reason === b.reason &&
    a.width === b.width &&
    a.height === b.height
  );
}

function hasMedia(node: IrNode, registry: BlockRegistry): boolean {
  const definition = registry.byType.get(node.type);
  if (definition === undefined) return false;
  return assetReferences(definition.props, node.props, node.path).some(
    (asset) => asset.capability === 'images' || asset.capability === 'media',
  );
}

/** Author ids anywhere in the spec: any object with a string `type` and `id`. */
function authoredIds(spec: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(spec)) {
    for (const item of spec) authoredIds(item, found);
  } else if (isPlainObject(spec)) {
    if (typeof spec.type === 'string' && typeof spec.id === 'string') found.add(spec.id);
    for (const value of Object.values(spec)) authoredIds(value, found);
  }
  return found;
}

/**
 * The keys a media report may name: a block that shows at least one image,
 * video or audio reference, or that contains one. A top-level block answers to
 * its live key (author `id`, or `#<index>`); a nested block to its author `id`.
 */
export function mediaTargets(
  spec: JsonValue,
  ir: IrDocument,
  registry: BlockRegistry,
  topKeys: readonly string[],
): Set<string> {
  const byId = new Map(ir.nodes.map((node) => [node.id, node]));
  const withMedia = new Set<string>();
  for (const node of ir.nodes) {
    if (!hasMedia(node, registry)) continue;
    let current: IrNode | undefined = node;
    while (current !== undefined && !withMedia.has(current.id)) {
      withMedia.add(current.id);
      current = current.parentId === null ? undefined : byId.get(current.parentId);
    }
  }
  const authored = authoredIds(spec);
  const targets = new Set<string>();
  for (const id of withMedia) if (authored.has(id)) targets.add(id);
  const root = byId.get(ir.rootId);
  (root?.children ?? []).forEach((id, index) => {
    const key = topKeys[index];
    if (key !== undefined && withMedia.has(id)) targets.add(key);
  });
  return targets;
}

/**
 * A local reference as the preview's asset route compares it: no query or
 * fragment, percent-decoded, `/` separators, no `.` segments. Undefined for a
 * reference that is not a plain relative path inside the spec directory.
 */
export function normalizeAssetPath(reference: string): string | undefined {
  const bare = reference.trim().replace(/[?#].*$/su, '');
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    return undefined;
  }
  if (decoded === '' || decoded.includes('\0') || decoded.includes('\\')) return undefined;
  if (/^[/]/u.test(decoded) || /^[a-zA-Z]:/u.test(decoded)) return undefined;
  const segments = decoded.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0 || segments.some((segment) => segment === '..')) return undefined;
  return segments.join('/');
}

/** Local image and media references the page loads (models and provider links excluded), normalized. */
export function localMediaReferences(ir: IrDocument, registry: BlockRegistry): Set<string> {
  const found = new Set<string>();
  for (const node of ir.nodes) {
    const definition = registry.byType.get(node.type);
    if (definition === undefined) continue;
    for (const asset of assetReferences(definition.props, node.props, node.path)) {
      if (asset.capability !== 'images' && asset.capability !== 'media') continue;
      if (asset.linkOnly === true || !isLocalAssetReference(asset.reference)) continue;
      const path = normalizeAssetPath(asset.reference);
      if (path !== undefined) found.add(path);
    }
  }
  return found;
}

/** One file type a preview serves, by extension. */
export interface LiveAssetType {
  contentType: string;
  /** Which byte budget applies. */
  kind: 'image' | 'media';
  /** True when the first bytes fit the type; a mismatch is refused. */
  sniff: (head: Uint8Array) => boolean;
}

const ascii = (head: Uint8Array, at: number, text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) {
    if (head[at + index] !== text.charCodeAt(index)) return false;
  }
  return true;
};
const ftyp = (head: Uint8Array): boolean => ascii(head, 4, 'ftyp');
const ebml = (head: Uint8Array): boolean =>
  head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
const ogg = (head: Uint8Array): boolean => ascii(head, 0, 'OggS');
/** An SVG is text that opens (after a BOM, whitespace, an XML prolog or comments) with `<svg`. */
const svg = (head: Uint8Array): boolean => {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(head).replace(/^﻿/u, '');
  return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/iu.test(
    text,
  );
};

/** The closed list of files a preview serves. Anything else is not served. */
export const LIVE_ASSET_TYPES: Readonly<Record<string, LiveAssetType>> = {
  png: {
    contentType: 'image/png',
    kind: 'image',
    sniff: (h) => h[0] === 0x89 && ascii(h, 1, 'PNG'),
  },
  jpg: {
    contentType: 'image/jpeg',
    kind: 'image',
    sniff: (h) => h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff,
  },
  jpeg: {
    contentType: 'image/jpeg',
    kind: 'image',
    sniff: (h) => h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff,
  },
  gif: { contentType: 'image/gif', kind: 'image', sniff: (h) => ascii(h, 0, 'GIF8') },
  webp: {
    contentType: 'image/webp',
    kind: 'image',
    sniff: (h) => ascii(h, 0, 'RIFF') && ascii(h, 8, 'WEBP'),
  },
  avif: {
    contentType: 'image/avif',
    kind: 'image',
    sniff: (h) => ftyp(h) && (ascii(h, 8, 'avif') || ascii(h, 8, 'avis')),
  },
  svg: { contentType: 'image/svg+xml', kind: 'image', sniff: svg },
  mp4: { contentType: 'video/mp4', kind: 'media', sniff: ftyp },
  m4v: { contentType: 'video/mp4', kind: 'media', sniff: ftyp },
  mov: { contentType: 'video/quicktime', kind: 'media', sniff: ftyp },
  webm: { contentType: 'video/webm', kind: 'media', sniff: ebml },
  ogv: { contentType: 'video/ogg', kind: 'media', sniff: ogg },
  ogg: { contentType: 'audio/ogg', kind: 'media', sniff: ogg },
  oga: { contentType: 'audio/ogg', kind: 'media', sniff: ogg },
  opus: { contentType: 'audio/ogg', kind: 'media', sniff: ogg },
  mp3: {
    contentType: 'audio/mpeg',
    kind: 'media',
    sniff: (h) => ascii(h, 0, 'ID3') || (h[0] === 0xff && ((h[1] ?? 0) & 0xe0) === 0xe0),
  },
  m4a: { contentType: 'audio/mp4', kind: 'media', sniff: ftyp },
  wav: {
    contentType: 'audio/wav',
    kind: 'media',
    sniff: (h) => ascii(h, 0, 'RIFF') && ascii(h, 8, 'WAVE'),
  },
};

/** The served type of a normalized path, by its extension; undefined when not served. */
export function liveAssetType(path: string): LiveAssetType | undefined {
  const dot = path.lastIndexOf('.');
  if (dot <= path.lastIndexOf('/')) return undefined;
  const extension = path.slice(dot + 1).toLowerCase();
  return Object.hasOwn(LIVE_ASSET_TYPES, extension) ? LIVE_ASSET_TYPES[extension] : undefined;
}

/** Byte budget for a served type. */
export function liveAssetBudget(type: LiveAssetType): number {
  return type.kind === 'image' ? LIVE_LIMITS.assetImageBytes : LIVE_LIMITS.assetMediaBytes;
}

/**
 * One `Range` request against a file of `size` bytes: the inclusive span to
 * send, `undefined` for no range (send everything), or `'unsatisfiable'`.
 * Only a single range is honoured; a multi-range request gets the whole file.
 */
export function parseRange(
  header: string | null,
  size: number,
): { start: number; end: number } | undefined | 'unsatisfiable' {
  if (header === null) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (match === null) return undefined;
  const [, from = '', to = ''] = match;
  if (from === '' && to === '') return undefined;
  if (size === 0) return 'unsatisfiable';
  if (from === '') {
    const suffix = Number(to);
    if (suffix === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(from);
  const end = to === '' ? size - 1 : Math.min(Number(to), size - 1);
  if (start >= size || end < start) return 'unsatisfiable';
  return { start, end };
}

/** A file the surface can read for the asset route; the Node side implements it. */
export interface LiveAssetFile {
  size: number;
  /** The first bytes (up to 512), for the type check. */
  head: Uint8Array;
  /** The inclusive span as a stream. */
  stream(start: number, end: number): ReadableStream<Uint8Array>;
}

/**
 * Reads one normalized relative path inside the surface's asset directory, or
 * answers undefined when it is missing, not a regular file, or leaves the
 * directory. Only the local surface has one.
 */
export type LiveAssetReader = (path: string) => Promise<LiveAssetFile | undefined>;

const encoder = new TextEncoder();

/**
 * The per-session asset key a preview frame's URL carries
 * (`<base>/m/<key>/frame`), so the page's relative references resolve to
 * `<base>/m/<key>/<path>`. The frame runs in an opaque origin and cannot send
 * the viewer cookie, so its file requests carry this key instead. It opens
 * only the files the current revision references, names the viewer epoch
 * (revoked with the viewer token) and grants nothing else.
 */
export async function liveAssetKey(
  secret: string,
  sessionId: string,
  epoch: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, encoder.encode(`asset.${sessionId}.${epoch}`)),
  );
  let binary = '';
  for (const byte of signature.slice(0, 18)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_');
}
