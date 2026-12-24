/**
 * The opt-in cloud renderer.
 *
 * Local mode never contacts this worker: nothing in the compiler or the CLI
 * references it, and an artifact is produced entirely offline. Uploading is an
 * explicit call to one of the routes below, and each route is separately
 * scoped, budgeted, and rate limited.
 *
 *   POST   /v1/render          compile and return HTML. Nothing is stored.
 *   POST   /v1/share           compile and publish one artifact as an expiring share.
 *   POST   /v1/screenshot      compile and export a PNG through Browser Run.
 *   POST   /v1/pdf             compile and export a PDF through Browser Run.
 *   GET    /v1/share/:id       serve one valid, unexpired share.
 *   DELETE /v1/share/:id       revoke a share the caller owns.
 *   GET    /v1/artifact/:id    serve one short-lived artifact a remote MCP render stored.
 *   *      /v1/live[/…]        live-preview sessions (see live-routes.ts); off unless
 *                               the LIVE_SESSIONS and LIVE_OWNERS bindings and
 *                               LIVE_SIGNING_KEY are set.
 *   *      /v1/documents[/…]   persistent documents and revisions (see document-routes.ts);
 *                               experimental, a 404 unless DOCUMENTS_ENABLED is 1.
 *   GET    /v1/reports/:destination/…  a public durable report (see destinations.ts); a
 *                               destination with its own base URL is served there.
 *   GET    /v1/download/:kind/:id/:format
 *                               a signed download minted by the MCP artifact-export tool.
 *   POST   /mcp                MCP over Streamable HTTP (see remote-mcp-endpoint.ts).
 *   GET    /v1/version         the deployed build: package version, commit, MCP
 *                               revisions, tool names and tool-manifest hash, so
 *                               deploy lag and contract drift are visible.
 *   GET    /v1/capabilities    the remote tool contract that hash covers.
 *   GET    /.well-known/oauth-protected-resource[/mcp]
 *                               OAuth protected-resource metadata, when OAuth is enabled.
 *   GET    /.well-known/openai-apps-challenge
 *                               the OpenAI plugin domain-verification token, when set.
 *
 * No content telemetry. No analytics. The bearer is validated against the
 * canonical AgentKit entitlements endpoint, or as an OAuth access token against
 * the issuer's public keys, and is never persisted.
 */

import {
  type AuthFailure,
  authenticate,
  admitTier,
  authorizeAll,
  bearerChallenge,
  type Principal,
  type Scope,
} from './auth.js';
import type { Env } from './bindings.js';
import { checkRequestBytes, type RateLimitKey } from './config.js';
import {
  oauthConfig,
  protectedResourceMetadata,
  protectedResourceMetadataUrl,
} from './oauth-access-token.js';
import { type Failure, type FailureContext, envelope, failureContext, reportFailure } from './failure.js';
import { classify, routeOperation } from './failure-classify.js';
import { checkRateLimit, rateLimitFailure } from './rate-limit.js';
import { DOWNLOAD_ROUTE, handleDownload } from './download.js';
import { serveReport } from './destinations.js';
import { deployedCapabilities, deployedVersion } from './capabilities.js';
import { DOCUMENTS_PREFIX, handleDocuments } from './document-routes.js';
import { handleLive, LIVE_PREFIX } from './live-routes.js';
import { handleMcp } from './remote-mcp-endpoint.js';
import { renderArtifact, type RenderPayload, renderProfile } from './render.js';
import { exportArtifact } from './screenshot.js';
import {
  createShare,
  purgeExpiredShares,
  readStored,
  revokeShare,
  storageFailure,
} from './share.js';

const JSON_TYPE = 'application/json; charset=utf-8';

/** RFC 9728 well-known prefix; the resource's own path may follow it. */
const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource';

/** Where the OpenAI plugin portal reads its domain-verification token. */
const OPENAI_CHALLENGE_PATH = '/.well-known/openai-apps-challenge';

function json(status: number, body: unknown): Response {
  return new Response(`${JSON.stringify(body)}\n`, {
    status,
    headers: { 'content-type': JSON_TYPE, 'cache-control': 'no-store' },
  });
}

