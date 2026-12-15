/**
 * Logical paths, namespaces, object keys and URLs for destinations.
 *
 * A caller only ever names a logical path such as `ai/2026-10-19`. It is
 * checked against a strict grammar before it reaches a key or a URL, so `..`,
 * an absolute path, an encoded separator, a backslash or a reserved `_` segment
 * is refused instead of normalised. Keys are then built here, never from raw
 * caller text, and every key of one tenant starts with that tenant's
 * namespace, so two subjects can never address each other's objects.
 *
 * `index.html` is reserved too: a static export writes it as the page a path
 * serves, and the hosted route reads a trailing `index.html` as that page, so
 * a path segment of that name would collide with a mirror file or never be
 * addressable on its own.
 */

import { sha256Hex } from '../../hash.js';

/** Most segments in a logical path. */
export const MAX_PATH_SEGMENTS = 8;
/** Longest logical path accepted. */
export const MAX_PATH_LENGTH = 200;
const SEGMENT = /^[a-z0-9][a-z0-9.-]{0,63}$/u;
const VERSION = /^[0-9a-f]{16}$/u;
export const DESTINATION_NAME = /^[a-z][a-z0-9-]{0,31}$/u;
/** Segment names a served layout uses itself; `_`-prefixed names are refused by the grammar. */
export const RESERVED_SEGMENTS: readonly string[] = ['index.html'];

/** The normalized path, or a reason it was refused. */
export function checkPath(
  value: unknown,
): { ok: true; path: string } | { ok: false; reason: string } {
  if (typeof value !== 'string' || value === '') {
    return { ok: false, reason: 'path must be a non-empty string such as ai/2026-10-19' };
  }
  const trimmed = value.replace(/^\/+|\/+$/gu, '');
  if (value.length > MAX_PATH_LENGTH || trimmed === '') {
    return { ok: false, reason: `path must be 1 to ${MAX_PATH_LENGTH} characters` };
  }
  const segments = trimmed.split('/');
  if (segments.length > MAX_PATH_SEGMENTS) {
    return { ok: false, reason: `path may have at most ${MAX_PATH_SEGMENTS} segments` };
  }
  for (const segment of segments) {
    // `..` and `.` fail the first character; `_` (reserved for versions and
    // aliases), `%`, `\`, uppercase and empty segments fail the grammar.
    if (!SEGMENT.test(segment) || segment.endsWith('.') || segment.includes('..')) {
      return {
        ok: false,
        reason:
          'each path segment must be lowercase letters, digits, "-" or "." and start with a letter or digit',
      };
    }
    if (RESERVED_SEGMENTS.includes(segment)) {
      return {
        ok: false,
        reason: `"${segment}" is reserved for the page a path serves; name the path without it`,
      };
    }
  }
  return { ok: true, path: segments.join('/') };
}

export const isVersion = (value: unknown): value is string =>
  typeof value === 'string' && VERSION.test(value);

/** A version id from a page's `sha256:<hex>` hash. */
export const versionOf = (artifactHash: string): string =>
  artifactHash.replace(/^sha256:/u, '').slice(0, 16);

/**
 * The tenant segment: none on a single-owner destination, otherwise 24 hex
 * digits of SHA-256 over the subject, so a URL never shows who owns it.
 */
export async function namespaceOf(
  subject: string,
  pinnedOwner: string | undefined,
): Promise<string> {
  if (pinnedOwner !== undefined) return '';
  return (await sha256Hex(`ak-render-destination-namespace/v1\n${subject}`)).slice(0, 24);
}

export const NAMESPACE = /^[0-9a-f]{24}$/u;

/** Keys of one logical path. `root` is the namespace-qualified path. */
export function keysOf(root: string) {
  return {
    alias: `${root}/_alias.json`,
    versions: `${root}/_v/`,
    page: (version: string) => `${root}/_v/${version}.html`,
    spec: (version: string) => `${root}/_v/${version}.spec.json`,
  };
}

/** The namespace-qualified path: `<ns>/<path>`, or `<path>` on a single-owner destination. */
export const rootOf = (namespace: string, path: string): string =>
  namespace === '' ? path : `${namespace}/${path}`;

/** The idempotency record for one key under one namespace. */
export async function keyRecordOf(
  namespace: string,
  subject: string,
  key: string,
): Promise<string> {
  const digest = await sha256Hex(`${subject}\n${key}`);
  return namespace === '' ? `_keys/${digest}.json` : `${namespace}/_keys/${digest}.json`;
}

/** Stable URL of a logical path. A `file:` base points at the exported `index.html`. */
export const canonicalUrlOf = (baseUrl: string, root: string): string =>
  baseUrl.startsWith('file:') ? `${baseUrl}/${root}/index.html` : `${baseUrl}/${root}/`;

/** Immutable URL of one version; the same relative layout locally and hosted. */
export const versionUrlOf = (baseUrl: string, root: string, version: string): string =>
  `${baseUrl}/${root}/_v/${version}.html`;
