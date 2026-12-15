/**
 * The policy-controlled operations beside publishing: list a path's versions,
 * roll back, change visibility, revoke, and resolve a public URL for serving.
 *
 * Each runs as its caller: a path someone else owns answers exactly like a
 * missing one, so these operations never reveal another tenant's paths. None
 * returns page bytes; serving is `resolvePublic`, which hands bytes only to
 * the route that serves them, and only for a public, unexpired version.
 */

import { artifactHashOf } from '../publish-store-loop.js';
import {
  clearMirror,
  type DestinationAccess,
  isExpiredEntry,
  notFound,
  type Outcome,
  prepare,
  promote,
  readAlias,
  refused,
  storageDown,
  summaries,
  urlsOf,
  visibilityRefusal,
} from './destination.js';
import { canonicalUrlOf, checkPath, isVersion, keysOf, NAMESPACE } from './destination-path.js';
import type {
  AliasRecord,
  DestinationBackend,
  DestinationPolicy,
  DestinationVisibility,
  VersionSummary,
} from './destination-types.js';

export interface PathState {
  destination: string;
  path: string;
  canonicalUrl: string;
  /**
   * The served version; `''` for a revoke that found no alias left and only
   * cleared served files an earlier, interrupted revoke left behind.
   */
  version: string;
  visibility: DestinationVisibility;
  updatedAt: string;
  versions: VersionSummary[];
  /** For revoke: what was deleted. */
  revoked?: { version?: string; objects: number };
}

const now = (access: DestinationAccess) => (access.clock ?? Date.now)();

async function guarded<T>(what: string, work: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  try {
    return await work();
  } catch {
    return storageDown(what);
  }
}

function stateOf(
  access: DestinationAccess,
  path: string,
  root: string,
  record: AliasRecord,
): PathState {
  return {
    destination: access.policy.name,
    path,
    canonicalUrl: urlsOf(access.policy, root, record.version).canonicalUrl,
    version: record.version,
    visibility: record.visibility,
    updatedAt: record.updatedAt,
    versions: summaries(access.policy, root, record),
  };
}

/** The caller's alias at `path`, or NOT_FOUND for a missing or foreign one. */
async function ownAlias(access: DestinationAccess, pathValue: unknown) {
  const prepared = await prepare(access, pathValue);
  if (!prepared.ok) return prepared;
  const alias = await readAlias(access.backend, prepared.value.root);
  if (alias === undefined || alias.record.owner !== access.subject)
    return notFound(prepared.value.path);
  return { ok: true as const, value: { ...prepared.value, record: alias.record } };
}

export function listVersions(
  access: DestinationAccess,
  path: unknown,
): Promise<Outcome<PathState>> {
  return guarded('read the path', async () => {
    const own = await ownAlias(access, path);
    if (!own.ok) return own;
    return { ok: true, value: stateOf(access, own.value.path, own.value.root, own.value.record) };
  });
}

/**
 * Point the alias at an earlier version (default: the one before the current
 * one). The version is read back and hash-checked before the alias moves.
 */
export function rollback(
  access: DestinationAccess,
  path: unknown,
  version?: unknown,
): Promise<Outcome<PathState>> {
  return guarded('roll back', async () => {
    const own = await ownAlias(access, path);
    if (!own.ok) return own;
    const { root, record } = own.value;
    const target = version ?? record.history[1]?.version;
    if (version !== undefined && !isVersion(version)) {
      return refused({ code: 'BAD_REQUEST', message: 'version must be 16 lowercase hex digits' });
    }
    const entry = record.history.find((item) => item.version === target);
    if (entry === undefined) {
      return refused({
        code: 'NOT_FOUND',
        message: "that version is not in this path's kept history",
        remediation: 'destination versions lists the versions that can be restored.',
      });
    }
    const stored = await access.backend.get(keysOf(root).page(entry.version));
    if (stored === undefined || (await artifactHashOf(stored.body)) !== entry.artifactHash) {
      return refused({
        code: 'VERIFY_FAILED',
        message:
          'the earlier version could not be read back with its hash; the alias was not moved',
      });
    }
    const moved = await promote(access, root, (current) => {
      if (current === undefined)
        return { code: 'NOT_FOUND', message: 'the path was revoked meanwhile' };
      if (current.version === entry.version) return undefined;
      return {
        ...current,
        version: entry.version,
        updatedAt: new Date(now(access)).toISOString(),
        history: [entry, ...current.history.filter((item) => item.version !== entry.version)],
      };
    });
    if (!moved.ok) return moved;
    return { ok: true, value: stateOf(access, own.value.path, root, moved.value.record) };
  });
}

/** Make a path public or private. Going public needs the destination's explicit policy. */
export function setVisibility(
  access: DestinationAccess,
  path: unknown,
  visibility: unknown,
): Promise<Outcome<PathState>> {
  return guarded('change visibility', async () => {
    if (visibility !== 'private' && visibility !== 'public') {
      return refused({ code: 'BAD_REQUEST', message: 'visibility must be private or public' });
    }
    const policyRefusal = visibilityRefusal(access.policy, visibility);
    if (policyRefusal !== undefined) return refused(policyRefusal);
    const own = await ownAlias(access, path);
    if (!own.ok) return own;
    const { root } = own.value;
    const moved = await promote(access, root, (current) => {
      if (current === undefined)
        return { code: 'NOT_FOUND', message: 'the path was revoked meanwhile' };
      if (current.visibility === visibility) return undefined;
      return { ...current, visibility, updatedAt: new Date(now(access)).toISOString() };
    });
    if (!moved.ok) return moved;
    return { ok: true, value: stateOf(access, own.value.path, root, moved.value.record) };
  });
}