/**
 * Response CSP for a stored share or artifact. The page carries its own meta
 * CSP for fetch directives; this header adds what a meta CSP cannot: the page
 * runs in an opaque origin (no `allow-same-origin`), so untrusted-spec output
 * can never read or act as `render.agentkit.best`, and it cannot be framed.
 * Scripts, popups, popups that leave the sandbox (an `open-url` action) and
 * downloads (a `download` action) stay allowed so the page works as compiled;
 * the runtime already tolerates the storage errors an opaque origin raises.
 */
export const STORED_PAGE_CSP =
  "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads; frame-ancestors 'none'";

function htmlResponse(html: string, cacheControl: string, stored = false): Response {
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': cacheControl,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      ...(stored ? { 'content-security-policy': STORED_PAGE_CSP } : {}),
    },
  });
}

/**
 * One failure as a JSON response in the shared envelope, with the requestId
 * header, `Retry-After` when the wait is known, and the redacted server event.
 */
function failed(failure: Failure, context: FailureContext): Response {
  reportFailure(failure, context);
  const response = json(failure.status, envelope(failure, context));
  response.headers.set('x-request-id', context.requestId);
  if (failure.retryAfterMs !== undefined) {
    response.headers.set('retry-after', String(Math.ceil(failure.retryAfterMs / 1000)));
  }
  return response;
}

function denied(
  request: Request,
  env: Env,
  outcome: AuthFailure,
  context: FailureContext,
): Response {
  const response = failed(classify(outcome), context);
  if (outcome.status === 401) {
    response.headers.set('www-authenticate', bearerChallenge(request, env));
  }
  return response;
}

async function readPayload(
  request: Request,
  context: FailureContext,
): Promise<{ ok: true; payload: RenderPayload } | { ok: false; response: Response }> {
  const text = await request.text();
  const bytes = new TextEncoder().encode(text).length;
  const violation = checkRequestBytes(bytes);
  if (violation !== undefined) {
    return {
      ok: false,
      response: failed(
        classify({
          status: 413,
          code: 'BUDGET_EXCEEDED',
          message: `the request body exceeds the ${violation.budget} budget`,
          details: [violation],
        }),
        context,
      ),
    };
  }
  const contentType = request.headers.get('content-type') ?? '';
  // A YAML body is passed through as text: the compiler owns the boundary, so
  // the worker does not need a second parser.
  if (contentType.includes('yaml') || contentType.includes('text/plain')) {
    return { ok: true, payload: { spec: text } };
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const payload: RenderPayload = { spec: parsed['spec'] };
    if (parsed['theme'] !== undefined) payload.theme = parsed['theme'];
    if (typeof parsed['themeToggle'] === 'boolean') payload.themeToggle = parsed['themeToggle'];
    return { ok: true, payload };
  } catch {
    return {
      ok: false,
      response: failed(
        classify({ status: 400, code: 'INVALID_BODY', message: 'the body must be JSON or YAML' }),
        context,
      ),
    };
  }
}

async function requireScope(
  request: Request,
  env: Env,
  scope: Scope,
  now: Date,
  context: FailureContext,
): Promise<{ ok: true; principal: Principal } | { ok: false; response: Response }> {
  const authorized = authorizeAll(await authenticate(request, env, now.getTime()), [scope]);
  const outcome = authorized.ok ? await admitTier(env, authorized.principal) : authorized;
  if (!outcome.ok) return { ok: false, response: denied(request, env, outcome, context) };
  return { ok: true, principal: outcome.principal };
}

