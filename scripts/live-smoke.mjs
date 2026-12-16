#!/usr/bin/env node
/**
 * End-to-end verification of a deployed live-preview surface (`/v1/live`).
 * It runs against the base URL it is given, normally staging:
 *
 *   pnpm build
 *   BASE_URL=https://<staging host> TOKEN=<bearer> [TOKEN_B=<second tenant bearer>] \
 *     [CHECK_CAPS=1] [JSON=1] node scripts/live-smoke.mjs
 *
 * BASE_URL is required. Only a loopback host or a `*-staging` Worker on
 * workers.dev is accepted unless ALLOW_PRODUCTION=1 is set
 * (`smokeTargetRefusal`), because the run creates sessions, saves and
 * restores a preference, and stores private one-hour artifacts. Every session
 * it starts is finished, disabled or cancelled before it exits, and a saved
 * preference it changes is put back.
 *
 * Checked, each as one `ok` / `FAIL` line:
 * - start needs a bearer; an opt-out (request, then saved) allocates nothing
 *   and hands out no URL; the saved preference is restored afterwards;
 * - start answers a preview URL at revision 0 before any block, and the same
 *   idempotency key replays the same session;
 * - the shell is static, with a strict CSP; the token exchange sets an
 *   HttpOnly, SameSite=Strict, Secure cookie on the session path; a `?t=`
 *   token is refused;
 * - three commits reach an open event stream in order and without content
 *   (commit-to-event latency is measured); `Last-Event-ID` resumes after the
 *   given event and a cursor from the future gets one snapshot frame;
 * - the frame is sandboxed without `allow-same-origin` and its page keeps
 *   `connect-src 'none'`; the patch parts and the viewer snapshot never carry
 *   the spec;
 * - a stale base revision is 409, an invalid patch is 422;
 * - HEAD on the event stream holds no viewer slot, and the per-session viewer
 *   cap answers 429 LIVE_LIMIT;
 * - with TOKEN_B: another tenant can neither write to nor read the session,
 *   and a viewer token opens only its own session;
 * - finish stores a page whose bytes and hash equal a local compile of the
 *   same spec; disable revokes viewers for good while finish still works;
 *   cancel revokes viewers;
 * - with CHECK_CAPS=1: the per-owner session cap answers 429 LIVE_LIMIT one
 *   start past LIVE_LIMITS.sessionsPerOwner (counted from this caller's
 *   currently open sessions, so run it with none open).
 *
 * Tokens are sent only as headers to BASE_URL and are never printed: a failed
 * check logs only safe fields (status, `live`, `source`, `code`), and any
 * `#t=` fragment left in a detail is masked before it is logged. Exits 1
 * when any check fails. `runLiveSmoke` is exported for the unit test that runs
 * it against the in-memory Worker.
 */

import { pathToFileURL } from 'node:url';

const SESSION_CAP = 8;
const STREAM_CAP = 16;
const SECRET_TEXT = 'Live smoke paragraph that must never appear in an event';

/** Loopback hosts a local run may target. */
const LOOPBACK = /^(?:localhost|[a-z0-9-]+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/u;
/** A staging Worker on workers.dev: `<name>-staging.<account>.workers.dev`. */
const STAGING_WORKER = /^[a-z0-9-]+-staging\.[a-z0-9-]+\.workers\.dev$/u;

/**
 * Why the smoke run must not target `baseUrl`, or undefined when it may.
 * Without `allowProduction` only loopback and a `*-staging` Worker on
 * workers.dev pass: anything else (the production host, with or without a
 * trailing dot, or the production Worker's own workers.dev address) is refused.
 *
 * @param {string} baseUrl
 * @param {boolean} allowProduction
 * @returns {string | undefined}
 */
export function smokeTargetRefusal(baseUrl, allowProduction) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return 'BASE_URL is not a URL';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'BASE_URL must be http(s)';
  if (allowProduction) return undefined;
  // A trailing dot names the same host (`render.agentkit.best.`).
  const host = url.hostname.toLowerCase().replace(/\.+$/u, '');
  if (LOOPBACK.test(host) || STAGING_WORKER.test(host)) return undefined;
  return `BASE_URL host ${host} is not loopback or a *-staging workers.dev Worker; set ALLOW_PRODUCTION=1 to run there on purpose`;
}

