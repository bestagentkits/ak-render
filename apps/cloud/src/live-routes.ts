/**
 * The hosted live-preview routes.
 *
 *   POST /v1/live                       start (render scope). `live: false` or a saved
 *                                         opt-out answers without allocating anything.
 *   GET  /v1/live/preferences           the caller's saved live/motion opt-outs
 *   PUT  /v1/live/preferences           merge them ({ live?, motion? }; omitted keeps, null clears)
 *   POST /v1/live/:id/update            commit JSON Patch ops at baseRevision
 *   GET  /v1/live/:id/snapshot          with a bearer: the writer snapshot, spec included
 *   POST /v1/live/:id/finish            compile, store privately, read back, receipt
 *   POST /v1/live/:id/cancel            end the session, revoke viewers
 *   POST /v1/live/:id/disable           stop live publication; finish still works
 *   GET  /v1/live/:id                   the preview shell (viewer token in the fragment)
 *   POST /v1/live/:id/access            exchange the token (x-live-viewer header) for an
 *                                         HttpOnly, SameSite=Strict cookie on /v1/live/:id
 *   GET  /v1/live/:id/events            SSE, Last-Event-ID resume, snapshot fallback
 *   GET  /v1/live/:id/snapshot          viewer snapshot metadata, never the spec
 *   GET  /v1/live/:id/frame             the compiled page of the current revision, sandboxed
 *   PUT  /v1/live/:id/media/<path>      hosted media (opt-in, LIVE_MEDIA): store one file the
 *                                         current revision references (live-media-store.ts)
 *   GET  /v1/live/:id/m/<assetKey>/<path>
 *                                       the preview frame's read of an uploaded file, and
 *                                         /m/<assetKey>/frame, the frame under that asset base
 *   POST /v1/live/:id/jobs              hosted media jobs (opt-in, LIVE_MEDIA): start a probe,
 *   GET  /v1/live/:id/jobs[/<jobId>]      thumbnail or transcode job, list or read them, and
 *   POST /v1/live/:id/jobs/<jobId>/cancel cancel one (live-media-jobs.ts)
 *
 * Writers authenticate with the same bearer and `render` scope as every other
 * write; viewers with a signed, revocable, per-session viewer token that is
 * never a writer credential, sent as the cookie (or the header), never in a
 * URL. Each owner holds at most `LIVE_LIMITS.sessionsPerOwner` open sessions,
 * counted by one `LiveOwnerObject` per owner. Writes count against the `render` (start,
 * finish) and `validate` (everything else) limits per subject; viewer reads
 * against `anon-ip` per client IP, with hosted media reads under their own
 * `live-media:<ip>` key. Nothing here logs a spec, page or token.
 */

import { isLiveFailure, LIVE_ERROR_STATUS, liveFailure } from '../../../src/live/live-contract.js';
import {
  parseSavedPreferences,
  resolveLivePreferences,
  type SavedLivePreferences,
} from '../../../src/live/live-preferences.js';
import { LIVE_DECLINED_NEXT, newSessionId, parseStartInput } from '../../../src/live/live-registry.js';
import { jsonResponse, SESSION_ID_PATTERN, shellResponse } from '../../../src/live/live-viewer-http.js';
import { sha256Hex } from '../../../src/hash.js';
import type { Principal } from './auth.js';
import type { DurableObjectNamespace, Env } from './bindings.js';
import { checkRequestBytes, MIN_SIGNING_KEY_LENGTH, type RateLimitKey } from './config.js';
import type { LiveInternalBody } from './live-session-object.js';
import { HOSTED_MEDIA_LIMITS } from './live-media-probe.js';
import { checkRateLimit, clientIp } from './rate-limit.js';

export const LIVE_PREFIX = '/v1/live';
const WRITER_OPS = new Set(['update', 'finish', 'cancel', 'disable']);

/** Saved preferences live beside the pages, keyed by a digest of the subject. */
async function preferenceKey(subject: string): Promise<string> {
  return `live-preferences/${await sha256Hex(`live-preferences\u0000${subject}`)}.json`;
}

/** A caller's saved opt-outs; a missing or unreadable record means none saved. */
async function readSaved(env: Env, subject: string): Promise<SavedLivePreferences> {
  const stored = await env.RENDER_SHARES.get(await preferenceKey(subject));
  if (stored === null) return {};
  try {
    const parsed = parseSavedPreferences(JSON.parse(await stored.text()));
    return parsed.ok ? parsed.saved : {};
  } catch {
    return {};
  }
}

