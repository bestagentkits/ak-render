/**
 * The hosted live media adapter (#304): private R2 objects per session, read
 * by the session's own preview frame under its asset base.
 *
 *   PUT <base>/media/<path>        writer (bearer, render scope, the session's owner):
 *                                  store one file the current revision references
 *   GET <base>/m/<assetKey>/<path> the preview frame: the shared viewer route
 *                                  (`handleViewerRoute`) with the reader below
 *
 * Scope. An object key is `live-media/<sessionId>/<digest of the path>.<nonce>`;
 * the session id is the Durable Object's own name, so one session's object can
 * never answer another's read. Every upload writes a new key, and the index
 * points the path at it only once the put succeeded, so a replacement never
 * touches the file a viewer is reading until the new one is there. An upload is accepted only from the session's
 * owner, only while the session is active, only for a path the current
 * revision references, only for a type on `HOSTED_MEDIA_EXTENSIONS` whose
 * first bytes match its extension and whose pixel size or duration the probe
 * can read within the budgets (`live-media-probe.ts`), and only within the
 * per-session byte and file budgets.
 *
 * Reads. The asset key in the frame's URL is an HMAC of the session and its
 * viewer epoch (`liveAssetKey`), checked in constant time by the viewer
 * route, so `disable`, `cancel` and expiry revoke it with the viewer token;
 * the session lives at most `LIVE_LIMITS.ttlSeconds`, so no read URL outlives
 * that. The viewer route also re-checks the reference, the type, the first
 * bytes and the budget on every read, and answers with `no-store`, `nosniff`
 * and a sandboxing CSP.
 *
 * Lifetime. The session's file index (with the key being written as
 * `pending`) is stored before an object is put, so an object never exists
 * without an index that names its prefix. When viewers
 * lose access (cancel, disable, expiry) or the grace period after a finished
 * session ends, every object under the session's prefix is deleted. A
 * bucket lifecycle rule (`r2-live-media-lifecycle.json`) is the backstop.
 *
 * Nothing here logs a path, a body or a key.
 */

import { liveAssetType, normalizeAssetPath, type LiveAssetReader } from '../../../src/live/live-media.js';
import { sha256Hex } from '../../../src/hash.js';
import type { LiveMediaBucket } from './bindings.js';
import {
  HOSTED_MEDIA_EXTENSIONS,
  HOSTED_MEDIA_LIMITS,
  hostedByteBudget,
  probeHostedMedia,
  type HostedMediaProbe,
} from './live-media-probe.js';

/** Durable Object storage key of a session's file index. */
export const MEDIA_INDEX_KEY = 'media-files';

/** One stored file: its size and the object key that holds it now. */
export interface MediaFile {
  bytes: number;
  key: string;
}

/** The session's stored files, by path digest, and the key an upload is writing, if any. */
export interface MediaIndex {
  files: Record<string, MediaFile>;
  pending?: string;
}

export const mediaPrefix = (sessionId: string): string => `live-media/${sessionId}/`;

/** The path is hashed so no author path appears in a storage key. */
export async function pathDigest(path: string): Promise<string> {
  return sha256Hex(`live-media\u0000${path}`);
}

/**
 * Reads a session's uploaded files for the viewer route. Only a path whose
 * digest is in the session's index reaches the bucket.
 */
export function hostedMediaReader(
  bucket: LiveMediaBucket,
  sessionId: string,
  index: () => MediaIndex | undefined,
): LiveAssetReader {
  return async (path) => {
    const file = index()?.files[await pathDigest(path)];
    if (file === undefined || !file.key.startsWith(mediaPrefix(sessionId))) return undefined;
    const key = file.key;
    const meta = await bucket.head(key);
    if (meta === null || meta.size === 0) return undefined;
    const first = await bucket.get(key, { range: { offset: 0, length: Math.min(512, meta.size) } });
    if (first === null) return undefined;
    const head = new Uint8Array(await first.arrayBuffer());
    return {
      size: meta.size,
      head,
      stream(start, end) {
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (reader === undefined) {
              const object = await bucket.get(key, { range: { offset: start, length: end - start + 1 } });
              if (object === null) {
                controller.error(new Error('the file is gone'));
                return;
              }
              reader = object.body.getReader();
            }
            const chunk = await reader.read();
            if (chunk.done) controller.close();
            else controller.enqueue(chunk.value);
          },
          cancel(reason) {
            return reader?.cancel(reason);
          },
        });
      },
    };
  };
}

/** Delete every object under the session's prefix, page by page. */
export async function purgeHostedMedia(bucket: LiveMediaBucket, sessionId: string): Promise<void> {
  const prefix = mediaPrefix(sessionId);
  for (let pages = 0; pages < 100; pages += 1) {
    const listing = await bucket.list({ prefix, limit: 1000 });
    const keys = listing.objects.map((object) => object.key).filter((key) => key.startsWith(prefix));
    if (keys.length > 0) await bucket.delete(keys);
    if (!listing.truncated || keys.length === 0) return;
  }
}

/** A fresh suffix per upload, so no two uploads of one path share an object key. */
function uploadNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Why a body was not read: its length disagreed, it was too slow, or the sender went away. */
export type BodyReadFailure = 'length' | 'timeout' | 'aborted';

/**
 * Read an upload body into one buffer of the declared length, and stop as soon
 * as it runs past that length: a body is never held beyond what the checks
 * before it allowed. A body that is longer or shorter than declared, that has
 * not ended within `deadlineMs`, or whose stream fails (the client went away)
 * is a failure, and the stream is cancelled so its buffer can go.
 */
