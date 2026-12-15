/**
 * `live` in `tools/list`: one compact tool for the whole live-preview session
 * contract, so opting in costs one tool definition, not six.
 *
 * The tool is listed only by a server started for live preview
 * (`ak-render mcp --live`); the default stdio server does not carry it, so a
 * client that never asks for live pays no tokens for it and nothing starts a
 * listener. Argument checking lives here; each surface runs the session.
 *
 * No Node-only import is allowed here; the Worker may bundle this module.
 */

import {
  LIVE_LIMITS,
  LIVE_MEDIA_REASONS,
  LIVE_MEDIA_STAGES,
  LIVE_MEDIA_STATES,
  type LiveUpdateInput,
} from '../live/live-contract.js';
import { ToolArgumentError } from './mcp-protocol.js';
import type { McpToolAnnotations, McpToolDefinition } from './mcp-tool-definitions.js';

export const LIVE_ACTIONS = ['start', 'update', 'snapshot', 'finish', 'cancel', 'disable'] as const;
export type LiveAction = (typeof LIVE_ACTIONS)[number];

/**
 * Locally the tool binds a loopback listener and, with `out`, writes the final
 * page to a file: it is not read-only and may replace a file, but it reaches
 * nothing outside the machine.
 */
export const LOCAL_LIVE_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
};

export const LIVE_INSTRUCTIONS =
  'Live preview: live start returns a previewUrl at once (show it to the user), then live update commits each block with JSON Patch ops (baseRevision from the last reply, a fresh idempotencyKey), and live finish writes the final page; live:false or motion:false opts out.';

export const LOCAL_LIVE_DEFINITION: McpToolDefinition = {
  name: 'live',
  annotations: LOCAL_LIVE_ANNOTATIONS,
  description:
    'Live preview session. start: previewUrl at once (title, theme, live:false/motion:false opt out). update: ops at baseRevision, atomic, idempotencyKey; media reports a block file not ready yet (pending, processing, then ready, failed or blocked). snapshot: current spec. finish: final page (out .html). cancel, disable.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...LIVE_ACTIONS] },
      sessionId: { type: 'string' },
      title: { type: 'string' },
      theme: { type: 'string' },
      live: { type: 'boolean' },
      motion: { type: 'boolean' },
      baseRevision: { type: 'integer', minimum: 0 },
      ops: { type: 'array', maxItems: LIVE_LIMITS.opsPerUpdate, items: { type: 'object' } },
      idempotencyKey: { type: 'string', maxLength: LIVE_LIMITS.idempotencyKeyLength },
      media: {
        type: 'array',
        maxItems: LIVE_LIMITS.mediaPerUpdate,
        items: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            state: { type: 'string', enum: [...LIVE_MEDIA_STATES] },
            stage: { type: 'string', enum: [...LIVE_MEDIA_STAGES] },
            reason: { type: 'string', enum: [...LIVE_MEDIA_REASONS] },
            width: { type: 'integer', minimum: 1 },
            height: { type: 'integer', minimum: 1 },
          },
          required: ['key', 'state'],
          additionalProperties: false,
        },
      },
      out: { type: 'string', description: 'finish: .html file to write.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
};

export function liveAction(args: Record<string, unknown>): LiveAction {
  const action = args.action;
  if (typeof action !== 'string' || !(LIVE_ACTIONS as readonly string[]).includes(action)) {
    throw new ToolArgumentError(`"action" must be one of ${LIVE_ACTIONS.join(', ')}`);
  }
  return action as LiveAction;
}

/** The `start` options among the tool arguments. */
export function liveStartArgs(args: Record<string, unknown>): Record<string, unknown> {
  const start: Record<string, unknown> = {};
  for (const key of ['title', 'theme', 'live', 'motion', 'idempotencyKey'] as const) {
    if (args[key] !== undefined) start[key] = args[key];
  }
  return start;
}

export function liveSessionId(args: Record<string, unknown>): string {
  const id = args.sessionId;
  if (typeof id !== 'string' || id === '') throw new ToolArgumentError('"sessionId" is required');
  return id;
}

export function liveUpdateArgs(args: Record<string, unknown>): LiveUpdateInput {
  const baseRevision = args.baseRevision;
  if (typeof baseRevision !== 'number' || !Number.isInteger(baseRevision) || baseRevision < 0) {
    throw new ToolArgumentError('"baseRevision" must be the revision the last reply returned');
  }
  const key = args.idempotencyKey;
  if (typeof key !== 'string' || key === '') {
    throw new ToolArgumentError('"idempotencyKey" is required for update; reuse it only to retry');
  }
  return {
    sessionId: liveSessionId(args),
    baseRevision,
    ops: args.ops,
    idempotencyKey: key,
    ...(args.media === undefined ? {} : { media: args.media as LiveUpdateInput['media'] }),
  };
}
