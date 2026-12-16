/**
 * The viewer half of the live HTTP surface, shared by the local loopback
 * server and the hosted Durable Object. Fetch API only.
 *
 *   GET  <base>                the preview shell (static; access is checked by the routes below)
 *   POST <base>/access         exchange the fragment's token (x-live-viewer header) for
 *                              an HttpOnly, SameSite=Strict cookie scoped to <base>
 *   GET  <base>/events         Server-Sent Events: replay after Last-Event-ID, then live
 *   GET  <base>/snapshot       current revision metadata (never the spec)
 *   GET  <base>/frame[?still=1 | ?live=1&enter=&change=&replay=1&still=1]
 *                              the compiled page of the current revision, sandboxed
 *   GET  <base>/patch?enter=&change=&have=[&still=1]
 *                              the same live frame as reconcilable parts (JSON): the
 *                              shell posts them into its open frame (`live-reconcile.ts`)
 *   GET  <base>/m/<assetKey>/frame
 *                              the same frame, served under the asset base, so the
 *                              page's relative image and media paths resolve there
 *   GET  <base>/m/<assetKey>/<path>
 *                              one local file the current revision references (only on
 *                              a surface with an asset reader: the local server)
 *
 * Every data route needs a viewer token for this session at its current
 * viewer epoch, from the cookie or the header (never the URL), so revoking
 * access (disable, cancel, expiry) closes the open streams and refuses every
 * later read.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import { liveKeys } from '../motion/live-motion.js';
import { LIVE_EVENT_SCHEMA, LIVE_LIMITS, type LiveEvent } from './live-contract.js';
import { parseCursor } from './live-event-log.js';
import {
  type LiveAssetReader,
  liveAssetBudget,
  liveAssetKey,
  liveAssetType,
  normalizeAssetPath,
  parseRange,
} from './live-media.js';
import {
  LIVE_FRAME_CSP,
  LIVE_HTML_HEADERS,
  previewShellHtml,
  shellCsp,
  shellNonce,
} from './live-preview-shell.js';
import { haveHashes, livePatchPayload } from './live-reconcile.js';
import type { LiveSession } from './live-session.js';
import { equal, verifyViewerToken, viewerCookie, viewerTokenOf } from './live-viewer-token.js';

/** Session ids are opaque URL-safe strings this length range. */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/u;

/** Heartbeat comment interval on an open stream, so proxies keep it open. */
export const HEARTBEAT_MS = 15_000;

