/**
 * `publish()` into a destination: the `PublishStore` port over the shared
 * destination lifecycle, so a durable report goes through the same bounded,
 * verified workflow as a file or a preview link.
 *
 * `put` writes the immutable version, reads it back, then promotes the alias;
 * `publish` reads the version back once more before it issues a receipt. An
 * idempotency key is remembered per caller namespace like the other stores
 * remember it: the same request replays its receipt, a different one conflicts.
 * The Page Spec is kept only when the caller asked for `retainSpec`.
 */

import type { PublishFailureInit } from '../publish-failure.js';
import { StoreRefusal } from '../publish-store-loop.js';
import type {
  PublishArtifact,
  PublishReceipt,
  PublishStore,
  RecalledPublication,
  StoredPublication,
} from '../publish-types.js';
import {
  aliasWith,
  type DestinationAccess,
  entryFor,
  prepare,
  promote,
  readAlias,
  servedRefusal,
  urlsOf,
  visibilityRefusal,
  writeVersion,
} from './destination.js';
import { keyRecordOf, keysOf, versionOf } from './destination-path.js';
import type { DestinationReceipt } from './destination-types.js';

export interface DestinationStoreOptions extends DestinationAccess {
  /** The logical path, such as `ai/2026-10-19`. */
  path: string;
}

interface KeyRecord {
  state: 'pending' | 'committed';
  fingerprint: string;
  receipt?: PublishReceipt;
  stored?: StoredPublication;
}

/**
 * A publish store for one destination path. The path and the caller's access
 * are checked when the store is made, so a refused target writes nothing.
 */
export async function createDestinationStore(
  options: DestinationStoreOptions,
): Promise<{ ok: true; store: PublishStore } | { ok: false; failure: PublishFailureInit }> {
  const prepared = await prepare(options, options.path);
  if (!prepared.ok) return prepared;
  const { backend, policy, subject } = options;
  const { root, namespace, path } = prepared.value;
  const clock = options.clock ?? Date.now;
  const keys = keysOf(root);
  const recordKey = (key: string) => keyRecordOf(namespace, subject, key);

  async function readKeyRecord(key: string): Promise<KeyRecord | undefined> {
    const object = await backend.get(await recordKey(key));
    return object === undefined ? undefined : (JSON.parse(object.body) as KeyRecord);
  }
  async function writeKeyRecord(key: string, record: KeyRecord): Promise<void> {
    await backend.put(await recordKey(key), JSON.stringify(record), {
      contentType: 'application/json',
    });
  }

  const store: PublishStore = {
    shares: false,
    publics: true,
    remembers: true,
    scope: `destination:${policy.name}:${root}`,

    async recall(key): Promise<RecalledPublication | undefined> {
      const record = await readKeyRecord(key);
      if (record === undefined) return undefined;
      if (record.state === 'committed' && record.receipt && record.stored) {
        return {
          state: 'committed',
          fingerprint: record.fingerprint,
          receipt: record.receipt,
          stored: record.stored,
        };
      }
      return { state: 'pending', fingerprint: record.fingerprint };
    },

    async check(artifact: PublishArtifact): Promise<PublishFailureInit | undefined> {
      if (artifact.visibility === 'share') {
        return {
          code: 'BAD_REQUEST',
          message:
            'a destination publishes private or public reports; share links are not destinations',
        };
      }
      const refusal = visibilityRefusal(policy, artifact.visibility);
      if (refusal !== undefined) return refusal;
      let current: Awaited<ReturnType<typeof readAlias>>;
      try {
        current = await readAlias(backend, root);
      } catch {
        return { code: 'STORAGE_UNAVAILABLE', message: 'the destination alias could not be read' };
      }
      if (current !== undefined && current.record.owner !== subject) {
        return {
          code: 'DESTINATION_FORBIDDEN',
          message: 'this path belongs to another owner; nothing was written',
        };
      }
      // A private publish onto this caller's own alias only removes the
      // store's own served files, so files it did not write do not block it.
      return servedRefusal(
        backend,
        root,
        current !== undefined && artifact.visibility === 'private',
      );
    },

    async put(artifact: PublishArtifact): Promise<StoredPublication> {
      const visibility = artifact.visibility === 'public' ? 'public' : 'private';
      const version = versionOf(artifact.artifactHash);
      const now = clock();
      if (artifact.idempotencyKey !== undefined) {
        await writeKeyRecord(artifact.idempotencyKey, {
          state: 'pending',
          fingerprint: artifact.fingerprint,
        });
      }
      if (artifact.retainSpec) {
        await backend.put(keys.spec(version), `${JSON.stringify(artifact.spec, null, 2)}\n`, {
          contentType: 'application/json',
        });
      }
      const written = await writeVersion(
        backend,
        root,
        version,
        artifact.html,
        artifact.artifactHash,
        {
          owner: subject,
          artifactHash: artifact.artifactHash,
          createdAt: new Date(now).toISOString(),
        },
      );
      if (typeof written !== 'string') throw new StoreRefusal('verify', written);
      const entry = entryFor(policy, version, artifact.artifactHash, now, artifact.retainSpec);
      const promoted = await promote(options, root, (current) => {
        if (
          current?.version === version &&
          current.visibility === visibility &&
          current.history[0]?.spec === entry.spec
        ) {
          return undefined;
        }
        // An unchanged version keeps its first publish time and expiry.
        const kept = current?.history.find((item) => item.version === version);
        return aliasWith(
          options,
          current,
          kept === undefined ? entry : { ...kept, ...(entry.spec ? { spec: true } : {}) },
          visibility,
          now,
        );
      });
      if (!promoted.ok) {
        // Retrying cannot change a refused owner, and a failed mirror means the
        // alias already moved: neither is reported as "nothing was stored".
        const final =
          promoted.failure.code === 'DESTINATION_FORBIDDEN' ||
          promoted.failure.code === 'STORE_MISMATCH' ||
          promoted.failure.code === 'MIRROR_FAILED' ||
          promoted.failure.retryable === false;
        throw new StoreRefusal('store', promoted.failure, final);
      }
      const { record, previous } = promoted.value;
      const current = record.history[0];
      const urls = urlsOf(policy, root, version);
      const destination: DestinationReceipt = {
        ...urls,
        version,
        path,
        store: { provider: backend.provider, destination: policy.name },
        retentionPolicy: {
          ...policy.retention,
          ...(current?.expiresAt === undefined ? {} : { expiresAt: current.expiresAt }),
        },
        ...(previous !== undefined && previous.version !== version
          ? { previousVersion: previous.version }
          : {}),
      };
      return {
        location: keys.page(version),
        url: urls.canonicalUrl,
        shared: visibility === 'public',
        ...(artifact.retainSpec ? { specLocation: keys.spec(version) } : {}),
        ...(written === 'reused' && previous?.version === version ? { reused: true } : {}),
        destination,
      };
    },

    async read(stored): Promise<string | undefined> {
      // Only this path's own versions are ever read back.
      if (!stored.location.startsWith(keys.versions)) return undefined;
      return (await backend.get(stored.location))?.body;
    },

    async commit(artifact, stored, receipt): Promise<void> {
      if (artifact.idempotencyKey === undefined) return;
      await writeKeyRecord(artifact.idempotencyKey, {
        state: 'committed',
        fingerprint: artifact.fingerprint,
        receipt,
        stored,
      });
    },
  };
  return { ok: true, store };
}
