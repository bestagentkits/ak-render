/**
 * The persistent documents REST routes (`ak-render.document/v1`, ADR 0006).
 * Without `DOCUMENTS_ENABLED=1`, these experimental routes return 404.
 *
 *   POST   /v1/documents                     create { spec, summary?, workspaceId?, visibility?, idempotencyKey? }
 *   GET    /v1/documents?workspaceId=&cursor=&limit=&deleted=   list (metadata only, paged)
 *   POST   /v1/documents/import              import { bundle, workspaceId?, idempotencyKey? } as a new document
 *   GET    /v1/documents/:id?revision=&spec=1&blocks=a,b  metadata, revision, outline; spec or blocks on request
 *   POST   /v1/documents/:id/revisions       write { baseRevision, ops | spec, summary?, idempotencyKey? }
 *   GET    /v1/documents/:id/revisions?cursor=&limit=   history, newest first
 *   GET    /v1/documents/:id/diff?from=&to=  block-level JSON Patch between two revisions
 *   POST   /v1/documents/:id/restore         { baseRevision, revision, blocks?, summary?, idempotencyKey? }
 *   GET    /v1/documents/:id/export          ak-render.document-export/v1 bundle
 *   DELETE /v1/documents/:id                 soft delete; purged after 30 days
 *   POST   /v1/documents/:id/undelete        undo a delete inside that window
 *   POST   /v1/documents/:id/transfer        { owner: { kind, workspaceId? }, confirm: true }
 *   POST   /v1/documents/:id/visibility      { visibility, confirm: true }
 *   GET    /v1/documents/:id/grants          grants and managers
 *   POST   /v1/documents/:id/grants          { userId, role: viewer | reviewer | editor, confirm: true }
 *   DELETE /v1/documents/:id/grants/:userId  revoke a grant
 *   POST   /v1/documents/:id/managers        { userId, confirm: true } by a Workspace Admin, where policy allows
 *   GET    /v1/documents/:id/shares          link shares
 *   POST   /v1/documents/:id/shares          { revision?, expiresInDays?, confirm: true }
 *   GET    /v1/documents/:id/shares/:shareId          open a share (any signed-in user)
 *   POST   /v1/documents/:id/shares/:shareId/confirm  { confirm: true } after a transfer
 *   DELETE /v1/documents/:id/shares/:shareId          revoke
 *   GET    /v1/documents/:id/audit?cursor=&limit=     audit events, newest first
 *
 * Every route needs a bearer with the render grant (until the
 * `ak-render:docs.*` scopes exist, ADR 0006 R5); what a caller may do with one
 * document is decided by `authorizeDocument`, never here. Reads count against
 * the `validate` limit, writes against `render`, per subject. Nothing here logs
 * a spec, a title or a token.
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
  callerOf,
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
  now: Date;
  /** Authenticate the bearer for the `render` scope, or answer the failure response. */
  requireCaller: () => Promise<{ ok: true; principal: Principal } | { ok: false; response: Response }>;
}

const notFound = () => json(404, { code: 'NOT_FOUND', message: 'no such route' });

export interface DocumentRoute {
  method: 'GET' | 'POST' | 'DELETE';
  /** Path below /v1/documents; `:id` is a document, `:ref` a grant's user or a share. */
  path: string;
  op: DocumentOp | 'create' | 'list' | 'import';
  /** The argument `:ref` becomes. */
  ref?: 'userId' | 'shareId';
}

/**
 * Every documents route. Each `op` but create, list and import runs in the
 * document object behind the permission OPERATIONS declares for it; a test
 * walks this table as a stranger.
 */
export const DOCUMENT_ROUTES: readonly DocumentRoute[] = [
  { method: 'POST', path: '', op: 'create' },
  { method: 'GET', path: '', op: 'list' },
  { method: 'POST', path: '/import', op: 'import' },
  { method: 'GET', path: '/:id', op: 'get' },
  { method: 'DELETE', path: '/:id', op: 'delete' },
  { method: 'POST', path: '/:id/undelete', op: 'undelete' },
  { method: 'GET', path: '/:id/revisions', op: 'history' },
  { method: 'POST', path: '/:id/revisions', op: 'write' },
  { method: 'POST', path: '/:id/presence', op: 'presence' },
  { method: 'GET', path: '/:id/reviews', op: 'reviews' },
  { method: 'POST', path: '/:id/reviews', op: 'review' },
  { method: 'GET', path: '/:id/diff', op: 'diff' },
  { method: 'GET', path: '/:id/export', op: 'export' },
  { method: 'POST', path: '/:id/restore', op: 'restore' },
  { method: 'POST', path: '/:id/transfer', op: 'transfer' },
  { method: 'POST', path: '/:id/visibility', op: 'visibility' },
  { method: 'GET', path: '/:id/grants', op: 'grants' },
  { method: 'POST', path: '/:id/grants', op: 'grant' },
  { method: 'DELETE', path: '/:id/grants/:ref', op: 'revoke-grant', ref: 'userId' },
  { method: 'POST', path: '/:id/managers', op: 'appoint-manager' },
  { method: 'GET', path: '/:id/shares', op: 'shares' },
  { method: 'POST', path: '/:id/shares', op: 'share' },
  { method: 'GET', path: '/:id/shares/:ref', op: 'open-share', ref: 'shareId' },
  { method: 'POST', path: '/:id/shares/:ref/confirm', op: 'confirm-share', ref: 'shareId' },
  { method: 'DELETE', path: '/:id/shares/:ref', op: 'revoke-share', ref: 'shareId' },
  { method: 'GET', path: '/:id/audit', op: 'audit' },
];

