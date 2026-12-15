/**
 * The hosted store for `publish`: private R2, through the same `createShare`
 * and `createArtifact` paths `render` uses, plus an idempotency record.
 *
 * The record lives beside the pages, at `<kind>/publish-<digest>.json`, where
 * the digest is the SHA-256 of the caller's subject and key, so one caller's
 * key can never find another's record. It carries the page's owner and expiry
 * in its metadata, so the hourly sweep and the bucket lifecycle rules delete it
 * with the page, and its id never matches the preview routes' UUID pattern, so
 * it is never served.
 *
 * A record is written `pending` with the page's id before the page, and
 * `committed` with the receipt only after the page was read back and matched.
 * A retry under the same key therefore rewrites the same page instead of
 * leaving a second one, and a replay returns the first receipt unchanged. The
 * id itself is an HMAC of the caller, key and request fingerprint under the
 * Worker's signing secret (`keyedId`), so concurrent first calls of the same
 * request still land on one object, while a different request under the same
 * key always lands on an object of its own: no URL handed out in a receipt is
 * ever rewritten with other bytes. A share link stays unguessable.
 */

import { sha256Hex } from '../../../src/hash.js';
import type {
  PublishArtifact,
  PublishReceipt,
  PublishStore,
  RecalledPublication,
  StoredPublication,
} from '../../../src/publish/publish-types.js';
import { VERSION } from '../../../src/version.js';
import type { Principal } from './auth.js';
import type { Env } from './bindings.js';
import { ARTIFACT_TTL_SECONDS, retentionDays } from './config.js';
import { keyedId } from './download.js';
import { retainedSpec } from './render.js';
import { createArtifact, createShare, isExpired, keyOf, type StoredKind } from './share.js';

interface PublishRecord {
  state: 'pending' | 'committed';
  fingerprint: string;
  kind: StoredKind;
  id: string;
  receipt?: PublishReceipt;
  stored?: StoredPublication;
}

const KINDS: readonly StoredKind[] = ['share', 'artifact'];

/** Where the spec of a page published with `retainSpec` can be fetched. */
export const RETAINED_SPEC_LOCATION = 'artifact-export:spec';

function lifetimeMs(env: Env, kind: StoredKind): number {
  return kind === 'share'
    ? retentionDays(env) * 24 * 60 * 60 * 1000
    : ARTIFACT_TTL_SECONDS * 1000;
}

export interface R2PublishStoreOptions {
  env: Env;
  principal: Principal;
  now: Date;
  /** The origin artifact URLs are built against. */
  origin: string;
}

export function createR2PublishStore(options: R2PublishStoreOptions): PublishStore {
  const { env, principal, now, origin } = options;
  const bucket = env.RENDER_SHARES;
  const recordKey = async (kind: StoredKind, key: string) =>
    keyOf(kind, `publish-${await sha256Hex(`${principal.subject}\n${key}`)}.json`);

  async function readRecord(kind: StoredKind, key: string): Promise<PublishRecord | undefined> {
    const object = await bucket.get(await recordKey(kind, key));
    if (object === null) return undefined;
    const metadata = object.customMetadata ?? {};
    if (metadata['owner'] !== principal.subject) return undefined;
    if (isExpired(metadata['expiresAt'] ?? '', now)) return undefined;
    return JSON.parse(await object.text()) as PublishRecord;
  }

  async function writeRecord(key: string, record: PublishRecord, expiresAt: string) {
    await bucket.put(await recordKey(record.kind, key), JSON.stringify(record), {
      customMetadata: { owner: principal.subject, createdAt: now.toISOString(), expiresAt },
      httpMetadata: { contentType: 'application/json' },
    });
  }

  return {
    shares: true,
    remembers: true,

    async recall(key): Promise<RecalledPublication | undefined> {
      for (const kind of KINDS) {
        const record = await readRecord(kind, key);
        if (record === undefined) continue;
        if (record.state === 'committed' && record.receipt && record.stored) {
          return {
            state: 'committed',
            fingerprint: record.fingerprint,
            receipt: record.receipt,
            stored: record.stored,
          };
        }
        return { state: 'pending', fingerprint: record.fingerprint };
      }
      return undefined;
    },

    async put(artifact: PublishArtifact): Promise<StoredPublication> {
      const kind: StoredKind = artifact.visibility === 'share' ? 'share' : 'artifact';
      const key = artifact.idempotencyKey;
      const earlier = key === undefined ? undefined : await readRecord(kind, key);
      // Only a retry of the very same request may reuse a location. A record for
      // another fingerprint is a concurrent different request that raced past
      // recall: it keeps its page, and this one gets its own.
      const retried = earlier?.fingerprint === artifact.fingerprint ? earlier.id : undefined;
      // Keyed calls derive the page id from the caller, key and fingerprint, so
      // two concurrent first calls of one request write one object, and two
      // different requests never share one. Without a signing secret the id is
      // random and only sequential retries are deduplicated.
      const label =
        key === undefined
          ? undefined
          : `${kind}\n${principal.subject}\n${artifact.fingerprint}\n${key}`;
      const id =
        retried ??
        (label === undefined ? undefined : await keyedId(env, label)) ??
        crypto.randomUUID();
      if (key !== undefined) {
        const expiresAt = new Date(now.getTime() + lifetimeMs(env, kind)).toISOString();
        await writeRecord(
          key,
          { state: 'pending', fingerprint: artifact.fingerprint, kind, id },
          expiresAt,
        );
      }
      const create = kind === 'share' ? createShare : createArtifact;
      const stored = await create(
        env,
        principal,
        { html: artifact.html, hash: artifact.artifactHash, version: VERSION },
        now,
        { id, ...(artifact.retainSpec ? { spec: retainedSpec(artifact.spec) } : {}) },
      );
      return {
        location: `${kind}/${id}`,
        url: `${origin}${stored.url}`,
        expiresAt: stored.expiresAt,
        shared: kind === 'share',
        ...(artifact.retainSpec ? { specLocation: RETAINED_SPEC_LOCATION } : {}),
      };
    },

    async read(stored): Promise<string | undefined> {
      const [kind, id] = stored.location.split('/');
      if ((kind !== 'share' && kind !== 'artifact') || id === undefined) return undefined;
      const object = await bucket.get(keyOf(kind, id));
      return object === null ? undefined : object.text();
    },

    async commit(artifact, stored, receipt): Promise<void> {
      const key = artifact.idempotencyKey;
      if (key === undefined || stored.expiresAt === undefined) return;
      const [kind, id] = stored.location.split('/') as [StoredKind, string];
      await writeRecord(
        key,
        { state: 'committed', fingerprint: artifact.fingerprint, kind, id, receipt, stored },
        stored.expiresAt,
      );
    },
  };
}