/** The deployment can run live sessions: both object bindings and a real signing key. */
export function liveAvailable(
  env: Env,
): env is Env & { LIVE_SESSIONS: DurableObjectNamespace; LIVE_OWNERS: DurableObjectNamespace; LIVE_SIGNING_KEY: string } {
  return (
    env.LIVE_SESSIONS !== undefined &&
    env.LIVE_OWNERS !== undefined &&
    (env.LIVE_SIGNING_KEY ?? '').length >= MIN_SIGNING_KEY_LENGTH
  );
}

const unavailable = () =>
  jsonResponse(LIVE_ERROR_STATUS.LIVE_UNAVAILABLE, liveFailure('LIVE_UNAVAILABLE', 'live preview is not enabled on this deployment; use render or publish'));

function failed(value: ReturnType<typeof liveFailure>): Response {
  return jsonResponse(LIVE_ERROR_STATUS[value.code], value);
}

async function limited(env: Env, route: RateLimitKey, key: string): Promise<Response | undefined> {
  const outcome = await checkRateLimit(env, route, key);
  if (outcome.ok) return undefined;
  return outcome.reason === 'limited'
    ? jsonResponse(429, liveFailure('LIVE_RATE_LIMITED', `too many live requests; wait and retry`), { 'retry-after': '60' })
    : jsonResponse(503, liveFailure('LIVE_UNAVAILABLE', 'the rate limiter is unavailable, so the call was refused'));
}

async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const text = await request.text();
  if (checkRequestBytes(new TextEncoder().encode(text).length) !== undefined) {
    return { ok: false, response: failed(liveFailure('LIVE_BAD_REQUEST', 'the request body exceeds the request-bytes budget')) };
  }
  if (text.trim() === '') return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, response: failed(liveFailure('LIVE_BAD_REQUEST', 'the body must be JSON')) };
  }
}