export async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  declared: number,
  deadlineMs: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: BodyReadFailure }> {
  if (body === null) return declared === 0 ? { ok: true, bytes: new Uint8Array(0) } : { ok: false, reason: 'length' };
  const reader = body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), deadlineMs);
  });
  const fail = async (reason: BodyReadFailure) => {
    await reader.cancel().catch(() => undefined);
    return { ok: false as const, reason };
  };
  try {
    const bytes = new Uint8Array(declared);
    let received = 0;
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array> | 'timeout';
      try {
        chunk = await Promise.race([reader.read(), expired]);
      } catch {
        return await fail('aborted');
      }
      if (chunk === 'timeout') return await fail('timeout');
      if (chunk.done) break;
      if (received + chunk.value.byteLength > declared) return await fail('length');
      bytes.set(chunk.value, received);
      received += chunk.value.byteLength;
    }
    return received === declared ? { ok: true, bytes } : { ok: false, reason: 'length' };
  } finally {
    clearTimeout(timer);
  }
}

export type UploadRefusal = { ok: false; status: number; code: string; message: string };

export interface UploadPlan {
  ok: true;
  path: string;
  digest: string;
  key: string;
  contentType: string;
  probe: HostedMediaProbe;
}

const refuse = (status: number, code: string, message: string): UploadRefusal => ({ ok: false, status, code, message });

/** The checks that need only the header path and declared length, before any byte is read. */
export function checkUploadTarget(
  rawPath: string,
  referenced: ReadonlySet<string>,
  declaredLength: number | undefined,
): { ok: true; path: string; budget: number } | UploadRefusal {
  let path: string | undefined;
  try {
    path = normalizeAssetPath(rawPath);
  } catch {
    path = undefined;
  }
  if (path === undefined) {
    return refuse(400, 'LIVE_BAD_REQUEST', 'the media path must be a relative path inside the page, as the spec writes it');
  }
  if (!referenced.has(path)) {
    return refuse(
      400,
      'LIVE_BAD_REQUEST',
      'the current revision does not reference this path; commit the block that names it first',
    );
  }
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  const type = liveAssetType(path);
  if (type === undefined || !HOSTED_MEDIA_EXTENSIONS.has(extension)) {
    return refuse(
      415,
      'LIVE_BAD_REQUEST',
      `the hosted preview takes only ${[...HOSTED_MEDIA_EXTENSIONS].join(', ')} files`,
    );
  }
  const budget = hostedByteBudget(type);
  if (declaredLength === undefined) {
    return refuse(411, 'LIVE_BAD_REQUEST', 'send the file with a content-length header');
  }
  if (declaredLength > budget) {
    return refuse(413, 'LIVE_LIMIT', `the file is larger than the hosted preview takes (${budget} bytes)`);
  }
  return { ok: true, path, budget };
}

/**
 * The per-session file and byte budgets with one file of `size` bytes stored
 * under `digest` (replacing any earlier file of the same path). Synchronous,
 * so the Durable Object can re-check it right before it reserves the space.
 */
export function overSessionBudget(index: MediaIndex, digest: string, size: number): UploadRefusal | undefined {
  const previous = index.files[digest]?.bytes;
  const files = Object.keys(index.files).length + (previous === undefined ? 1 : 0);
  const total = Object.values(index.files).reduce((sum, file) => sum + file.bytes, 0) - (previous ?? 0) + size;
  if (files > HOSTED_MEDIA_LIMITS.sessionFiles) {
    return refuse(413, 'LIVE_LIMIT', `a session holds at most ${HOSTED_MEDIA_LIMITS.sessionFiles} files`);
  }
  if (total > HOSTED_MEDIA_LIMITS.sessionBytes) {
    return refuse(413, 'LIVE_LIMIT', `a session holds at most ${HOSTED_MEDIA_LIMITS.sessionBytes} bytes of files`);
  }
  return undefined;
}

/** Check the bytes of one upload: length, first bytes, probe, and the session budgets. */
export async function planUpload(
  sessionId: string,
  path: string,
  budget: number,
  bytes: Uint8Array,
  index: MediaIndex,
): Promise<UploadPlan | UploadRefusal> {
  if (bytes.byteLength === 0) return refuse(400, 'LIVE_BAD_REQUEST', 'the file is empty');
  if (bytes.byteLength > budget) {
    return refuse(413, 'LIVE_LIMIT', `the file is larger than the hosted preview takes (${budget} bytes)`);
  }
  const type = liveAssetType(path);
  if (type === undefined || !type.sniff(bytes.subarray(0, 512))) {
    return refuse(415, 'LIVE_BAD_REQUEST', 'the file does not match the type its extension names');
  }
  const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  const probe = probeHostedMedia(extension, bytes);
  if (!probe.ok) return refuse(probe.status, probe.status === 413 ? 'LIVE_LIMIT' : 'LIVE_BAD_REQUEST', probe.message);
  const digest = await pathDigest(path);
  const over = overSessionBudget(index, digest, bytes.byteLength);
  if (over !== undefined) return over;
  return {
    ok: true,
    path,
    digest,
    key: `${mediaPrefix(sessionId)}${digest}.${uploadNonce()}`,
    contentType: type.contentType,
    probe: probe.probe,
  };
}
