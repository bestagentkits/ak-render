/**
 * Typed calls to the persistent documents routes (`/v1/documents`). The client
 * makes no access decision: the server answers, and every refusal becomes a
 * `CloudDocumentError`.
 *
 * The bearer goes to the configured origin only: redirects are not followed,
 * and a document id is checked before it becomes part of a path.
 */

import type { Diagnostic } from '../diagnostics.js';
import type { JsonValue } from '../json.js';
import {
  CLOUD_TOKEN_ENVS,
  type CloudConfig,
  checkCloudToken,
  checkCloudUrl,
} from './cloud-config.js';
import { CloudDocumentError, type CloudErrorCode } from './cloud-errors.js';

/** The request ceiling of the service, which is also the spec ceiling. */
export const CLOUD_REQUEST_BYTES = 1024 * 1024;
/** An export holds up to 8 MiB of specs plus metadata; anything far above is not an answer. */
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const CLOUD_ID = /^doc_[0-9a-z]{26}$/u;

export interface CloudRevision {
  revision: number;
  baseRevision: number;
  actor: { via: 'user' | 'agent'; client?: string };
  at: string;
  summary: string;
  specHash: string;
  kind: 'edit' | 'restore' | 'import';
  restoredFrom?: number;
  changedBlocks: string[];
  changedFrame: boolean;
}

export interface CloudDocumentRow {
  canvas?: true;
  documentId: string;
  /** Absent when the caller administers a document without access to its content. */
  title?: string;
  createdAt: string;
  updatedAt: string;
  headRevision: number;
  owner?: { kind: 'personal' | 'workspace'; workspaceId?: string };
  role?: string;
  deletedAt?: string;
}

export interface CloudSlideReview {
  revision: number;
  slideId: string;
  text: string;
  author: string;
  at: string;
}

export type CloudLayerReview = Omit<CloudSlideReview, 'slideId'> & { layerId: string };

export interface CloudPresence {
  role: string;
  headRevision: number;
  online: number;
  comments: number;
  canExport: boolean;
}

export interface CloudDocumentAnswer {
  deck?: boolean;
  canExport?: boolean;
  access?: 'content' | 'metadata';
  document: CloudDocumentRow;
  revision?: CloudRevision;
  role?: string;
  spec?: JsonValue;
  unchanged?: boolean;
}

export interface CloudBundle {
  schema: string;
  document: { documentId: string; title: string; headRevision: number };
  revisions: (Omit<CloudRevision, 'actor'> & { via: 'user' | 'agent' })[];
  bodies: Record<string, JsonValue>;
}

export type CloudFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface CloudClientOptions extends CloudConfig {
  fetch?: CloudFetch;
  timeoutMs?: number;
}

export type CloudDocumentsClient = ReturnType<typeof createCloudDocumentsClient>;

function documentPath(id: string): string {
  if (!CLOUD_ID.test(id))
    throw new CloudDocumentError('DOC_NOT_FOUND', 'no such document', { status: 404 });
  return `/v1/documents/${id}`;
}