const encoder = new TextEncoder();

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(`${JSON.stringify(body)}\n`, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

/** The shell response. Safe to serve for any well-formed id: it holds no session data. */
export function shellResponse(): Response {
  const nonce = shellNonce();
  return new Response(previewShellHtml(nonce), {
    headers: { ...LIVE_HTML_HEADERS, 'content-security-policy': shellCsp(nonce) },
  });
}

/** One SSE frame. `data` is single-line JSON, so it never needs splitting. */
export function sseFrame(event: string, id: number | undefined, data: unknown): string {
  return `${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function eventData(event: LiveEvent): Record<string, unknown> {
  return { schema: LIVE_EVENT_SCHEMA, ...event };
}

export interface ViewerRouteOptions {
  session: LiveSession;
  /** Path after the session base: '', '/events', '/snapshot' or '/frame'. */
  subpath: string;
  signingKey: string;
  now: Date;
  /** Count of open streams for this session, maintained by the caller. */
  streams: { open: number };
  /**
   * Reads the session's local image and media files (`live-media.ts`). Only
   * the local surface passes one; without it no file is served and the
   * snapshot names no asset base.
   */
  assets?: LiveAssetReader;
}

/** `/m/<assetKey>/<rest>`: the asset base of a frame and its files. */
const ASSET_SUBPATH = /^\/m\/([A-Za-z0-9_-]{24})\/(.+)$/u;

const NOT_FOUND = (): Response =>
  jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'no such live preview, or access ended' });

/** Answer one viewer request for a session the caller already looked up. */
export async function handleViewerRoute(
  request: Request,
  options: ViewerRouteOptions,
): Promise<Response> {
  const { session, subpath, now } = options;
  const method = subpath === '/access' ? 'POST' : 'GET';
  if (request.method !== method && !(method === 'GET' && request.method === 'HEAD')) {
    return jsonResponse(
      405,
      { code: 'LIVE_BAD_REQUEST', message: `this viewer route takes ${method}` },
      { allow: method },
    );
  }
  if (subpath === '') return shellResponse();
  const url = new URL(request.url);
  session.checkExpiry(now);
  const asset = ASSET_SUBPATH.exec(subpath);
  let assetFrame = false;
  if (asset !== null) {
    // The frame itself still needs the viewer cookie; its files carry only the key.
    const [, key = '', rest = ''] = asset;
    if (options.assets === undefined || !session.viewable()) return NOT_FOUND();
    // The key stands in for the cookie, so it is compared in constant time.
    if (!equal(key, await liveAssetKey(options.signingKey, session.id, session.viewerEpoch))) {
      return NOT_FOUND();
    }
    if (rest !== 'frame') return assetResponse(request, session, rest, options.assets);
    assetFrame = true;
  }
  const token = viewerTokenOf(request);
  const check = await verifyViewerToken(
    options.signingKey,
    session.id,
    session.viewerEpoch,
    token,
    now,
  );
  // One answer for a bad, expired or revoked token: a viewer learns nothing more.
  if (!check.ok || !session.viewable() || token === null) {
    return jsonResponse(404, {
      code: 'LIVE_NOT_FOUND',
      message: 'no such live preview, or access ended',
    });
  }
  if (subpath === '/access') {
    // The cookie is scoped to this session's base path, unreadable by script,
    // and never sent on a cross-site request.
    const base = url.pathname.replace(/\/access\/?$/u, '');
    return new Response(null, {
      status: 204,
      headers: {
        'cache-control': 'no-store',
        'set-cookie': viewerCookie(
          token,
          base,
          new Date(session.expiresAt),
          now,
          url.protocol === 'https:',
        ),
      },
    });
  }
  if (subpath === '/snapshot') {
    const snapshot = session.snapshot();
    // Where frames load from so the page's local files resolve: only where they are served.
    if (options.assets === undefined || 'ok' in snapshot) return jsonResponse(200, snapshot);
    const key = await liveAssetKey(options.signingKey, session.id, session.viewerEpoch);
    return jsonResponse(200, { ...snapshot, assets: key });
  }
  if (subpath === '/frame' || assetFrame) {
    const params = url.searchParams;
    // `live=1` (the shell's own requests): the live choreography variant,
    // revealing `enter` and updating `change` keys. Without it, exactly
    // `compile(spec)`; `still=1` is the motion-off variant and never animates.
    // `live=1&still=1` is the motion-off live frame: reconcilable, never animated.
    const page =
      params.get('live') === '1'
        ? session.livePage(
            { enter: liveKeys(params.get('enter')), change: liveKeys(params.get('change')) },
            params.get('replay') === '1',
            params.get('still') === '1',
          )
        : params.get('still') === '1'
          ? session.page('still')
          : session.page('final');
    if (page === undefined) {
      return jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'nothing was committed yet' });
    }
    return new Response(page.html, {
      headers: {
        ...LIVE_HTML_HEADERS,
        'content-security-policy': LIVE_FRAME_CSP,
        'x-live-revision': String(session.revision),
      },
    });
  }
  if (subpath === '/patch') {
    const params = url.searchParams;
    const page = session.livePage(
      { enter: liveKeys(params.get('enter')), change: liveKeys(params.get('change')) },
      false,
      params.get('still') === '1',
    );
    if (page?.live === undefined) {
      return jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'nothing was committed yet' });
    }
    return jsonResponse(
      200,
      livePatchPayload(page.live, session.revision, haveHashes(params.get('have'))),
    );
  }
  if (subpath === '/events') return eventStream(request, url, options);
  return jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'no such route' });
}

/**
 * One local file of the session: only a path the current revision references,
 * of a served type whose first bytes match it, within the byte budget. A
 * single `Range` is honoured, so a video seeks and loads its metadata without
 * fetching the whole file. Headers keep it from running as a document: an SVG
 * opened on its own is sandboxed with no script.
 */
async function assetResponse(
  request: Request,
  session: LiveSession,
  raw: string,
  reader: LiveAssetReader,
): Promise<Response> {
  let path: string | undefined;
  try {
    path = normalizeAssetPath(raw);
  } catch {
    path = undefined;
  }
  const type = path === undefined ? undefined : liveAssetType(path);
  if (path === undefined || type === undefined || !session.localMediaPaths().has(path)) {
    return NOT_FOUND();
  }
  const file = await reader(path);
  if (file === undefined) return NOT_FOUND();
  if (!type.sniff(file.head)) {
    return jsonResponse(415, {
      code: 'LIVE_BAD_REQUEST',
      message: 'the file does not match the type its extension names',
    });
  }
  if (file.size > liveAssetBudget(type)) {
    return jsonResponse(413, {
      code: 'LIVE_LIMIT',
      message: `the file is larger than the preview serves (${liveAssetBudget(type)} bytes)`,
    });
  }
  const headers: Record<string, string> = {
    'content-type': type.contentType,
    'content-disposition': 'inline',
    'cache-control': 'no-store',
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  };
  const range = parseRange(request.headers.get('range'), file.size);
  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'content-range': `bytes */${file.size}` },
    });
  }
  const span = range ?? { start: 0, end: file.size - 1 };
  const length = file.size === 0 ? 0 : span.end - span.start + 1;
  if (range !== undefined)
    headers['content-range'] = `bytes ${span.start}-${span.end}/${file.size}`;
  headers['content-length'] = String(length);
  const body =
    request.method === 'HEAD' || length === 0
      ? null
      : boundBody(file.stream(span.start, span.end), request, session);
  return new Response(body, { status: range === undefined ? 200 : 206, headers });
}

/**
 * The file body, tied to the request and the session: a viewer that aborts
 * (a video seeks or stops after its metadata), and `cancel`, `disable` or
 * expiry, cancel the source at once, so the reader releases its file instead
 * of holding it paused until the process ends.
 */
function boundBody(
  source: ReadableStream<Uint8Array>,
  request: Request,
  session: LiveSession,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let finished = false;
  let unsubscribe = (): void => {};
  let stop = (_reason: unknown): void => {};
  const onAbort = (): void => stop(request.signal.reason ?? new Error('request aborted'));
  const release = (): void => {
    finished = true;
    unsubscribe();
    request.signal?.removeEventListener('abort', onAbort);
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      stop = (reason) => {
        if (finished) return;
        release();
        reader.cancel(reason).catch(() => {});
        try {
          controller.error(reason);
        } catch {
          // already closed
        }
      };
      unsubscribe = session.subscribe((event) => {
        if (event.type === 'closed') stop(new Error('live access ended'));
      });
      if (request.signal?.aborted === true) onAbort();
      else request.signal?.addEventListener('abort', onAbort);
    },
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (finished) return;
        if (chunk.done) {
          release();
          controller.close();
        } else controller.enqueue(chunk.value);
      } catch (error) {
        stop(error);
      }
    },
    cancel(reason) {
      if (finished) return;
      release();
      return reader.cancel(reason).catch(() => {});
    },
  });
}

function eventStream(request: Request, url: URL, options: ViewerRouteOptions): Response {
  const { session, streams } = options;
  if (streams.open >= LIVE_LIMITS.streamsPerSession) {
    return jsonResponse(
      429,
      {
        code: 'LIVE_LIMIT',
        message: `at most ${LIVE_LIMITS.streamsPerSession} viewers per session`,
      },
      { 'retry-after': '10' },
    );
  }
  // A HEAD answers like the stream would, without opening one: its body is
  // never read, so a stream here would hold a viewer slot until the session ends.
  if (request.method === 'HEAD') return new Response(null, { headers: STREAM_HEADERS });
  const cursor = parseCursor(
    request.headers.get('last-event-id') ?? url.searchParams.get('cursor'),
  );
  let cleanup = (): void => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      streams.open += 1;
      let closed = false;
      const write = (text: string): void => {
        if (!closed) controller.enqueue(encoder.encode(text));
      };
      // Subscribe before replaying, buffering live events until the replay is
      // written, so nothing committed in between is lost or reordered.
      let replaying = true;
      let lastSent = cursor;
      const pending: LiveEvent[] = [];
      const send = (event: LiveEvent): void => {
        if (event.seq <= lastSent) return;
        lastSent = event.seq;
        write(sseFrame(event.type, event.seq, eventData(event)));
      };
      const unsubscribe = session.subscribe((event) => {
        if (event.type === 'closed') {
          cleanup();
          return;
        }
        if (replaying) pending.push(event);
        else send(event);
      });
      const heartbeat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
      cleanup = () => {
        if (closed) return;
        // Flush the closing events first so the viewer sees why it ended.
        for (const event of pending.splice(0)) send(event);
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        streams.open -= 1;
        try {
          controller.close();
        } catch {
          // already closed by the reader
        }
      };
      write('retry: 2000\n\n');
      const replay = session.events.since(cursor);
      if (replay.kind === 'events') {
        for (const event of replay.events) send(event);
      } else {
        const snapshot = session.snapshot();
        lastSent = replay.latestSeq;
        write(sseFrame('snapshot', replay.latestSeq, { schema: LIVE_EVENT_SCHEMA, ...snapshot }));
      }
      replaying = false;
      for (const event of pending.splice(0)) send(event);
      if (!session.viewable()) cleanup();
    },
    cancel() {
      cleanup();
    },
  });
  request.signal?.addEventListener('abort', () => cleanup());
  return new Response(body, { headers: STREAM_HEADERS });
}

const STREAM_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store',
  'x-accel-buffering': 'no',
  'x-content-type-options': 'nosniff',
};
