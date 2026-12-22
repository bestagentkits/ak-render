/**
 * The hosted documents surface under test: real routing, auth and Durable
 * Object classes over in-memory bindings. The global `fetch` stub plays the
 * entitlements endpoint, the OAuth issuer's key set and the Workspace
 * membership service of docs/document-membership-contract.md, and tests can
 * make the membership service or an owner index call fail.
 */

import { expect, vi } from 'vitest';
import type { Env } from '../../../apps/cloud/src/bindings.js';
import { DocumentObject } from '../../../apps/cloud/src/document-object.js';
import { DocumentOwnerObject } from '../../../apps/cloud/src/document-owner-object.js';
import type { DocumentRoute } from '../../../apps/cloud/src/document-routes.js';
import { handleRequest } from '../../../apps/cloud/src/index.js';
import { clearJwksCache } from '../../../apps/cloud/src/oauth-access-token.js';
import { clearPrincipalCache } from '../../../apps/cloud/src/principal-cache.js';
import { clearMembershipCache } from '../../../apps/cloud/src/workspace-membership.js';
import { FakeNamespace } from './cloud-live-harness.js';
import { activeEntitlements, FakeR2, harness, ORIGIN } from './cloud-worker-harness.js';

// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely typed JSON answers.
export type Answer = Record<string, any>;

export const clock = { now: new Date('2026-12-20T12:00:00.000Z') };
export const later = (ms: number) => {
  clock.now = new Date(clock.now.getTime() + ms);
};
/** Past both the principal and the membership cache. */
export const nextMinute = () => later(61_000);

export const WORKSPACE = 'team-1';
export const MEMBERSHIP_URL = 'https://membership.example.test/internal/workspaces';
const SECRET = 'test-membership-service-secret-0123456789';
const ISSUER = 'https://issuer.example.test';

export const USERS = ['alice', 'bob', 'carol', 'admin', 'mallory'] as const;
export type User = (typeof USERS)[number];
export const tokenOf = (user: User) => `bearer-of-${user}`;

export interface Member {
  admin?: boolean;
  since: string;
}

export const world = {
  members: new Map<string, Map<string, Member>>(),
  /** AgentKit sends none today, so the closed defaults apply. */
  policy: undefined as unknown,
  membershipDown: false,
  /** Runs before the membership service answers; may hold or replace the answer. */
  onMembership: undefined as
    | ((workspace: string, user: string) => Promise<Response | undefined>)
    | undefined,
  /** Every membership lookup that reached the service, as `workspace/user`. */
  lookups: [] as string[],
  /** Owner index operations left to fail, by operation name. */
  ownerFaults: {} as Record<string, number>,
  /** Document objects share no membership cache with the Worker, as in another isolate. */
  coldObjects: false,
};

export function resetWorld(): void {
  clock.now = new Date('2026-12-20T12:00:00.000Z');
  world.members.clear();
  world.policy = undefined;
  world.membershipDown = false;
  world.onMembership = undefined;
  world.lookups = [];
  world.ownerFaults = {};
  world.coldObjects = false;
  clearMembershipCache();
  clearJwksCache();
}

export function join(user: User, options: { admin?: boolean; workspace?: string } = {}) {
  const workspace = options.workspace ?? WORKSPACE;
  const members = world.members.get(workspace) ?? new Map<string, Member>();
  members.set(user, { since: clock.now.toISOString(), ...(options.admin ? { admin: true } : {}) });
  world.members.set(workspace, members);
}

export const leave = (user: User) => world.members.get(WORKSPACE)?.delete(user);

export const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

// --- OAuth access tokens -------------------------------------------------------

let signer: Promise<CryptoKeyPair> | undefined;
const keys = () => {
  signer ??= crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]) as Promise<CryptoKeyPair>;
  return signer;
};

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');

const encodeJson = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