function query(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== false)
      search.set(name, String(value === true ? 1 : value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isRow = (value: unknown): boolean =>
  record(value) && typeof value.documentId === 'string' && CLOUD_ID.test(value.documentId);

const isRevision = (value: unknown): boolean =>
  record(value) &&
  Number.isSafeInteger(value.revision) &&
  record(value.actor) &&
  typeof value.at === 'string';

const tooLarge = () =>
  new CloudDocumentError('BAD_RESPONSE', 'Cloud answered with more data than an export can hold.');

/**
 * The body as text, read piece by piece so that a reply with no honest length
 * (chunked, compressed) stops at the limit instead of being held whole.
 */
async function readCapped(response: Response): Promise<string> {
  if (response.body === null) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let held = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    held += value.byteLength;
    if (held > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** What to tell a person, per refusal of the service. */
function explain(code: CloudErrorCode, server: string): string {
  switch (code) {
    case 'UNAUTHENTICATED':
      return `Cloud did not accept the sign-in. Check that ${CLOUD_TOKEN_ENVS.join(' or ')} holds a current key.`;
    case 'DOC_NOT_FOUND':
      return 'This document is not available to you: it was deleted, or your access ended.';
    case 'DOC_FORBIDDEN':
      return `Cloud refused this: ${server}. Ask the document's manager for access.`;
    case 'DOC_CONFLICT':
      return 'Someone saved a newer revision first. Nothing was written and nothing was lost.';
    case 'DOC_QUOTA':
      return `Cloud refused this for size or count: ${server}. Export a local copy, or make the document smaller.`;
    case 'DOC_UNAVAILABLE':
      return `Cloud Docs is unavailable: ${server}. Try again shortly.`;
    case 'RATE_LIMITED':
      return 'Too many requests to Cloud. Wait a minute, then try again.';
    case 'DOC_REJECTED':
      return `Cloud did not accept the document: ${server}`;
    default:
      return `Cloud answered with an error: ${server}`;
  }
}

export function createCloudDocumentsClient(options: CloudClientOptions) {
  const baseUrl = checkCloudUrl(options.baseUrl);
  const token = checkCloudToken(options.token);
  const send: CloudFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const redact = (text: string) => text.split(token).join('[redacted]');
  const clean = (text: string) => redact(text).slice(0, 500);

  async function call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) {
      const bytes = new TextEncoder().encode(payload).length;
      if (bytes > CLOUD_REQUEST_BYTES) {
        throw new CloudDocumentError(
          'DOC_QUOTA',
          `This document is ${Math.ceil(bytes / 1024)} KB and Cloud accepts ${CLOUD_REQUEST_BYTES / 1024} KB. Nothing was sent. Export a local copy, or make its pictures and media smaller.`,
          { status: 413 },
        );
      }
    }
    let status: number;
    let text: string;
    let retryAfter: number | undefined;
    try {
      const response = await send(`${baseUrl}${path}`, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(payload === undefined ? {} : { body: payload }),
      });
      status = response.status;
      const wait = response.headers.get('retry-after') ?? '';
      if (/^\d{1,5}$/u.test(wait)) retryAfter = Number(wait);
      if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
        throw new CloudDocumentError(
          'REDIRECT',
          'Cloud answered with a redirect, which is not followed. Set AK_RENDER_CLOUD_URL to the final address.',
        );
      }
      if (Number(response.headers.get('content-length') ?? 0) > MAX_RESPONSE_BYTES) {
        throw tooLarge();
      }
      text = await readCapped(response);
    } catch (error) {
      if (error instanceof CloudDocumentError) throw error;
      // The cause is not repeated: it can quote request headers.
      throw new CloudDocumentError(
        'NETWORK',
        'Cloud could not be reached. Check the connection and try again; your text is not lost.',
      );
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    if (status >= 200 && status < 300 && record(value) && value.ok === true) return value;

    const answer = record(value) ? value : {};
    const reported = typeof answer.code === 'string' ? answer.code : '';
    const code: CloudErrorCode =
      status === 401
        ? 'UNAUTHENTICATED'
        : status === 429 && reported !== 'DOC_QUOTA'
          ? 'RATE_LIMITED'
          : reported.startsWith('DOC_')
            ? (reported as CloudErrorCode)
            : status === 403
              ? 'DOC_FORBIDDEN'
              : status >= 500
                ? 'DOC_UNAVAILABLE'
                : 'BAD_RESPONSE';
    const server = typeof answer.message === 'string' ? clean(answer.message) : `status ${status}`;
    const diagnostics = Array.isArray(answer.diagnostics)
      ? (JSON.parse(redact(JSON.stringify(answer.diagnostics.slice(0, 20)))) as Diagnostic[])
      : undefined;
    // The service always answers with its own code; anything else came from
    // another server, a proxy or a sign-in page.
    const message =
      reported === '' && code !== 'UNAUTHENTICATED' && code !== 'RATE_LIMITED'
        ? `The answer (status ${status}) did not come from AK Cloud. Check that AK_RENDER_CLOUD_URL names the service, and that no sign-in page or proxy of this network is in the way.`
        : explain(code, server);
    throw new CloudDocumentError(
      code,
      retryAfter === undefined
        ? message
        : `${message} The service asks for ${retryAfter} seconds first.`,
      {
        status,
        ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }),
        ...(typeof answer.currentRevision === 'number'
          ? { currentRevision: answer.currentRevision }
          : {}),
        ...(Array.isArray(answer.changedBlocks)
          ? { changedBlocks: answer.changedBlocks.map(String) }
          : {}),
        ...(answer.changedFrame === true ? { changedFrame: true } : {}),
        ...(diagnostics === undefined ? {} : { diagnostics }),
      },
    );
  }

  function expect(ok: boolean): void {
    if (!ok)
      throw new CloudDocumentError(
        'BAD_RESPONSE',
        'Cloud answered in a shape this version does not know.',
      );
  }

  async function documentAnswer(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<CloudDocumentAnswer> {
    const value = await call(method, path, body);
    expect(isRow(value.document) && (value.revision === undefined || isRevision(value.revision)));
    return value as unknown as CloudDocumentAnswer;
  }

  // Include the selected Workspace on every operation, even if someone
  // supplies a different document id directly to the local Studio.
  function scoped(workspaceId?: string, canvas = false) {
    const path = (
      id: string,
      suffix = '',
      args: Record<string, number | string | boolean | undefined> = {},
    ) => documentPath(id) + suffix + query({ ...args, workspaceId, canvas });
    return {
      async list(
        args: { workspaceId?: string; cursor?: string; deleted?: boolean } = {},
      ): Promise<{ documents: CloudDocumentRow[]; nextCursor?: string }> {
        const value = await call('GET', `/v1/documents${query({ limit: 100, ...args })}`);
        expect(Array.isArray(value.documents) && value.documents.every(isRow));
        return value as unknown as { documents: CloudDocumentRow[]; nextCursor?: string };
      },
      get: (id: string, args: { revision?: number; spec?: boolean } = {}) =>
        documentAnswer('GET', path(id, '', args)),
      async history(
        id: string,
        args: { cursor?: string; limit?: number } = {},
      ): Promise<{ revisions: CloudRevision[]; nextCursor?: string }> {
        const value = await call('GET', path(id, '/revisions', args));
        expect(Array.isArray(value.revisions) && value.revisions.every(isRevision));
        return value as unknown as { revisions: CloudRevision[]; nextCursor?: string };
      },
      write: (
        id: string,
        body: {
          baseRevision: number;
          unlocked?: string[];
          spec: JsonValue;
          summary?: string;
          idempotencyKey: string;
        },
      ) => documentAnswer('POST', path(id, '/revisions'), body),
      restore: (
        id: string,
        body: { baseRevision: number; revision: number; summary?: string; idempotencyKey: string },
      ) => documentAnswer('POST', path(id, '/restore'), body),
      create: (body: {
        spec: JsonValue;
        summary?: string;
        workspaceId?: string;
        idempotencyKey: string;
      }) =>
        documentAnswer(
          'POST',
          '/v1/documents',
          canvas ? { ...body, canvas: true, workspaceId } : body,
        ),
      async presence(id: string): Promise<CloudPresence> {
        const value = await call('POST', path(id, '/presence'), {});
        expect(
          typeof value.role === 'string' &&
            Number.isSafeInteger(value.online) &&
            Number.isSafeInteger(value.headRevision) &&
            Number.isSafeInteger(value.comments) &&
            typeof value.canExport === 'boolean',
        );
        return value as unknown as CloudPresence;
      },
      async layerReviews(id: string): Promise<CloudLayerReview[]> {
        const value = await call('GET', path(id, '/reviews'));
        expect(
          Array.isArray(value.reviews) &&
            value.reviews.every(
              (item) =>
                record(item) &&
                Number.isSafeInteger(item.revision) &&
                typeof item.layerId === 'string' &&
                typeof item.text === 'string' &&
                typeof item.author === 'string' &&
                typeof item.at === 'string',
            ),
        );
        return value.reviews as CloudLayerReview[];
      },
      async comment(
        id: string,
        body: { baseRevision: number; layerId: string; text: string; idempotencyKey: string },
      ) {
        await call('POST', path(id, '/reviews'), body);
      },
      async grant(id: string, userId: string, role: 'viewer' | 'reviewer' | 'editor') {
        await call('POST', path(id, '/grants'), { userId, role, confirm: true });
      },
      async revoke(id: string, userId: string) {
        if (!userId || userId === '.' || userId === '..')
          throw new CloudDocumentError('DOC_BAD_REQUEST', 'Choose a user id.');
        await call('DELETE', path(id, `/grants/${encodeURIComponent(userId)}`));
      },
      async reviews(id: string): Promise<CloudSlideReview[]> {
        const result = await call('GET', path(id, '/reviews'));
        expect(
          Array.isArray(result.reviews) &&
            result.reviews.every(
              (item) =>
                record(item) &&
                Number.isInteger(item.revision) &&
                typeof item.slideId === 'string' &&
                typeof item.text === 'string' &&
                typeof item.at === 'string' &&
                typeof item.author === 'string',
            ),
        );
        return result.reviews as CloudSlideReview[];
      },
      async review(
        id: string,
        body: { baseRevision: number; slideId: string; text: string; idempotencyKey: string },
      ) {
        await call('POST', path(id, '/reviews'), body);
      },
      async export(id: string): Promise<CloudBundle> {
        const value = await call('GET', path(id, '/export'));
        const bundle = value.bundle;
        expect(record(bundle) && Array.isArray(bundle.revisions) && record(bundle.bodies));
        return bundle as unknown as CloudBundle;
      },
    };
  }
  return { ...scoped(), scoped };
}
