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
  LIVE_FRAME_CSP,
  LIVE_HTML_HEADERS,
  previewShellHtml,
  shellCsp,
  shellNonce,
} from './live-preview-shell.js';
import { haveHashes, livePatchPayload } from './live-reconcile.js';
import type { LiveSession } from './live-session.js';
import { verifyViewerToken, viewerCookie, viewerTokenOf } from './live-viewer-token.js';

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
}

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
    return jsonResponse(200, session.snapshot());
  }
  if (subpath === '/frame') {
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
  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
    },
  });
}