/** A signed access token a client app holds for `user`. */
export async function oauthToken(user: User): Promise<string> {
  const iat = Math.floor(clock.now.getTime() / 1000);
  const header = encodeJson({ alg: 'ES256', typ: 'at+jwt', kid: 'documents-test' });
  const payload = encodeJson({
    iss: ISSUER,
    aud: `${ORIGIN}/mcp`,
    sub: user,
    client_id: 'client-1',
    grant_id: '0d3c1d5c-0c62-4d55-8d8e-1b0f6a3c7a10',
    jti: `jti-${user}`,
    scope: 'ak-render:render ak-render:share',
    iat,
    exp: iat + 3600,
  });
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    (await keys()).privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${base64Url(new Uint8Array(signature))}`;
}

// --- the surface ---------------------------------------------------------------

export function setup(options: { membership?: boolean } = {}) {
  const base = harness();
  clearPrincipalCache();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      if (url === `${ISSUER}/.well-known/jwks.json`) {
        const jwk = await crypto.subtle.exportKey('jwk', (await keys()).publicKey);
        return json({ keys: [{ ...jwk, kid: 'documents-test', alg: 'ES256', use: 'sig' }] });
      }
      if (url.startsWith(MEMBERSHIP_URL)) {
        const [workspace = '', , user = ''] = url.slice(MEMBERSHIP_URL.length + 1).split('/');
        world.lookups.push(`${workspace}/${decodeURIComponent(user)}`);
        const replaced = await world.onMembership?.(workspace, decodeURIComponent(user));
        if (replaced !== undefined) return replaced;
        if (world.membershipDown || auth !== `Bearer ${SECRET}`) return json({}, 503);
        const member = world.members.get(workspace)?.get(decodeURIComponent(user));
        return json(
          member === undefined
            ? { schemaVersion: 1, member: false }
            : {
                schemaVersion: 1,
                member: true,
                roles: member.admin ? ['member', 'admin'] : ['member'],
                memberSince: member.since,
                policy: world.policy,
              },
        );
      }
      const user = USERS.find((name) => auth === `Bearer ${tokenOf(name)}`);
      return user === undefined ? json({}, 401) : json(activeEntitlements(user));
    }),
  );
  const env: Env = base.env;
  const documents = new FakeNamespace(
    () => env,
    (state, bound) => new DocumentObject(state, bound, () => clock.now),
  );
  const owners = new FakeNamespace(
    () => env,
    (state, bound) => new DocumentOwnerObject(state, bound, () => clock.now),
  );
  const get = owners.get.bind(owners);
  owners.get = (id) => {
    const stub = get(id);
    return {
      fetch: async (request) => {
        const op = new URL(request.url).pathname.slice(1);
        const left = world.ownerFaults[op] ?? 0;
        if (left === 0) return stub.fetch(request);
        world.ownerFaults[op] = left - 1;
        throw new Error(`injected ${op} failure`);
      },
    };
  };
  const open = documents.get.bind(documents);
  documents.get = (id) => {
    const stub = open(id);
    return {
      fetch: async (request) => {
        if (world.coldObjects) clearMembershipCache();
        return stub.fetch(request);
      },
    };
  };
  const bodies = new FakeR2();
  Object.assign(env, {
    DOCUMENTS_ENABLED: '1',
    DOCUMENTS: documents,
    DOCUMENT_OWNERS: owners,
    DOCUMENT_BODIES: bodies,
    OAUTH_RESOURCE: `${ORIGIN}/mcp`,
    OAUTH_ISSUER: ISSUER,
    ...(options.membership === false
      ? {}
      : { WORKSPACE_MEMBERSHIP_URL: MEMBERSHIP_URL, WORKSPACE_MEMBERSHIP_SECRET: SECRET }),
  } satisfies Partial<Env>);
  return { env, documents, owners, bodies, limits: base.limits };
}

/** A REST call as `user`, or with a raw bearer such as an access token. */
export async function call(
  env: Env,
  user: User | { bearer: string },
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await handleRequest(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${typeof user === 'string' ? tokenOf(user) : user.bearer}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
    clock.now,
  );
  return { status: response.status, body: (await response.json()) as Answer };
}

export async function mcp(
  env: Env,
  user: User | { bearer: string },
  args: Record<string, unknown>,
) {
  const response = await handleRequest(
    new Request(`${ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${typeof user === 'string' ? tokenOf(user) : user.bearer}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'document', arguments: args },
      }),
    }),
    env,
    clock.now,
  );
  const body = (await response.json()) as { result: { content: { text: string }[] } };
  return JSON.parse(body.result.content[0]?.text ?? '{}') as Answer;
}

export const SECRET_TITLE = 'Acquisition plan';
export const spec = (text = 'First draft') => ({
  title: SECRET_TITLE,
  blocks: [{ type: 'text', id: 'intro', text }],
});

export async function create(env: Env, user: User, extra: Record<string, unknown> = {}) {
  const made = await call(env, user, 'POST', '/v1/documents', { spec: spec(), ...extra });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.document.documentId as string;
}

export const grant = (env: Env, by: User, id: string, userId: string, role: string) =>
  call(env, by, 'POST', `/v1/documents/${id}/grants`, { userId, role, confirm: true });

export const transfer = (env: Env, by: User, id: string, owner: Record<string, string>) =>
  call(env, by, 'POST', `/v1/documents/${id}/transfer`, { owner, confirm: true });

export async function share(env: Env, by: User, id: string) {
  const made = await call(env, by, 'POST', `/v1/documents/${id}/shares`, { confirm: true });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.share.id as string;
}

/** A well-formed request for one route, so a refusal comes from authorization. */
export function requestFor(route: DocumentRoute, id: string, shareId: string) {
  const ref = route.ref === 'shareId' ? shareId : 'bob';
  const path = `/v1/documents${route.path.replace(':id', id).replace(':ref', ref)}`;
  const body =
    route.method === 'POST'
      ? {
          baseRevision: 1,
          revision: 1,
          ops:
            route.op === 'write'
              ? [{ op: 'replace', path: '/blocks/@intro/text', value: 'x' }]
              : undefined,
          owner: { kind: 'workspace', workspaceId: 'mallory-team' },
          visibility: 'workspace',
          userId: 'mallory',
          role: 'editor',
          confirm: true,
        }
      : undefined;
  return { method: route.method, path, body };
}
