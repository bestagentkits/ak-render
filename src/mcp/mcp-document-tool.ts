/**
 * The local MCP `document` tool: the same name, actions and `DOC_*` refusals
 * as the hosted tool, on documents kept in one approved directory. It is
 * listed only when `AK_RENDER_DOCUMENTS_DIR` names that directory, so other
 * sessions pay nothing for it. Replies never hold HTML or binary data.
 */

import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createDocumentWorkspace,
  DOCUMENT_ACTIONS,
  type DocumentWorkspace,
} from '../document/document-workspace.js';
import type { McpContext } from './mcp-local-tools.js';
import { failure, type ToolResult, text } from './mcp-protocol.js';
import { LOCAL_FILE_WRITE, type McpTool } from './mcp-tool-definitions.js';

export const DOCUMENTS_DIR_ENV = 'AK_RENDER_DOCUMENTS_DIR';

export interface McpDocuments {
  workspace: DocumentWorkspace;
}

export const DOCUMENT_INSTRUCTIONS =
  'Documents: document edits a saved report with revision checks. get returns an outline; get with blocks reads only those; patch with ops and baseRevision; on DOC_CONFLICT make the next call it names and reapply only your change. On DOC_FILE_INVALID or DOC_FILE_MISSING tell the person; restore only with their yes. restore, undo, recover, replacing the whole document, overwriting a file and an HTML reading copy need confirm: true from the person.';

/** The approved directory from the environment, or a warning why it is off. */
export function documentsFromEnv(
  env: NodeJS.ProcessEnv,
  cwd: string,
  home: string,
  warn: (line: string) => void,
): McpDocuments | undefined {
  const dir = env[DOCUMENTS_DIR_ENV];
  if (dir === undefined || dir === '') return undefined;
  const root = resolve(cwd, dir);
  if (statSync(root, { throwIfNoEntry: false })?.isDirectory() !== true) {
    warn(`ak-render mcp: ${DOCUMENTS_DIR_ENV} is not a directory; the document tool is off\n`);
    return undefined;
  }
  return {
    workspace: createDocumentWorkspace({ root, home, actor: { kind: 'agent', name: 'mcp' } }),
  };
}

// 0 is what a folder that cannot be written shows without recording it.
const WHOLE = { type: 'integer', minimum: 0 };

export const LOCAL_DOCUMENT_TOOL: McpTool<McpContext, Promise<ToolResult>> = {
  name: 'document',
  annotations: LOCAL_FILE_WRITE,
  description:
    'Saved documents with revisions. list, create. get: outline, or named blocks. patch: ops at baseRevision (/blocks/@<id>/title; deck /slides/@<id>/objects/@<id>/text); stale answers DOC_CONFLICT. history, diff, restore (blocks: only those), undo, recover, export to a file. With idempotencyKey a retried write does not save twice: it answers replay: true, without diagnostics; after headMoved, get before writing.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...DOCUMENT_ACTIONS] },
      documentId: { type: 'string', description: 'Id or file path; not for create and list.' },
      baseRevision: { ...WHOLE, description: 'The head you last read (patch, restore, undo).' },
      ops: { type: 'array', items: { type: 'object' }, description: 'JSON Patch ops (patch).' },
      spec: { description: 'A whole Page Spec (create; patch with confirm).' },
      query: { type: 'string', description: 'list: match title, path or text.' },
      blocks: {
        type: 'array',
        items: { type: 'string' },
        description: 'get: block ids to read; restore: bring back only these.',
      },
      includeSpec: { type: 'boolean' },
      dryRun: { type: 'boolean', description: 'patch of a deck: report changes, write nothing.' },
      summary: { type: 'string', maxLength: 200 },
      idempotencyKey: { type: 'string', maxLength: 128 },
      revision: {
        ...WHOLE,
        description: 'get, export: that revision; restore: to bring back. 0: unrecorded.',
      },
      from: WHOLE,
      to: WHOLE,
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      cursor: { type: 'string' },
      out: { type: 'string', description: 'export: .yaml, .json or .html file.' },
      confirm: { type: 'boolean', description: 'Only after the person approves.' },
      allowOverflow: { type: 'boolean', description: 'export: a deck with cut-off content.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  run: async (args, context) => {
    if (context.documents === undefined) return failure('documents are not enabled');
    const answer = await context.documents.workspace.run(args);
    return answer.ok ? text(JSON.stringify(answer)) : failure(JSON.stringify(answer));
  },
};