function forward(env: Env & { LIVE_SESSIONS: DurableObjectNamespace }, id: string, op: string, body: LiveInternalBody): Promise<Response> {
  const stub = env.LIVE_SESSIONS.get(env.LIVE_SESSIONS.idFromName(id));
  return stub.fetch(
    new Request(`https://live.internal/internal/${op}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

/**
 * An idempotent start lands on one object everywhere: the id is an HMAC of
 * the subject and key, so another caller's identical key never collides.
 */
async function sessionIdFor(secret: string, subject: string, key: string | undefined): Promise<string> {
  if (key === undefined) return newSessionId();
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', material, new TextEncoder().encode(`live-start\u0000${subject}\u0000${key}`)));
  let binary = '';
  for (const byte of mac.slice(0, 17)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '').slice(0, 22);
}

export interface LiveRouteDeps {
  /** Authenticate the bearer for the `render` scope, or answer the failure response. */
  requireWriter: () => Promise<{ ok: true; principal: Principal } | { ok: false; response: Response }>;
}

/** Answer any request under /v1/live. */
export async function handleLive(request: Request, env: Env, deps: LiveRouteDeps): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const rest = url.pathname.slice(LIVE_PREFIX.length).replace(/\/$/u, '');
  const origin = url.origin;

  if (rest === '/preferences') {
    if (method !== 'GET' && method !== 'PUT') return failed(liveFailure('LIVE_BAD_REQUEST', 'use GET or PUT'));
    const writer = await deps.requireWriter();
    if (!writer.ok) return writer.response;
    const limit = await limited(env, 'validate', writer.principal.subject);
    if (limit !== undefined) return limit;
    const key = await preferenceKey(writer.principal.subject);
    if (method === 'GET') {
      const value = await readSaved(env, writer.principal.subject);
      return jsonResponse(200, { saved: value, effective: resolveLivePreferences({ saved: value }) });
    }
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const parsed = parseSavedPreferences(body.value);
    if (!parsed.ok) return failed(liveFailure('LIVE_BAD_REQUEST', parsed.message));
    // A merge: an omitted field keeps its saved value, null clears it.
    const merged: SavedLivePreferences = { ...(await readSaved(env, writer.principal.subject)) };
    for (const field of ['live', 'motion'] as const) {
      const sent = (body.value as Record<string, unknown>)[field];
      if (sent === null) delete merged[field];
      else if (typeof sent === 'boolean') merged[field] = sent;
    }
    parsed.saved = merged;
    await env.RENDER_SHARES.put(key, JSON.stringify(parsed.saved), {
      customMetadata: { owner: writer.principal.subject },
      httpMetadata: { contentType: 'application/json' },
    });
    return jsonResponse(200, { saved: parsed.saved, effective: resolveLivePreferences({ saved: parsed.saved }) });
  }

  if (rest === '') {
    if (method !== 'POST') return failed(liveFailure('LIVE_BAD_REQUEST', 'start with POST /v1/live'));
    const writer = await deps.requireWriter();
    if (!writer.ok) return writer.response;
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const input = parseStartInput(body.value);
    if (isLiveFailure(input)) return failed(input);
    const subject = writer.principal.subject;
    const effective = resolveLivePreferences({
      saved: await readSaved(env, subject),
      requested: {
        ...(input.live === undefined ? {} : { live: input.live }),
        ...(input.motion === undefined ? {} : { motion: input.motion }),
      },
    });
    // An opt-out allocates nothing and hands out no URL: the ordinary path applies.
    if (!effective.live.enabled) {
      return jsonResponse(200, { live: false, source: effective.live.source, next: LIVE_DECLINED_NEXT });
    }
    if (!liveAvailable(env)) return unavailable();
    const limit = await limited(env, 'render', subject);
    if (limit !== undefined) return limit;
    const sessionId = await sessionIdFor(env.LIVE_SIGNING_KEY, subject, input.idempotencyKey);
    return forward(env, sessionId, 'start', {
      owner: subject,
      origin,
      sessionId,
      start: body.value,
      motion: effective.motion.enabled,
    });
  }

  const jobs = /^\/([^/]+)\/jobs(?:\/([^/]+)(?:\/(cancel))?)?$/u.exec(rest);
  if (jobs !== null) return handleJobs(request, env, deps, jobs[1] ?? '', jobs[2], jobs[3] !== undefined);

  const media = /^\/([^/]+)\/(media|m)\/(.+)$/u.exec(rest);
  if (media !== null) return handleMedia(request, env, deps, media[1] ?? '', media[2] ?? '', media[3] ?? '');

  const match = /^\/([^/]+)(?:\/(events|snapshot|frame|patch|access|update|finish|cancel|disable))?$/u.exec(rest);
  if (match === null || !SESSION_ID_PATTERN.test(match[1] ?? '')) {
    return failed(liveFailure('LIVE_NOT_FOUND', 'no such route'));
  }
  const sessionId = match[1] ?? '';
  const op = match[2] ?? '';
  const writerSnapshot = op === 'snapshot' && request.headers.has('authorization');

  if (WRITER_OPS.has(op) || writerSnapshot) {
    if ((op === 'snapshot' ? 'GET' : 'POST') !== method) {
      return failed(liveFailure('LIVE_BAD_REQUEST', `${op} uses ${op === 'snapshot' ? 'GET' : 'POST'}`));
    }
    const writer = await deps.requireWriter();
    if (!writer.ok) return writer.response;
    if (!liveAvailable(env)) return unavailable();
    const limit = await limited(env, op === 'finish' ? 'render' : 'validate', writer.principal.subject);
    if (limit !== undefined) return limit;
    const internal: LiveInternalBody = { owner: writer.principal.subject, origin };
    if (op === 'update') {
      const body = await readJson(request);
      if (!body.ok) return body.response;
      internal.update = { ...(body.value as Record<string, unknown>), sessionId };
    }
    if (op === 'snapshot') {
      const revision = url.searchParams.get('revision');
      if (revision !== null) internal.revision = Number(revision);
    }
    return forward(env, sessionId, op, internal);
  }

  // Viewer routes: the shell is static, everything else is checked by the object.
  const viewerMethod = op === 'access' ? method === 'POST' : method === 'GET' || method === 'HEAD';
  if (!viewerMethod) {
    return failed(liveFailure('LIVE_BAD_REQUEST', op === 'access' ? 'access uses POST' : 'viewer routes are GET only'));
  }
  if (!liveAvailable(env)) return unavailable();
  const limit = await limited(env, 'anon-ip', `live:${clientIp(request)}`);
  if (limit !== undefined) return limit;
  if (op === '') return shellResponse();
  const stub = env.LIVE_SESSIONS.get(env.LIVE_SESSIONS.idFromName(sessionId));
  return stub.fetch(request);
}

/**
 * Hosted media job routes: writer calls (bearer, `render` scope, the
 * session's owner, checked by the object). Starting a job counts against the
 * `render` limit, reading or cancelling one against `validate`.
 */
async function handleJobs(
  request: Request,
  env: Env,
  deps: LiveRouteDeps,
  sessionId: string,
  jobId: string | undefined,
  cancel: boolean,
): Promise<Response> {
  if (!SESSION_ID_PATTERN.test(sessionId) || (jobId !== undefined && !/^[0-9a-f-]{36}$/u.test(jobId))) {
    return failed(liveFailure('LIVE_NOT_FOUND', 'no such route'));
  }
  const method = request.method.toUpperCase();
  const start = jobId === undefined && method === 'POST';
  const allowed = jobId === undefined ? ['POST', 'GET'] : cancel ? ['POST'] : ['GET'];
  if (!allowed.includes(method)) {
    return failed(liveFailure('LIVE_BAD_REQUEST', `this jobs route takes ${allowed.join(' or ')}`));
  }
  const writer = await deps.requireWriter();
  if (!writer.ok) return writer.response;
  if (!liveAvailable(env)) return unavailable();
  if (env.LIVE_MEDIA === undefined) {
    return failed(liveFailure('LIVE_UNAVAILABLE', 'hosted media is not enabled on this deployment'));
  }
  const limit = await limited(env, start ? 'render' : 'validate', writer.principal.subject);
  if (limit !== undefined) return limit;
  const internal: LiveInternalBody = { owner: writer.principal.subject };
  if (start) {
    const body = await readJson(request);
    if (!body.ok) return body.response;
    internal.job = body.value;
  }
  if (jobId !== undefined) internal.jobId = jobId;
  return forward(env, sessionId, start ? 'jobs' : cancel ? 'job-cancel' : 'job', internal);
}

/**
 * Hosted media routes. An upload is a writer call: bearer, `render` scope and
 * limit, the session's owner (checked by the object), forwarded with the body
 * unread after a length check. A read is a viewer call: the request goes to
 * the object unchanged, where the asset key is checked against the viewer
 * epoch.
 */
async function handleMedia(
  request: Request,
  env: Env,
  deps: LiveRouteDeps,
  sessionId: string,
  kind: string,
  path: string,
): Promise<Response> {
  if (!SESSION_ID_PATTERN.test(sessionId)) return failed(liveFailure('LIVE_NOT_FOUND', 'no such route'));
  const method = request.method.toUpperCase();
  if (kind === 'm') {
    if (method !== 'GET' && method !== 'HEAD') return failed(liveFailure('LIVE_BAD_REQUEST', 'viewer routes are GET only'));
    if (!liveAvailable(env)) return unavailable();
    // Its own key on the per-IP binding: a page full of images, or a video
    // seeking with Range requests, must not use up the quota the viewer's
    // event stream needs to reconnect.
    const limit = await limited(env, 'anon-ip', `live-media:${clientIp(request)}`);
    if (limit !== undefined) return limit;
    return env.LIVE_SESSIONS.get(env.LIVE_SESSIONS.idFromName(sessionId)).fetch(request);
  }
  if (method !== 'PUT') return failed(liveFailure('LIVE_BAD_REQUEST', 'upload a file with PUT'));
  const writer = await deps.requireWriter();
  if (!writer.ok) return writer.response;
  if (!liveAvailable(env)) return unavailable();
  if (env.LIVE_MEDIA === undefined) {
    return failed(liveFailure('LIVE_UNAVAILABLE', 'hosted media is not enabled on this deployment; reference remote files under policy.network instead'));
  }
  const limit = await limited(env, 'render', writer.principal.subject);
  if (limit !== undefined) return limit;
  const length = request.headers.get('content-length');
  if (length === null || !/^\d{1,12}$/u.test(length)) {
    return jsonResponse(411, liveFailure('LIVE_BAD_REQUEST', 'send the file with a content-length header'));
  }
  // The largest budget any type has: the object applies the per-type one.
  if (Number(length) > HOSTED_MEDIA_LIMITS.mediaBytes) {
    return jsonResponse(413, liveFailure('LIVE_LIMIT', `the file is larger than the hosted preview takes (${HOSTED_MEDIA_LIMITS.mediaBytes} bytes)`));
  }
  const stub = env.LIVE_SESSIONS.get(env.LIVE_SESSIONS.idFromName(sessionId));
  return stub.fetch(
    new Request('https://live.internal/internal/media', {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': length,
        'x-live-owner': writer.principal.subject,
        'x-live-path': path,
      },
      body: request.body,
      // Node's fetch needs this for a streamed body; the Workers runtime ignores it.
      duplex: 'half',
    } as RequestInit),
  );
}
