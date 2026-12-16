/**
 * Hosted publish destinations: the operator's allowlist, the R2 backend and
 * the public report route.
 *
 * `PUBLISH_DESTINATIONS` (a JSON var, never a secret) names every destination
 * a durable report can go to:
 *
 *   { "daily": { "bucket": "REPORTS", "baseUrl": "https://reports.example.com",
 *                "visibilities": ["private", "public"], "keepVersions": 10,
 *                "retentionDays": 365, "owner": "<subject>" } }
 *
 * A caller names a destination; the bucket binding, base URL and policy come
 * only from here, so a request cannot point a write at another bucket, host or
 * prefix, and the Worker never fetches a destination URL (nothing to forge).
 * `bucket` must be one of BUCKETS, the R2 bindings this Worker declares, and
 * the binding is its credential. Objects live under `report/<name>/`, a prefix
 * neither the expiry sweep nor the share lifecycle rules touch. Public reports
 * need `"public"` in `visibilities`: that is the explicit publish policy.
 */

import {
  DESTINATION_NAME,
} from '../../../src/publish/destination/destination-path.js';
import { resolvePublic } from '../../../src/publish/destination/destination-operations.js';
import type {
  DestinationBackend,
  DestinationPolicy,
  DestinationVisibility,
} from '../../../src/publish/destination/destination-types.js';
import type { Env, R2Bucket } from './bindings.js';

/** R2 bindings a destination may name. Anything else is refused. */
export const BUCKETS = ['REPORTS', 'RENDER_SHARES'] as const;
type BucketName = (typeof BUCKETS)[number];

/** Path the Worker serves destinations without their own base URL under. */
export const REPORTS_ROUTE = '/v1/reports/';
const MAX_DESTINATIONS = 16;
const MAX_KEEP_VERSIONS = 100;
const MAX_RETENTION_DAYS = 3650;
const LIST_PAGES = 20;

export interface HostedDestination {
  name: string;
  bucket: BucketName;
  /** Configured base URL; without one, `<origin>/v1/reports/<name>`. */
  baseUrl?: string;
  visibilities: DestinationVisibility[];
  keepVersions: number;
  retentionDays?: number;
  owner?: string;
}

function checkBaseUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return undefined;
  if (url.search !== '' || url.hash !== '' || value.includes('?') || value.includes('#')) return undefined;
  return `${url.origin}${url.pathname}`.replace(/\/+$/u, '');
}

