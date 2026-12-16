/**
 * `destination` in `tools/list`: manage durable reports a `publish` with a
 * destination stored. One tool with an `action`, so the listing every session
 * reads grows by one small schema rather than five. Answers carry URLs,
 * versions and hashes, never page bytes. No Node-only import: the Worker
 * bundles this module.
 */

import { DESTINATION_VISIBILITIES } from '../publish/destination/destination-types.js';
import { ToolArgumentError } from './mcp-protocol.js';
import { type McpToolDefinition, REMOTE_MANAGE } from './mcp-tool-definitions.js';

export const DESTINATION_ACTIONS = [
  'list',
  'versions',
  'rollback',
  'visibility',
  'revoke',
] as const;
export type DestinationAction = (typeof DESTINATION_ACTIONS)[number];

/** Actions that change what a URL serves; they need the share grant. */
export const DESTINATION_MUTATIONS: readonly DestinationAction[] = [
  'rollback',
  'visibility',
  'revoke',
];

export const REMOTE_DESTINATION_DEFINITION: McpToolDefinition = {
  name: 'destination',
  annotations: REMOTE_MANAGE,
  description:
    "Durable report destinations. list: configured destinations and their policy. versions: a path's versions and canonicalUrl. rollback: serve an earlier version (default the previous). visibility: private or public. revoke: delete a path, or one superseded version.",
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...DESTINATION_ACTIONS] },
      destination: { type: 'string', description: 'Destination name; not for list.' },
      path: { type: 'string', description: 'Logical path, e.g. ai/2026-10-19.' },
      version: { type: 'string', description: 'A version id from versions (rollback, revoke).' },
      visibility: { type: 'string', enum: [...DESTINATION_VISIBILITIES] },
    },
    required: ['action'],
    additionalProperties: false,
  },
};

export interface DestinationToolArgs {
  action: DestinationAction;
  destination?: string;
  path?: string;
  version?: string;
  visibility?: string;
}

/** Check argument types; values (path grammar, version shape) are checked by the operation. */
export function destinationToolArgs(args: Record<string, unknown>): DestinationToolArgs {
  const action = args.action;
  if (typeof action !== 'string' || !(DESTINATION_ACTIONS as readonly string[]).includes(action)) {
    throw new ToolArgumentError(`"action" must be one of ${DESTINATION_ACTIONS.join(', ')}`);
  }
  const parsed: DestinationToolArgs = { action: action as DestinationAction };
  for (const field of ['destination', 'path', 'version', 'visibility'] as const) {
    const value = args[field];
    if (value === undefined) continue;
    if (typeof value !== 'string') throw new ToolArgumentError(`"${field}" must be a string`);
    parsed[field] = value;
  }
  if (action !== 'list' && (parsed.destination === undefined || parsed.path === undefined)) {
    throw new ToolArgumentError(`"${action}" needs destination and path`);
  }
  if (action === 'visibility' && parsed.visibility === undefined) {
    throw new ToolArgumentError('"visibility" action needs visibility');
  }
  return parsed;
}