/**
 * Revoke a whole path or one superseded version. The current version cannot be
 * revoked alone: roll back first, or revoke the path.
 *
 * A whole path is revoked in an order that can always be finished by running
 * the same command again: the served files this store recorded writing go
 * first (the alias is kept if that fails, so the path is still found), then
 * the alias, so the stable URL stops resolving, then every version and
 * retained spec, then the served folder is cleared once more for a publish
 * that raced in. When the alias is already gone but the backend still records
 * served files at the path, revoke clears just those.
 */
export function revoke(
  access: DestinationAccess,
  path: unknown,
  version?: unknown,
): Promise<Outcome<PathState>> {
  return guarded<PathState>('revoke', async () => {
    const prepared = await prepare(access, path);
    if (!prepared.ok) return prepared;
    const alias = await readAlias(access.backend, prepared.value.root);
    if (
      alias === undefined &&
      version === undefined &&
      (await access.backend.hasServed?.(prepared.value.root))
    ) {
      const leftover = await clearMirror(access, prepared.value.root, false);
      if (leftover !== undefined) return refused(leftover);
      return {
        ok: true,
        value: {
          destination: access.policy.name,
          path: prepared.value.path,
          canonicalUrl: canonicalUrlOf(access.policy.baseUrl, prepared.value.root),
          version: '',
          visibility: 'private',
          updatedAt: new Date(now(access)).toISOString(),
          versions: [],
          revoked: { objects: 0 },
        },
      };
    }
    if (alias === undefined || alias.record.owner !== access.subject)
      return notFound(prepared.value.path);
    const { root } = prepared.value;
    const { record } = alias;
    const keys = keysOf(root);
    const state = stateOf(access, prepared.value.path, root, record);
    if (version === undefined) {
      // No served-folder check: revoking removes only this store's alias,
      // versions and the served files it recorded writing, never anything
      // else, so it is also how a store resets an alias the mirror refused.
      const before = await clearMirror(access, root, true);
      if (before !== undefined) return refused(before);
      await access.backend.delete([keys.alias]);
      const objects = await access.backend.list(keys.versions);
      if (objects.length > 0) await access.backend.delete(objects);
      const after = await clearMirror(access, root, false);
      if (after !== undefined) return refused(after);
      return { ok: true, value: { ...state, revoked: { objects: objects.length + 1 } } };
    }
    if (!isVersion(version) || !record.history.some((item) => item.version === version)) {
      return notFound(`${prepared.value.path} version ${String(version)}`);
    }
    if (record.version === version) {
      return refused({
        code: 'BAD_REQUEST',
        message:
          'that version is the one the path serves; roll back first or revoke the whole path',
      });
    }
    const moved = await promote(access, root, (current) =>
      current === undefined
        ? { code: 'NOT_FOUND', message: 'the path was revoked meanwhile' }
        : { ...current, history: current.history.filter((item) => item.version !== version) },
    );
    if (!moved.ok) return moved;
    // promote() prunes the dropped version's page and spec.
    return {
      ok: true,
      value: {
        ...stateOf(access, prepared.value.path, root, moved.value.record),
        revoked: { version, objects: 2 },
      },
    };
  });
}

export type Resolved =
  | { ok: true; html: string; immutable: boolean }
  | { ok: false; status: 404 | 410 };

/**
 * What a public URL serves, from the path after the destination's base URL:
 * `[<namespace>/]<path>/`, `.../index.html` or `.../_v/<version>.html`. Only a
 * public alias resolves; a private, foreign, revoked or unknown path is a 404
 * alike, an expired version a 410. Superseded versions resolve while the path
 * is public and they are kept, so a version URL stays a permalink.
 */
export async function resolvePublic(
  backend: DestinationBackend,
  policy: DestinationPolicy,
  rest: string,
  nowMs: number,
): Promise<Resolved> {
  const missing = { ok: false, status: 404 } as const;
  let segments = rest.split('/');
  let version: string | undefined;
  const last = segments[segments.length - 1] ?? '';
  const parent = segments[segments.length - 2];
  if (parent === '_v' && /^[0-9a-f]{16}\.html$/u.test(last)) {
    version = last.slice(0, 16);
    segments = segments.slice(0, -2);
  } else if (last === '' || last === 'index.html') {
    segments = segments.slice(0, -1);
  }
  let namespace = '';
  if (policy.owner === undefined) {
    namespace = segments.shift() ?? '';
    if (!NAMESPACE.test(namespace)) return missing;
  }
  const checked = checkPath(segments.join('/'));
  if (!checked.ok || checked.path !== segments.join('/')) return missing;
  const root = namespace === '' ? checked.path : `${namespace}/${checked.path}`;
  const alias = await readAlias(backend, root);
  if (alias === undefined || alias.record.visibility !== 'public') return missing;
  const entry = alias.record.history.find(
    (item) => item.version === (version ?? alias.record.version),
  );
  if (entry === undefined) return missing;
  if (isExpiredEntry(entry, nowMs)) return { ok: false, status: 410 };
  const page = await backend.get(keysOf(root).page(entry.version));
  if (page === undefined || (await artifactHashOf(page.body)) !== entry.artifactHash)
    return missing;
  return { ok: true, html: page.body, immutable: version !== undefined };
}
