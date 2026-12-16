/**
 * The local live-preview server: viewer routes on a loopback port.
 *
 * It exists only after a caller explicitly asks for live preview (the
 * `ak-render mcp --live` server's first `live start`, or a library caller):
 * the compiler, `ak-render <spec>` and the default MCP server never start it.
 * It binds 127.0.0.1, answers only requests whose Host names that address,
 * serves only the GET viewer routes and the one POST that turns the link's
 * token into a cookie, and makes no outbound request. Writes go through the
 * in-process registry, never over HTTP.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createLiveAssetReader } from './live-local-assets.js';
import type { LiveAssetReader } from './live-media.js';
import { LiveRegistry, type LiveRegistryOptions } from './live-registry.js';
import { handleViewerRoute, jsonResponse, SESSION_ID_PATTERN } from './live-viewer-http.js';

export interface LocalLiveServer {
  origin: string;
  registry: LiveRegistry;
  close(): Promise<void>;
}

export interface LocalLiveServerOptions extends Partial<Omit<LiveRegistryOptions, 'origin'>> {
  /** Loopback port; 0 (default) lets the OS pick a free one. */
  port?: number;
  /**
   * Directory whose local image and media files the preview frames may load
   * (the MCP server's working directory). Without it, or `assets`, a page's
   * local files are not served and show their failed state in the preview.
   */
  assetDir?: string;
  /** A custom reader instead of `assetDir` (tests count the bytes it serves). */
  assets?: LiveAssetReader;
}

const ROUTE =
  /^\/v1\/live\/([^/]+)(\/events|\/snapshot|\/frame|\/patch|\/access|\/m\/[A-Za-z0-9_-]{24}\/[^?#]+)?\/?$/u;

/** A per-process signing key: viewer links die with the process. */
function processKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Buffer.from(bytes).toString('base64url');
}

/** Route one request; exported for tests that drive it without a socket. */
export async function routeLocalLive(
  registry: LiveRegistry,
  request: Request,
  allowedHosts: ReadonlySet<string>,
  assets?: LiveAssetReader,
): Promise<Response> {
  const url = new URL(request.url);
  // DNS rebinding: a page on another name that resolves to 127.0.0.1 must not
  // read the preview, so only the literal loopback host is served.
  if (!allowedHosts.has(request.headers.get('host') ?? '')) {
    return jsonResponse(421, { code: 'LIVE_BAD_REQUEST', message: 'unexpected Host' });
  }
  const match = ROUTE.exec(url.pathname);
  if (match === null || !SESSION_ID_PATTERN.test(match[1] ?? '')) {
    return jsonResponse(404, { code: 'LIVE_NOT_FOUND', message: 'no such route' });
  }
  const found = registry.viewerSession(match[1] ?? '');
  if (found === undefined) {
    return jsonResponse(404, {
      code: 'LIVE_NOT_FOUND',
      message: 'no such live preview, or access ended',
    });
  }
  return handleViewerRoute(request, {
    session: found.session,
    subpath: match[2] ?? '',
    signingKey: registry.signingKey,
    now: registry.now(),
    streams: found.streams,
    ...(assets === undefined ? {} : { assets }),
  });
}

function toRequest(req: IncomingMessage, origin: string, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(name, value);
  }
  return new Request(new URL(req.url ?? '/', origin), {
    method: req.method ?? 'GET',
    headers,
    signal,
  });
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body === null) {
    res.end();
    return;
  }
  res.flushHeaders();
  const body = Readable.fromWeb(
    response.body as import('node:stream/web').ReadableStream<Uint8Array>,
  );
  // pipeline destroys the body when the socket closes early (an aborted
  // range request, closeAllConnections), which cancels the file read; pipe
  // would only pause it and keep the file open.
  await pipeline(body, res).catch(() => {
    if (!res.destroyed) res.destroy();
  });
}

/** Start the loopback viewer server. */
export async function startLocalLiveServer(
  options: LocalLiveServerOptions = {},
): Promise<LocalLiveServer> {
  let origin = '';
  const allowedHosts = new Set<string>();
  const assets =
    options.assets ??
    (options.assetDir === undefined ? undefined : createLiveAssetReader(options.assetDir));
  const registry = new LiveRegistry({
    ...options,
    signingKey: options.signingKey ?? processKey(),
    origin: () => origin,
  });
  const server: Server = createServer((req, res) => {
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    routeLocalLive(registry, toRequest(req, origin, abort.signal), allowedHosts, assets)
      .then((response) => send(res, response))
      .catch(() => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        res.end('{"code":"LIVE_UNAVAILABLE","message":"the preview server failed"}\n');
      });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  allowedHosts.add(`127.0.0.1:${port}`);
  allowedHosts.add(`localhost:${port}`);
  const sweep = setInterval(() => registry.sweep(), 60_000);
  sweep.unref();
  server.unref();
  return {
    origin,
    registry,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(sweep);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