function matchRoute(method: string, rest: string): { route: DocumentRoute; id: string; ref: string } | undefined {
  const parts = rest.split('/');
  for (const route of DOCUMENT_ROUTES) {
    const pattern = route.path.split('/');
    if (route.method !== method || pattern.length !== parts.length) continue;
    let id = '';
    let ref = '';
    const matched = pattern.every((segment, index) => {
      const part = parts[index] ?? '';
      if (segment === ':id') {
        id = part;
        // `/import` is a route of its own, never a document id.
        return part !== '' && part !== 'import';
      }
      if (segment === ':ref') {
        ref = part;
        return part !== '';
      }
      return segment === part;
    });
    if (matched) return { route, id, ref };
  }
  return undefined;
}

/** Answer any request under /v1/documents. */
export async function handleDocuments(request: Request, env: Env, deps: DocumentRouteDeps): Promise<Response> {
  if (documentsState(env) === 'off') return notFound();
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const rest = url.pathname.slice(DOCUMENTS_PREFIX.length).replace(/\/$/u, '');
  // The route and method decide the operation before anything is counted.
  const found = matchRoute(method, rest);
  if (found === undefined) return notFound();
  const { route, id } = found;
  const read = route.method === 'GET';

  const authenticated = await deps.requireCaller();
  if (!authenticated.ok) return authenticated.response;
  const { principal } = authenticated;
  if (!documentsAvailable(env)) {
    return refused(docRefusal('DOC_UNAVAILABLE', 'documents are enabled but not bound on this deployment'));
  }
  const limit: RateLimitKey = read ? 'validate' : 'render';
  const limited = await checkRateLimit(env, limit, principal.subject);
  if (!limited.ok) {
    return limited.reason === 'limited'
      ? json(429, { ok: false, code: 'RATE_LIMITED', message: `too many ${limit} requests; wait and retry` }, { 'retry-after': '60' })
      : refused(docRefusal('DOC_UNAVAILABLE', 'the rate limiter is unavailable, so the call was refused'));
  }
  const caller = callerOf(principal, 'rest');
  const actor: DocActor = { userId: principal.userId ?? '', via: 'user', client: 'rest' };
  const now = deps.now.getTime();

  if (route.op === 'list') {
    return answered(
      await listDocuments(
        env,
        caller,
        {
          ...(url.searchParams.has('cursor') ? { cursor: url.searchParams.get('cursor') } : {}),
          ...(url.searchParams.has('limit') ? { limit: url.searchParams.get('limit') } : {}),
          ...(url.searchParams.has('workspaceId') ? { workspaceId: url.searchParams.get('workspaceId') } : {}),
          deleted: url.searchParams.get('deleted') === 'true' || url.searchParams.get('deleted') === '1',
        },
        now,
      ),
    );
  }

  let args: Record<string, unknown> = {};
  if (read) {
    for (const name of ['revision', 'from', 'to', 'limit'] as const) {
      const value = wholeParam(url, name);
      if (typeof value === 'object') return refused(value);
      if (value !== undefined) args[name] = value;
    }
    if (url.searchParams.has('cursor')) args.cursor = url.searchParams.get('cursor');
    const spec = url.searchParams.get('spec');
    if (spec === '1' || spec === 'true') args.includeSpec = true;
    const blocks = url.searchParams.get('blocks');
    if (blocks !== null) args.blocks = blocks.split(',');
  } else if (method === 'POST') {
    const body = await readBody(request);
    if (!('value' in body)) return refused(body);
    args = body.value;
  }
  if (route.op === 'create') return answered(await createFromSpec(env, caller, actor, args, now));
  if (route.op === 'import') return answered(await importBundle(env, caller, actor, args, now));
  if (url.searchParams.get('canvas') === '1') args.canvas = true;
  const workspace = url.searchParams.get('workspaceId');
  if (workspace !== null) args.workspaceId = workspace;
  if (route.ref !== undefined) {
    try {
      args = { ...args, [route.ref]: decodeURIComponent(found.ref) };
    } catch {
      return notFound();
    }
  }
  return answered(await documentOp(env, caller, read ? undefined : actor, id, route.op, args, now));
}