function parseOne(name: string, value: unknown): HostedDestination | string {
  if (!DESTINATION_NAME.test(name)) return `destination name ${JSON.stringify(name)} is invalid`;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${name} must be an object`;
  const entry = value as Record<string, unknown>;
  const bucket = entry['bucket'] ?? 'REPORTS';
  if (!(BUCKETS as readonly unknown[]).includes(bucket)) return `${name}.bucket must be one of ${BUCKETS.join(', ')}`;
  const visibilities = entry['visibilities'] ?? ['private'];
  if (
    !Array.isArray(visibilities) ||
    visibilities.length === 0 ||
    !visibilities.every((item) => item === 'private' || item === 'public')
  ) {
    return `${name}.visibilities must list private and/or public`;
  }
  const keep = entry['keepVersions'] ?? 10;
  if (!Number.isInteger(keep) || (keep as number) < 0 || (keep as number) > MAX_KEEP_VERSIONS) {
    return `${name}.keepVersions must be an integer from 0 to ${MAX_KEEP_VERSIONS}`;
  }
  const days = entry['retentionDays'];
  if (days !== undefined && (!Number.isInteger(days) || (days as number) < 1 || (days as number) > MAX_RETENTION_DAYS)) {
    return `${name}.retentionDays must be an integer from 1 to ${MAX_RETENTION_DAYS}`;
  }
  const baseUrl = entry['baseUrl'] === undefined ? undefined : checkBaseUrl(entry['baseUrl']);
  if (entry['baseUrl'] !== undefined && baseUrl === undefined) {
    return `${name}.baseUrl must be an https URL without credentials, query or fragment`;
  }
  const owner = entry['owner'];
  if (owner !== undefined && (typeof owner !== 'string' || owner === '')) return `${name}.owner must be a subject`;
  return {
    name,
    bucket: bucket as BucketName,
    ...(baseUrl === undefined ? {} : { baseUrl }),
    visibilities: [...new Set(visibilities as DestinationVisibility[])],
    keepVersions: keep as number,
    ...(days === undefined ? {} : { retentionDays: days as number }),
    ...(owner === undefined ? {} : { owner: owner as string }),
  };
}

/**
 * The configured destinations. A malformed variable enables none (fail
 * closed) and says why, without echoing the value.
 */
export function destinationsOf(
  env: Pick<Env, 'PUBLISH_DESTINATIONS'>,
): { ok: true; destinations: HostedDestination[] } | { ok: false; reason: string } {
  const text = env.PUBLISH_DESTINATIONS?.trim() ?? '';
  if (text === '') return { ok: true, destinations: [] };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'PUBLISH_DESTINATIONS is not valid JSON' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, reason: 'PUBLISH_DESTINATIONS must be an object of named destinations' };
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_DESTINATIONS) {
    return { ok: false, reason: `PUBLISH_DESTINATIONS may name at most ${MAX_DESTINATIONS} destinations` };
  }
  const destinations: HostedDestination[] = [];
  for (const [name, entry] of entries) {
    const parsed = parseOne(name, entry);
    if (typeof parsed === 'string') return { ok: false, reason: parsed };
    destinations.push(parsed);
  }
  return { ok: true, destinations };
}

export function policyOf(destination: HostedDestination, origin: string): DestinationPolicy {
  return {
    name: destination.name,
    baseUrl: destination.baseUrl ?? `${origin}${REPORTS_ROUTE}${destination.name}`,
    visibilities: destination.visibilities,
    retention: {
      mode: destination.retentionDays === undefined ? 'until-revoked' : 'days',
      ...(destination.retentionDays === undefined ? {} : { days: destination.retentionDays }),
      keepVersions: destination.keepVersions,
    },
    ...(destination.owner === undefined ? {} : { owner: destination.owner }),
  };
}

/** The R2 backend of one destination, or undefined when its binding is absent. */
export function r2Backend(env: Env, destination: HostedDestination): DestinationBackend | undefined {
  const bucket: R2Bucket | undefined = env[destination.bucket];
  if (bucket === undefined) return undefined;
  const prefix = `report/${destination.name}/`;
  return {
    provider: 'r2',
    async get(key) {
      const object = await bucket.get(`${prefix}${key}`);
      return object === null ? undefined : { body: await object.text(), etag: object.etag };
    },
    async put(key, body, options) {
      const condition = options.condition;
      // R2 conditional puts answer null when the condition fails. Checked in
      // workerd (Miniflare 4): a second `etagDoesNotMatch: '*'` put to a key
      // returns null and keeps the first body, and `etagMatches` with a
      // superseded etag returns null.
      const onlyIf =
        condition === undefined
          ? undefined
          : 'ifAbsent' in condition
            ? { etagDoesNotMatch: '*' }
            : { etagMatches: condition.ifMatch };
      const result = await bucket.put(`${prefix}${key}`, body, {
        httpMetadata: { contentType: options.contentType },
        ...(options.metadata === undefined ? {} : { customMetadata: { ...options.metadata } }),
        ...(onlyIf === undefined ? {} : { onlyIf }),
      });
      return result === null ? undefined : { etag: result.etag };
    },
    async delete(keys) {
      for (let start = 0; start < keys.length; start += 1000) {
        await bucket.delete(keys.slice(start, start + 1000).map((key) => `${prefix}${key}`));
      }
    },
    async list(listPrefix) {
      const keys: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < LIST_PAGES; page += 1) {
        const listed = await bucket.list({
          prefix: `${prefix}${listPrefix}`,
          limit: 1000,
          ...(cursor === undefined ? {} : { cursor }),
        });
        keys.push(...listed.objects.map((object) => object.key.slice(prefix.length)));
        if (!listed.truncated || listed.cursor === undefined) break;
        cursor = listed.cursor;
      }
      return keys;
    },
  };
}

/**
 * Serve a public report when `url` falls under a destination's base URL.
 * Undefined when no destination claims it, so other routes keep answering.
 */
export async function serveReport(
  url: URL,
  env: Env,
  now: Date,
): Promise<{ status: 200; html: string; immutable: boolean } | { status: 404 | 410 } | undefined> {
  const configured = destinationsOf(env);
  if (!configured.ok) return undefined;
  const href = `${url.origin}${url.pathname}`;
  for (const destination of configured.destinations) {
    const policy = policyOf(destination, url.origin);
    if (!href.startsWith(`${policy.baseUrl}/`)) continue;
    const backend = r2Backend(env, destination);
    if (backend === undefined) return { status: 404 };
    const resolved = await resolvePublic(backend, policy, href.slice(policy.baseUrl.length + 1), now.getTime());
    return resolved.ok ? { status: 200, html: resolved.html, immutable: resolved.immutable } : resolved;
  }
  return undefined;
}
