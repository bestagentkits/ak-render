/**
 * The persistent documents REST routes (`ak-render.document/v1`, ADR 0006).
 * Experimental and staging-only: without `DOCUMENTS_ENABLED=1` every path
 * here is the same 404 as any unknown route.
 *
 *   POST   /v1/documents                     create { spec, summary?, idempotencyKey? }
 *   GET    /v1/documents?cursor=&limit=&deleted=   list (metadata only, paged)
 *   POST   /v1/documents/import              import { bundle, idempotencyKey? } as a new document
 *   GET    /v1/documents/:id?revision=&spec=1      metadata, revision, outline; spec on request
 *   POST   /v1/documents/:id/revisions       write { baseRevision, ops | spec, summary?, idempotencyKey? }
 *   GET    /v1/documents/:id/revisions?cursor=&limit=   history, newest first
 *   GET    /v1/documents/:id/diff?from=&to=  block-level JSON Patch between two revisions
 *   POST   /v1/documents/:id/restore         { baseRevision, revision, summary?, idempotencyKey? }
 *   GET    /v1/documents/:id/export          ak-render.document-export/v1 bundle
 *   DELETE /v1/documents/:id                 soft delete; purged after 30 days
 *   POST   /v1/documents/:id/undelete        undo a delete inside that window
 *
 * Every route needs a bearer with the render grant (until the
 * `ak-render:docs.*` scopes exist, ADR 0006 R5). Reads count against the
 * `validate` limit, writes against `render`, per subject. Nothing here logs a
 * spec, a title or a token.
 */

import type { Principal } from './auth.js';
import type { Env } from './bindings.js';
import { checkRequestBytes, type RateLimitKey } from './config.js';
import {
  type DocActor,
  type DocRefusal,
  docRefusal,
  documentsAvailable,
  documentsState,
  publicRefusal,
  refusalStatus,
} from './document-contract.js';
import {
  createFromSpec,
  type DocAnswer,
  type DocumentOp,
  documentOp,
  importBundle,
  listDocuments,
} from './document-service.js';
import { checkRateLimit } from './rate-limit.js';

export const DOCUMENTS_PREFIX = '/v1/documents';

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(`${JSON.stringify(body)}\n`, {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });
}

const refused = (refusal: DocRefusal): Response => json(refusalStatus(refusal), publicRefusal(refusal));
const answered = (value: DocAnswer): Response => json(value.status, value.body);

async function readBody(request: Request): Promise<{ value: Record<string, unknown> } | DocRefusal> {
  const text = await request.text();
  if (checkRequestBytes(new TextEncoder().encode(text).length) !== undefined) {
    return docRefusal('DOC_QUOTA', 'the request body exceeds the request-bytes budget');
  }
  if (text.trim() === '') return { value: {} };
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? { value: value as Record<string, unknown> }
      : docRefusal('DOC_BAD_REQUEST', 'the body must be a JSON object');
  } catch {
    return docRefusal('DOC_BAD_REQUEST', 'the body must be JSON');
  }
}

function wholeParam(url: URL, name: string): number | undefined | DocRefusal {
  const value = url.searchParams.get(name);
  if (value === null) return undefined;
  return /^\d{1,9}$/u.test(value) ? Number(value) : docRefusal('DOC_BAD_REQUEST', `${name} must be a whole number`);
}

export interface DocumentRouteDeps {
  /** Authenticate the bearer for the `render` scope, or answer the failure response. */
  requireCaller: () => Promise<{ ok: true; principal: Principal } | { ok: false; response: Response }>;
}

const notFound = () => json(404, { code: 'NOT_FOUND', message: 'no such route' });

/** Answer any request under /v1/documents. */
export async function handleDocuments(request: Request, env: Env, deps: DocumentRouteDeps): Promise<Response> {
  // Production: the feature does not exist.
  if (documentsState(env) === 'off') return notFound();
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const rest = url.pathname.slice(DOCUMENTS_PREFIX.length).replace(/\/$/u, '');
  const match = /^(?:\/([^/]+)(?:\/(revisions|diff|restore|export|undelete))?)?$/u.exec(rest);
  if (match === null) return notFound();
  const id = match[1];
  const sub = match[2];

  // The route and method decide the operation before anything is counted.
  type Route = { op: DocumentOp | 'create' | 'list' | 'import'; read: boolean };
  let route: Route | undefined;
  if (id === undefined) {
    if (method === 'POST') route = { op: 'create', read: false };
    else if (method === 'GET') route = { op: 'list', read: true };
  } else if (id === 'import' && sub === undefined) {
    if (method === 'POST') route = { op: 'import', read: false };
  } else if (sub === undefined) {
    if (method === 'GET') route = { op: 'get', read: true };
    else if (method === 'DELETE') route = { op: 'delete', read: false };
  } else if (sub === 'revisions') {
    if (method === 'GET') route = { op: 'history', read: true };
    else if (method === 'POST') route = { op: 'write', read: false };
  } else if (sub === 'diff' || sub === 'export') {
    if (method === 'GET') route = { op: sub, read: true };
  } else if (method === 'POST' && (sub === 'restore' || sub === 'undelete')) {
    route = { op: sub, read: false };
  }
  if (route === undefined) return notFound();

  const caller = await deps.requireCaller();
  if (!caller.ok) return caller.response;
  const { principal } = caller;
  if (!documentsAvailable(env)) {
    return refused(docRefusal('DOC_UNAVAILABLE', 'documents are enabled but not bound on this deployment'));
  }
  const limit: RateLimitKey = route.read ? 'validate' : 'render';
  const limited = await checkRateLimit(env, limit, principal.subject);
  if (!limited.ok) {
    return limited.reason === 'limited'
      ? json(429, { ok: false, code: 'RATE_LIMITED', message: `too many ${limit} requests; wait and retry` }, { 'retry-after': '60' })
      : refused(docRefusal('DOC_UNAVAILABLE', 'the rate limiter is unavailable, so the call was refused'));
  }
  const actor: DocActor = { userId: principal.userId ?? '', via: 'user', client: 'rest' };

  if (route.op === 'list') {
    return answered(
      await listDocuments(env, principal, {
        ...(url.searchParams.has('cursor') ? { cursor: url.searchParams.get('cursor') } : {}),
        ...(url.searchParams.has('limit') ? { limit: url.searchParams.get('limit') } : {}),
        deleted: url.searchParams.get('deleted') === 'true' || url.searchParams.get('deleted') === '1',
      }),
    );
  }

  if (route.read) {
    const args: Record<string, unknown> = {};
    for (const name of ['revision', 'from', 'to', 'limit'] as const) {
      const value = wholeParam(url, name);
      if (typeof value === 'object') return refused(value);
      if (value !== undefined) args[name] = value;
    }
    if (url.searchParams.has('cursor')) args.cursor = url.searchParams.get('cursor');
    const spec = url.searchParams.get('spec');
    if (spec === '1' || spec === 'true') args.includeSpec = true;
    return answered(await documentOp(env, principal, undefined, id ?? '', route.op as DocumentOp, args));
  }

  const body = method === 'DELETE' ? { value: {} } : await readBody(request);
  if (!('value' in body)) return refused(body);
  const args = body.value;
  if (route.op === 'create') return answered(await createFromSpec(env, principal, actor, args));
  if (route.op === 'import') return answered(await importBundle(env, principal, actor, args));
  return answered(await documentOp(env, principal, actor, id ?? '', route.op as DocumentOp, args));
}