/** Only the fields of a start or error answer that are safe to log. */
function safeFields(json, status) {
  return JSON.stringify({
    ...(status === undefined ? {} : { status }),
    live: json?.live,
    source: json?.source,
    code: json?.code,
  });
}

/** Mask any viewer-token fragment that slipped into a log detail. */
function redact(text) {
  return text.replace(/#t=[^\s"'&]*/gu, '#t=<redacted>');
}

/** A small page: three committed blocks the stream must announce. */
const BLOCKS = [
  { type: 'hero', id: 'hero', title: 'Live smoke' },
  { type: 'text', id: 'body', text: SECRET_TEXT },
  {
    type: 'stats',
    id: 'kpis',
    items: [
      { label: 'Checks', value: '12' },
      { label: 'Failures', value: '0' },
    ],
  },
];

/**
 * Run every check. `fetch` and `compile` are injectable so the unit test can
 * drive the Worker in memory; by default they are the global fetch and the
 * built package.
 *
 * @param {{
 *   baseUrl: string, token: string, tokenB?: string, checkCaps?: boolean,
 *   fetch?: typeof fetch, compile?: (spec: unknown) => { html: string, hash: string },
 *   log?: (line: string) => void, now?: () => number,
 * }} options
 * @returns {Promise<{ failures: string[], measurements: Record<string, unknown> }>}
 */
export async function runLiveSmoke(options) {
  const base = options.baseUrl.replace(/\/+$/u, '');
  const doFetch = options.fetch ?? globalThis.fetch;
  const log = options.log ?? ((line) => console.log(line));
  const now = options.now ?? (() => performance.now());
  const compile = options.compile ?? (await import('../dist/index.js')).compile;
  const failures = [];
  const measurements = {};
  const open = new Map();
  const https = base.startsWith('https:');

  const check = (condition, label, detail = '') => {
    log(
      redact(condition ? `ok    ${label}` : `FAIL  ${label}${detail === '' ? '' : `: ${detail}`}`),
    );
    if (!condition) failures.push(label);
    return condition;
  };
  const writer = (method, path, body, bearer = options.token) =>
    doFetch(`${base}${path}`, {
      method,
      headers: {
        ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const viewer = (path, token, init = {}) =>
    doFetch(`${base}${path}`, {
      ...init,
      headers: { ...(token === '' ? {} : { 'x-live-viewer': token }), ...(init.headers ?? {}) },
    });
  const body = async (response) => {
    try {
      return await response.json();
    } catch {
      return {};
    }
  };
  const start = async (extra = {}, bearer = options.token) => {
    const response = await writer('POST', '/v1/live', { title: 'Live smoke', ...extra }, bearer);
    const json = await body(response);
    if (typeof json.sessionId === 'string') open.set(json.sessionId, bearer);
    const token = decodeURIComponent(String(json.previewUrl ?? '').split('#t=')[1] ?? '');
    return { response, json, sessionId: json.sessionId, token };
  };
  const commit = async (sessionId, baseRevision, ops, key) => {
    const response = await writer('POST', `/v1/live/${sessionId}/update`, {
      baseRevision,
      ops,
      idempotencyKey: key,
    });
    return { response, json: await body(response) };
  };

  /** An event stream that yields parsed SSE frames as they arrive. */
  const stream = async (sessionId, token, lastEventId) => {
    const controller = new AbortController();
    const response = await viewer(`/v1/live/${sessionId}/events`, token, {
      signal: controller.signal,
      headers: lastEventId === undefined ? {} : { 'last-event-id': String(lastEventId) },
    });
    const frames = [];
    let buffer = '';
    let waiters = [];
    const reader = response.body?.getReader();
    const pump = (async () => {
      if (reader === undefined) return;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += new TextDecoder().decode(value);
          let cut = buffer.indexOf('\n\n');
          while (cut !== -1) {
            const raw = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const frame = { raw, at: now() };
            for (const line of raw.split('\n')) {
              if (line.startsWith('event: ')) frame.event = line.slice(7);
              if (line.startsWith('id: ')) frame.id = Number(line.slice(4));
              if (line.startsWith('data: ')) frame.data = line.slice(6);
            }
            if (frame.event !== undefined) frames.push(frame);
            for (const wake of waiters) wake();
            waiters = [];
            cut = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // aborted
      }
      for (const wake of waiters) wake();
    })();
    const until = async (predicate, ms = 10_000) => {
      const deadline = Date.now() + ms;
      while (!predicate(frames)) {
        if (Date.now() > deadline) return false;
        await Promise.race([
          new Promise((resolve) => waiters.push(resolve)),
          new Promise((resolve) => setTimeout(resolve, 100)),
        ]);
      }
      return true;
    };
    const close = async () => {
      controller.abort();
      await reader?.cancel().catch(() => {});
      await pump;
    };
    return { response, frames, until, close };
  };

  try {
    // Start: auth, opt-outs, the URL before content, idempotency.
    check((await writer('POST', '/v1/live', {}, null)).status === 401, 'start needs a bearer');
    const declined = await body(await writer('POST', '/v1/live', { live: false }));
    // A deployment that ignores the opt-out opens a session: end it too.
    if (typeof declined.sessionId === 'string') open.set(declined.sessionId, options.token);
    check(
      declined.live === false && declined.source === 'request' && declined.previewUrl === undefined,
      'live:false allocates nothing and hands out no URL',
      safeFields(declined),
    );
    // Change the saved preference only when the current one is known, so the
    // restore below can never clear a preference the account really has.
    const before = await writer('GET', '/v1/live/preferences');
    const savedBefore = await body(before);
    if (
      before.status === 200 &&
      savedBefore.saved !== null &&
      typeof savedBefore.saved === 'object'
    ) {
      const previous = savedBefore.saved;
      try {
        await writer('PUT', '/v1/live/preferences', { live: false });
        const saved = await body(await writer('POST', '/v1/live', { live: true }));
        if (typeof saved.sessionId === 'string') open.set(saved.sessionId, options.token);
        check(
          saved.live === false && saved.source === 'saved',
          'a saved opt-out beats a request opt-in',
          safeFields(saved),
        );
      } finally {
        await writer('PUT', '/v1/live/preferences', { live: previous.live ?? null });
      }
    } else {
      log(
        `skip  a saved opt-out beats a request opt-in (preferences read answered ${before.status})`,
      );
    }

    const key = `live-smoke-${Date.now()}`;
    const t0 = now();
    const first = await start({ idempotencyKey: key });
    measurements.startMs = Math.round(now() - t0);
    const { sessionId, token } = first;
    check(
      first.response.status === 200 &&
        first.json.live === true &&
        first.json.revision === 0 &&
        new RegExp(
          `^${base.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}/v1/live/[A-Za-z0-9_-]{22}#t=lv1\\.`,
          'u',
        ).test(String(first.json.previewUrl)),
      'start answers a preview URL at revision 0 before any block',
      `${first.response.status} ${first.json.code ?? ''}`,
    );
    if (typeof sessionId !== 'string' || token === '') return { failures, measurements };
    const replay = await start({ idempotencyKey: key });
    check(
      replay.sessionId === sessionId && replay.json.replayed === true,
      'the same idempotency key replays the same session',
    );

    // The shell and the token exchange.
    const shell = await doFetch(`${base}/v1/live/${sessionId}`);
    const shellCsp = shell.headers.get('content-security-policy') ?? '';
    const shellHtml = await shell.text();
    check(
      shell.status === 200 &&
        shellCsp.includes("default-src 'none'") &&
        shellCsp.includes("frame-ancestors 'none'") &&
        !shellCsp.includes('unsafe-inline') &&
        shell.headers.get('x-content-type-options') === 'nosniff' &&
        !shellHtml.includes(token),
      'the shell is static, with a strict CSP',
      shellCsp,
    );
    const access = await viewer(`/v1/live/${sessionId}/access`, token, { method: 'POST' });
    const cookie = access.headers.get('set-cookie') ?? '';
    check(
      access.status === 204 &&
        /HttpOnly/iu.test(cookie) &&
        /SameSite=Strict/iu.test(cookie) &&
        cookie.includes(`Path=/v1/live/${sessionId}`) &&
        (!https || /;\s*Secure/iu.test(cookie)),
      'the token exchange sets an HttpOnly, SameSite=Strict cookie on the session path',
      `${access.status}`,
    );
    check(
      (await viewer(`/v1/live/${sessionId}/snapshot?t=${encodeURIComponent(token)}`, '')).status ===
        404,
      'a token in the query string is refused',
    );

    // Commits reach an open stream in order, without content.
    const events = await stream(sessionId, token);
    check(
      (events.response.headers.get('content-type') ?? '').includes('text/event-stream'),
      'the event stream opens',
    );
    await events.until((frames) => frames.some((frame) => frame.event === 'session.started'));
    let revision = 0;
    const latencies = [];
    for (const [index, value] of BLOCKS.entries()) {
      const before = now();
      const outcome = await commit(
        sessionId,
        revision,
        [{ op: 'add', path: '/blocks/-', value }],
        `c${index}`,
      );
      check(
        outcome.response.status === 200,
        `commit ${index + 1} is accepted`,
        safeFields(outcome.json, outcome.response.status),
      );
      revision = outcome.json.revision ?? revision;
      const seen = await events.until((frames) =>
        frames.some(
          (frame) =>
            frame.event === 'block.committed' && frame.data?.includes(`"key":"${value.id}"`),
        ),
      );
      check(seen, `commit ${index + 1} reaches the open stream`);
      const frame = events.frames.find(
        (entry) => entry.event === 'block.committed' && entry.data?.includes(`"key":"${value.id}"`),
      );
      if (frame !== undefined) latencies.push(Math.round(frame.at - before));
    }
    measurements.commitToEventMs = latencies;
    const ids = events.frames.map((frame) => frame.id).filter((id) => id !== undefined);
    check(
      ids.every((id, index) => index === 0 || id === ids[index - 1] + 1),
      'event ids rise by one, in order',
      ids.join(','),
    );
    check(
      !events.frames.some((frame) => frame.raw.includes(SECRET_TEXT) || frame.raw.includes(token)),
      'events carry no content and no token',
    );
    await events.close();

    const committed = events.frames.filter((frame) => frame.event === 'block.committed');
    const resumeAfter = committed[1]?.id;
    if (resumeAfter !== undefined) {
      const resumed = await stream(sessionId, token, resumeAfter);
      await resumed.until(
        (frames) => frames.some((frame) => frame.event === 'block.committed'),
        5000,
      );
      check(
        resumed.frames.length > 0 &&
          resumed.frames.every((frame) => frame.id === undefined || frame.id > resumeAfter),
        'Last-Event-ID resumes after the given event',
      );
      await resumed.close();
    }
    const future = await stream(sessionId, token, 1_000_000);
    await future.until((frames) => frames.some((frame) => frame.event === 'snapshot'), 5000);
    check(
      future.frames.some(
        (frame) => frame.event === 'snapshot' && frame.data?.includes(`"revision":${revision}`),
      ),
      'a cursor the buffer cannot serve gets one snapshot frame',
    );
    await future.close();

    // What a viewer receives.
    const frameResponse = await viewer(`/v1/live/${sessionId}/frame`, token);
    const frameCsp = frameResponse.headers.get('content-security-policy') ?? '';
    const frameHtml = (await frameResponse.text()).replaceAll('&#39;', "'");
    check(
      frameResponse.status === 200 &&
        frameCsp.startsWith('sandbox ') &&
        !frameCsp.includes('allow-same-origin'),
      'the frame is sandboxed in an opaque origin',
      frameCsp,
    );
    check(frameHtml.includes("connect-src 'none'"), "the framed page keeps connect-src 'none'");
    const patch = await body(await viewer(`/v1/live/${sessionId}/patch`, token));
    check(
      patch.schema === 'ak-render.live-patch/v1' && patch.spec === undefined,
      'the patch parts carry no spec',
    );
    const viewerSnapshot = await body(await viewer(`/v1/live/${sessionId}/snapshot`, token));
    check(
      viewerSnapshot.revision === revision && viewerSnapshot.spec === undefined,
      'the viewer snapshot carries no spec',
    );

    // Refusals.
    const stale = await commit(sessionId, revision - 1, [], 'stale');
    check(
      stale.response.status === 409 && stale.json.code === 'LIVE_CONFLICT',
      'a stale base revision is refused with the current revision',
    );
    const invalid = await commit(
      sessionId,
      revision,
      [{ op: 'add', path: '/blocks/-', value: { type: 'text', id: 'bad' } }],
      'invalid',
    );
    check(
      invalid.response.status === 422 && invalid.json.code === 'LIVE_REJECTED',
      'an invalid patch is refused',
    );

    // Viewer slots: the cap holds, and HEAD holds none.
    const viewers = [];
    for (let index = 0; index < STREAM_CAP; index += 1)
      viewers.push(await stream(sessionId, token));
    const over = await viewer(`/v1/live/${sessionId}/events`, token);
    const overBody = await body(over);
    check(
      viewers.every((entry) => entry.response.status === 200) &&
        over.status === 429 &&
        overBody.code === 'LIVE_LIMIT',
      `viewer ${STREAM_CAP + 1} of a session gets 429 LIVE_LIMIT`,
      `${over.status}`,
    );
    for (const entry of viewers) await entry.close();
    // Last among the stream checks: where HEAD does leak a slot, nothing after
    // this needs a stream.
    for (let index = 0; index <= STREAM_CAP; index += 1) {
      await viewer(`/v1/live/${sessionId}/events`, token, { method: 'HEAD' });
    }
    const afterHead = await stream(sessionId, token);
    check(
      afterHead.response.status === 200,
      'HEAD on the event stream holds no viewer slot',
      `${afterHead.response.status}`,
    );
    await afterHead.close();

    // Another tenant.
    if (options.tokenB !== undefined && options.tokenB !== '') {
      const foreignWrite = await writer(
        'POST',
        `/v1/live/${sessionId}/update`,
        { baseRevision: revision, ops: [], idempotencyKey: 'f' },
        options.tokenB,
      );
      const foreignRead = await writer(
        'GET',
        `/v1/live/${sessionId}/snapshot`,
        undefined,
        options.tokenB,
      );
      const foreignCancel = await writer(
        'POST',
        `/v1/live/${sessionId}/cancel`,
        {},
        options.tokenB,
      );
      check(
        foreignWrite.status === 404 && foreignRead.status === 404 && foreignCancel.status === 404,
        'another tenant cannot write, read or cancel the session',
        `${foreignWrite.status} ${foreignRead.status} ${foreignCancel.status}`,
      );
      const other = await start({}, options.tokenB);
      if (typeof other.sessionId === 'string') {
        const crossed = await viewer(`/v1/live/${other.sessionId}/snapshot`, token);
        check(crossed.status === 404, 'a viewer token opens only its own session');
        await writer('POST', `/v1/live/${other.sessionId}/cancel`, {}, options.tokenB);
        open.delete(other.sessionId);
      }
    } else {
      log('skip  tenant isolation (set TOKEN_B to a second account)');
    }

    // finish: the stored page is the plain compile.
    const writerSnapshot = await body(await writer('GET', `/v1/live/${sessionId}/snapshot`));
    const finishedAt = now();
    const receipt = await body(await writer('POST', `/v1/live/${sessionId}/finish`, {}));
    measurements.finishMs = Math.round(now() - finishedAt);
    const local = compile(writerSnapshot.spec);
    check(
      receipt.ok === true && receipt.stored?.verified === true && receipt.hash === local.hash,
      'finish stores a verified page with the local compile hash',
      JSON.stringify({ ok: receipt.ok, code: receipt.code }),
    );
    if (typeof receipt.stored?.location === 'string') {
      const stored = await doFetch(receipt.stored.location);
      check(
        (await stored.text()) === local.html,
        'the stored page is byte-identical to a local compile',
      );
    }
    open.delete(sessionId);

    // disable and cancel revoke viewers.
    const disabled = await start();
    if (typeof disabled.sessionId === 'string') {
      await commit(
        disabled.sessionId,
        0,
        [{ op: 'add', path: '/blocks/-', value: BLOCKS[0] }],
        'd0',
      );
      await writer('POST', `/v1/live/${disabled.sessionId}/disable`, {});
      const revoked = await viewer(`/v1/live/${disabled.sessionId}/snapshot`, disabled.token);
      const finishDisabled = await body(
        await writer('POST', `/v1/live/${disabled.sessionId}/finish`, {}),
      );
      const stillRevoked = await viewer(`/v1/live/${disabled.sessionId}/snapshot`, disabled.token);
      check(
        revoked.status === 404 && finishDisabled.ok === true && stillRevoked.status === 404,
        'disable revokes viewers for good, and finish still works',
      );
      open.delete(disabled.sessionId);
    }
    const cancelled = await start();
    if (typeof cancelled.sessionId === 'string') {
      await writer('POST', `/v1/live/${cancelled.sessionId}/cancel`, {});
      check(
        (await viewer(`/v1/live/${cancelled.sessionId}/snapshot`, cancelled.token)).status === 404,
        'cancel revokes viewers',
      );
      open.delete(cancelled.sessionId);
    }

    if (options.checkCaps) {
      let refused;
      for (let index = 0; index <= SESSION_CAP; index += 1) {
        const next = await start();
        if (next.response.status !== 200) {
          refused = { status: next.response.status, code: next.json.code, at: index };
          break;
        }
      }
      check(
        refused?.status === 429 && refused.code === 'LIVE_LIMIT',
        `the per-owner cap refuses start ${SESSION_CAP + 1}`,
        JSON.stringify(refused ?? {}),
      );
    }
  } finally {
    for (const [id, bearer] of open)
      await writer('POST', `/v1/live/${id}/cancel`, {}, bearer).catch(() => {});
  }
  return { failures, measurements };
}

async function main() {
  const baseUrl = process.env.BASE_URL ?? '';
  const token = process.env.TOKEN ?? '';
  if (baseUrl === '' || token === '') {
    console.error('live-smoke: set BASE_URL and TOKEN (and optionally TOKEN_B, CHECK_CAPS=1)');
    process.exit(2);
  }
  const refusal = smokeTargetRefusal(baseUrl, process.env.ALLOW_PRODUCTION === '1');
  if (refusal !== undefined) {
    console.error(`live-smoke: ${refusal}`);
    process.exit(2);
  }
  const { failures, measurements } = await runLiveSmoke({
    baseUrl,
    token,
    ...(process.env.TOKEN_B ? { tokenB: process.env.TOKEN_B } : {}),
    checkCaps: process.env.CHECK_CAPS === '1',
  });
  if (process.env.JSON === '1') console.log(JSON.stringify({ failures, measurements }, null, 2));
  else console.log(`measurements: ${JSON.stringify(measurements)}`);
  console.log(
    failures.length === 0
      ? 'live-smoke: all checks passed'
      : `live-smoke: ${failures.length} failed`,
  );
  process.exit(failures.length === 0 ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