export async function handleRequest(
  request: Request,
  env: Env,
  now: Date = new Date(),
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  // --- remote MCP: Streamable HTTP, authorization per tool -----------------
  if (path === '/mcp') return handleMcp(request, env, now);

  // --- OAuth discovery: RFC 9728 protected-resource metadata ---------------
  if (path.startsWith(PROTECTED_RESOURCE_PATH)) {
    const oauth = oauthConfig(env);
    const served =
      oauth !== undefined &&
      (path === PROTECTED_RESOURCE_PATH ||
        new URL(protectedResourceMetadataUrl(oauth)).pathname === path);
    if (!served || (method !== 'GET' && method !== 'HEAD')) {
      return json(404, { code: 'NOT_FOUND', message: 'no such route' });
    }
    const response = json(200, protectedResourceMetadata(oauth));
    // Public, credential-free metadata: any origin may read it, as browser
    // MCP clients must before they can sign in.
    response.headers.set('cache-control', 'public, max-age=300');
    response.headers.set('access-control-allow-origin', '*');
    return response;
  }

  // --- OpenAI plugin domain verification: the exact token, nothing else ----
  if (path === OPENAI_CHALLENGE_PATH) {
    const token = env.OPENAI_APPS_CHALLENGE?.trim() ?? '';
    if (token === '' || (method !== 'GET' && method !== 'HEAD')) {
      return json(404, { code: 'NOT_FOUND', message: 'no such route' });
    }
    return new Response(token, {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  }

  // --- version: what is deployed, so tool-list drift is visible ------------
  if (path === '/v1/version' || path === '/v1/capabilities') {
    if (method !== 'GET' && method !== 'HEAD') {
      return json(404, { code: 'NOT_FOUND', message: 'no such route' });
    }
    const response = json(
      200,
      path === '/v1/version' ? await deployedVersion(env) : await deployedCapabilities(env),
    );
    // Static per deploy and credential-free, so a short public cache is safe.
    response.headers.set('cache-control', 'public, max-age=60');
    return response;
  }

  // --- live preview sessions: writer bearer or per-session viewer token -----
  if (path === LIVE_PREFIX || path.startsWith(`${LIVE_PREFIX}/`)) {
    const context = failureContext(env, 'rest', routeOperation(method, path));
    return handleLive(request, env, {
      requireWriter: () => requireScope(request, env, 'render', now, context),
    });
  }

  // --- persistent documents: render scope, per-document ACL, staging flag --------
  if (path === DOCUMENTS_PREFIX || path.startsWith(`${DOCUMENTS_PREFIX}/`)) {
    const context = failureContext(env, 'rest', routeOperation(method, path));
    return handleDocuments(request, env, {
      now,
      requireCaller: () => requireScope(request, env, 'render', now, context),
    });
  }

  // --- preview: no bearer, but only a valid unexpired share resolves --------
  if (method === 'GET' && path.startsWith('/v1/share/')) {
    const id = path.slice('/v1/share/'.length);
    const found = await readStored(env, 'share', id, now);
    if (!found.ok) return json(found.status, { code: found.code, message: found.message });
    return htmlResponse(found.html, 'public, max-age=60', true);
  }

  // --- artifact: the short-lived page a remote MCP render points at --------
  if (method === 'GET' && path.startsWith('/v1/artifact/')) {
    const id = path.slice('/v1/artifact/'.length);
    const found = await readStored(env, 'artifact', id, now);
    if (!found.ok) return json(found.status, { code: found.code, message: found.message });
    return htmlResponse(found.html, 'private, max-age=60', true);
  }

  // --- download: a signed URL artifact-export minted for the owner --------
  if (method === 'GET' && path.startsWith(DOWNLOAD_ROUTE)) {
    return handleDownload(url, env, now, STORED_PAGE_CSP);
  }

  // --- durable reports: a public destination path or version, no bearer ---
  // Only a public, unexpired version resolves; anything else is a 404 alike.
  if (method === 'GET' || method === 'HEAD') {
    const report = await serveReport(url, env, now);
    if (report !== undefined) {
      if (report.status !== 200) {
        return json(report.status, {
          code: report.status === 410 ? 'EXPIRED' : 'NOT_FOUND',
          message: report.status === 410 ? 'this report version has expired' : 'no such report',
        });
      }
      return htmlResponse(report.html, report.immutable ? 'public, max-age=300' : 'public, max-age=60', true);
    }
  }

  // --- revoke: share scope, owner only -------------------------------------
  if (method === 'DELETE' && path.startsWith('/v1/share/')) {
    const context = failureContext(env, 'rest', 'DELETE /v1/share');
    const scoped = await requireScope(request, env, 'share', now, context);
    if (!scoped.ok) return scoped.response;
    const id = path.slice('/v1/share/'.length);
    const revoked = await revokeShare(env, scoped.principal, id);
    if (!revoked.ok) {
      return failed(
        classify({
          status: revoked.status,
          code: revoked.status === 403 ? 'FORBIDDEN' : 'NOT_FOUND',
          message:
            revoked.status === 403 ? 'only the owner can revoke this share' : 'no such share',
        }),
        context,
      );
    }
    return json(200, { id, revoked: true });
  }

  // --- render and export ---------------------------------------------------
  const scopeFor: Record<string, Scope> = {
    '/v1/render': 'render',
    '/v1/share': 'share',
    '/v1/screenshot': 'render',
    '/v1/pdf': 'render',
  };
  const scope = scopeFor[path];
  if (scope === undefined || method !== 'POST') {
    return json(404, { code: 'NOT_FOUND', message: 'no such route' });
  }

  const context = failureContext(env, 'rest', `POST ${path}`);
  const scoped = await requireScope(request, env, scope, now, context);
  if (!scoped.ok) return scoped.response;

  const rateKey: RateLimitKey =
    path === '/v1/share' ? 'share' : path === '/v1/render' ? 'render' : 'export';
  const limited = await checkRateLimit(env, rateKey, scoped.principal.subject);
  if (!limited.ok) return failed(rateLimitFailure(rateKey, limited.reason), context);

  const body = await readPayload(request, context);
  if (!body.ok) return body.response;

  // The profile line carries this request's id, so it matches the failure
  // envelope and `x-request-id` of the same request.
  const profile = renderProfile(env, context.requestId, rateKey);
  const rendered = renderArtifact(body.payload, profile);
  if (!rendered.ok) return failed(classify(rendered), context);

  if (path === '/v1/render') {
    profile.finish();
    // A render response is not stored. Only an explicit share or export persists.
    return htmlResponse(rendered.artifact.html, 'no-store');
  }

  if (path === '/v1/share') {
    let record: Awaited<ReturnType<typeof createShare>>;
    try {
      record = await profile.time('share', () =>
        createShare(env, scoped.principal, rendered.artifact, now),
      );
    } catch (error) {
      const failure = storageFailure(error);
      profile.finish(failure.code);
      return failed(failure, context);
    }
    profile.finish();
    return json(201, { id: record.id, url: record.url, expiresAt: record.expiresAt });
  }

  const exported = await profile.time('export', () =>
    exportArtifact(env, rendered.artifact.html, path === '/v1/pdf' ? 'pdf' : 'screenshot'),
  );
  profile.finish(exported.code, 'export');
  if (exported.code !== undefined) {
    return failed(
      classify({ status: exported.status, code: exported.code, message: exported.message ?? '' }),
      context,
    );
  }
  return new Response(exported.body, {
    status: exported.status,
    headers: { 'content-type': exported.contentType, 'cache-control': 'no-store' },
  });
}

/** The live-preview Durable Object classes, exported for their bindings. */
export { LiveOwnerObject } from './live-owner-object.js';
export { LiveSessionObject } from './live-session-object.js';
/** The persistent-document Durable Object classes (bound only where enabled). */
export { DocumentObject } from './document-object.js';
export { DocumentOwnerObject } from './document-owner-object.js';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      // A fault no route classified must not surface as a platform error page
      // or leak its message; the caller gets a generic, retryable answer.
      const context = failureContext(
        env,
        'rest',
        routeOperation(request.method, new URL(request.url).pathname),
      );
      return failed(
        {
          ...classify({
            status: 500,
            code: 'INTERNAL_ERROR',
            message: 'the request failed; try again later',
          }),
          internal: `unhandled:${error instanceof Error ? error.name : typeof error}`,
        },
        context,
      );
    }
  },
  async scheduled(_event: unknown, env: Env): Promise<void> {
    await purgeExpiredShares(env);
  },
};
