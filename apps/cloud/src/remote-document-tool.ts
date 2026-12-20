/**
 * Remote MCP `document`: persistent documents with immutable revisions
 * (`ak-render.document/v1`, ADR 0006). One tool with an `action`, so the
 * listing grows by one schema. Listed only where `DOCUMENTS_ENABLED` is `1`
 * (staging); production never lists it.
 *
 * Every action runs the same service functions as `/v1/documents`, behind the
 * same `authorizeDocument`. Reads count against `validate`, writes against
 * `render`. Answers carry ids, revision numbers, hashes, outlines and (only on
 * request) specs, never HTML. Delete stays on REST: ADR 0006 keeps management
 * actions away from agent tools.
 */

import { failure, text, ToolArgumentError, type ToolResult } from '../../../src/mcp/mcp-protocol.js';
import type { McpToolAnnotations, McpToolDefinition } from '../../../src/mcp/mcp-tool-definitions.js';
import { type DocActor, docRefusal, documentsAvailable, publicRefusal } from './document-contract.js';
import { createFromSpec, type DocAnswer, documentOp, importBundle, listDocuments } from './document-service.js';
import { guard, type RemoteTool } from './remote-mcp-guard.js';

export const DOCUMENT_ACTIONS = [
  'create',
  'list',
  'get',
  'patch',
  'history',
  'diff',
  'restore',
  'undo',
  'export',
  'import',
] as const;
export type DocumentToolAction = (typeof DOCUMENT_ACTIONS)[number];

const READS: readonly DocumentToolAction[] = ['list', 'get', 'history', 'diff', 'export'];

/** Writes append revisions and never replace or delete one; storage is private. */
export const REMOTE_DOCUMENT_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};

const WHOLE = { type: 'integer', minimum: 0 };

export const REMOTE_DOCUMENT_DEFINITION: McpToolDefinition = {
  name: 'document',
  annotations: REMOTE_DOCUMENT_ANNOTATIONS,
  description:
    'Experimental persistent documents with immutable revisions. create: store a spec as revision 1. list: your documents. get: metadata, outline, spec with includeSpec. patch: ops (paths like /blocks/@<id>/title) or a whole spec at baseRevision; a stale base answers DOC_CONFLICT with currentRevision and changedBlocks, so re-read and retry. history, diff (JSON Patch between revisions). restore: bring back revision; undo: back to baseRevision-1; both append. export/import: ak-render.document-export/v1 bundle.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...DOCUMENT_ACTIONS] },
      documentId: { type: 'string', description: 'doc_… id; every action but create, list and import.' },
      baseRevision: { ...WHOLE, description: 'The head you last read (patch, restore, undo).' },
      ops: { type: 'array', items: { type: 'object' }, description: 'RFC 6902 JSON Patch ops (patch).' },
      spec: { description: 'A whole Page Spec (create, or patch instead of ops).', anyOf: [{ type: 'string' }, { type: 'object' }] },
      summary: { type: 'string', maxLength: 200 },
      idempotencyKey: { type: 'string', maxLength: 128 },
      revision: { ...WHOLE, description: 'get: that revision; restore: the one to bring back.' },
      from: WHOLE,
      to: WHOLE,
      includeSpec: { type: 'boolean' },
      cursor: { type: 'string' },
      deleted: { type: 'boolean', description: 'list: deleted documents still inside their restore window.' },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      bundle: { type: 'object', description: 'An export bundle (import).' },
    },
    required: ['action'],
    additionalProperties: false,
  },
};

function actionOf(args: Record<string, unknown>): DocumentToolAction {
  const action = args.action;
  if (typeof action !== 'string' || !(DOCUMENT_ACTIONS as readonly string[]).includes(action)) {
    throw new ToolArgumentError(`"action" must be one of ${DOCUMENT_ACTIONS.join(', ')}`);
  }
  return action as DocumentToolAction;
}

function pick(args: Record<string, unknown>, names: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(names.filter((name) => args[name] !== undefined).map((name) => [name, args[name]]));
}

export const REMOTE_DOCUMENT_TOOL: RemoteTool = {
  ...REMOTE_DOCUMENT_DEFINITION,
  auth: 'render',
  run: async (args, context): Promise<ToolResult> => {
    // Authorize before checking arguments: a caller without a bearer learns
    // only that it needs one.
    const read = (READS as readonly unknown[]).includes(args.action);
    const admitted = await guard(context, 'document', ['render'], read ? 'validate' : 'render');
    if (!admitted.ok) return admitted.result;
    const action = actionOf(args);
    const { env } = context;
    const reply = (value: DocAnswer): ToolResult =>
      value.status >= 400 ? failure({ ...(value.body as object), requestId: context.requestId }) : text(value.body);
    if (!documentsAvailable(env)) {
      return failure({
        ...publicRefusal(docRefusal('DOC_UNAVAILABLE', 'documents are not enabled on this deployment')),
        requestId: context.requestId,
      });
    }
    const principal = admitted.principal;
    const actor: DocActor = { userId: principal.userId ?? '', via: 'agent', client: 'mcp' };
    if (action === 'create') {
      return reply(await createFromSpec(env, principal, actor, pick(args, ['spec', 'summary', 'idempotencyKey'])));
    }
    if (action === 'import') {
      return reply(await importBundle(env, principal, actor, pick(args, ['bundle', 'idempotencyKey'])));
    }
    if (action === 'list') return reply(await listDocuments(env, principal, pick(args, ['cursor', 'limit', 'deleted'])));
    if (typeof args.documentId !== 'string') throw new ToolArgumentError(`"${action}" needs documentId`);
    const id = args.documentId;
    switch (action) {
      case 'get':
        return reply(await documentOp(env, principal, undefined, id, 'get', pick(args, ['revision', 'includeSpec'])));
      case 'history':
        return reply(await documentOp(env, principal, undefined, id, 'history', pick(args, ['cursor', 'limit'])));
      case 'diff':
        return reply(await documentOp(env, principal, undefined, id, 'diff', pick(args, ['from', 'to'])));
      case 'export':
        return reply(await documentOp(env, principal, undefined, id, 'export'));
      case 'patch':
        return reply(
          await documentOp(env, principal, actor, id, 'write', pick(args, ['baseRevision', 'ops', 'spec', 'summary', 'idempotencyKey'])),
        );
      case 'restore':
        return reply(
          await documentOp(env, principal, actor, id, 'restore', pick(args, ['baseRevision', 'revision', 'summary', 'idempotencyKey'])),
        );
      default: {
        // undo: bring back the revision before the head the caller read.
        const base = args.baseRevision;
        if (typeof base !== 'number' || !Number.isSafeInteger(base) || base < 2) {
          throw new ToolArgumentError('"undo" needs baseRevision of 2 or more: the head you last read');
        }
        return reply(
          await documentOp(env, principal, actor, id, 'restore', {
            ...pick(args, ['summary', 'idempotencyKey']),
            baseRevision: base,
            revision: base - 1,
            ...(args.summary === undefined ? { summary: `Undo revision ${base}` } : {}),
          }),
        );
      }
    }
  },
};
