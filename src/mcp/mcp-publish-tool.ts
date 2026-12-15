/**
 * `publish` in `tools/list`: one shared argument contract for both transports.
 *
 * Every MCP client reads the whole tool listing at the start of every session,
 * so this schema stays flat and small: `content` is an open object here, and
 * the intent's full slot schema is what `compose` lists. Arguments are checked
 * here; the workflow itself is `publish()` in `src/publish/`. No Node-only
 * import is allowed; the Worker bundles this module.
 */

import { COMPOSE_INTENTS } from '../compose/compose.js';
import {
  MAX_IDEMPOTENCY_KEY_LENGTH,
  PUBLISH_QUALITIES,
  PUBLISH_VISIBILITIES,
  type PublishQuality,
  type PublishReceipt,
  type PublishVisibility,
} from '../publish/publish-types.js';
import { failure, ToolArgumentError, type ToolResult, text } from './mcp-protocol.js';
import {
  LOCAL_FILE_WRITE,
  type McpToolDefinition,
  REMOTE_PUBLISH,
} from './mcp-tool-definitions.js';

const PUBLISH_PROPERTIES = {
  intent: {
    type: 'string',
    enum: [...COMPOSE_INTENTS],
    description: 'Page kind; use with content.',
  },
  content: { type: 'object', description: "The intent's slots, as compose takes them." },
  spec: {
    description: 'An existing Page Spec (YAML/JSON text or object), instead of intent.',
    anyOf: [{ type: 'string' }, { type: 'object' }],
  },
  theme: { type: 'string', description: 'Optional theme preset.' },
  quality: {
    type: 'string',
    enum: [...PUBLISH_QUALITIES],
    description: 'Default standard (audit errors refuse); strict: no repair, warnings refuse.',
  },
  idempotencyKey: {
    type: 'string',
    maxLength: MAX_IDEMPOTENCY_KEY_LENGTH,
    description: 'Reuse to retry safely: a replay returns the first receipt.',
  },
  retainSpec: { type: 'boolean', description: 'Keep the final spec beside the page.' },
};

const DESCRIPTION =
  'Content to a verified page in one call: compose or validate, safe repair, compile, quick audit, store, read back. Returns a receipt (status, phase, hashes, ';

/** `publish` as the local stdio server runs it: the page goes to a file. */
export const LOCAL_PUBLISH_DEFINITION: McpToolDefinition = {
  name: 'publish',
  annotations: LOCAL_FILE_WRITE,
  description: `${DESCRIPTION}out file, typed failure), never HTML.`,
  inputSchema: {
    type: 'object',
    properties: {
      ...PUBLISH_PROPERTIES,
      out: {
        type: 'string',
        description: '.html file to write, relative to the working directory.',
      },
      specOut: {
        type: 'string',
        description:
          'retainSpec path (.json: JSON, else YAML); overwrites only a Page Spec. Default <name>.spec.yaml.',
      },
    },
    required: ['out'],
    additionalProperties: false,
  },
};

/** `publish` as a remote server runs it: the page is stored behind a URL. */
export const REMOTE_PUBLISH_DEFINITION: McpToolDefinition = {
  name: 'publish',
  annotations: REMOTE_PUBLISH,
  description: `${DESCRIPTION}artifactUrl, expiresAt, typed failure), never HTML. destination+path: a versioned report at a stable canonicalUrl.`,
  inputSchema: {
    type: 'object',
    properties: {
      ...PUBLISH_PROPERTIES,
      visibility: {
        type: 'string',
        enum: [...PUBLISH_VISIBILITIES],
        description:
          'private (default), share (expiring public link) or public (destination only); share and public need the share grant.',
      },
      destination: {
        type: 'string',
        description: 'Configured destination for a durable versioned report; needs path.',
      },
      path: {
        type: 'string',
        description: 'Stable path there, e.g. ai/2026-10-19.',
      },
    },
    additionalProperties: false,
  },
};

export interface PublishToolArgs {
  input: Record<string, unknown>;
  quality: PublishQuality;
  visibility: PublishVisibility;
  idempotencyKey?: string;
  retainSpec: boolean;
  /** A durable destination and its logical path; both or neither. */
  destination?: { name: string; path: string };
}

function optionalEnum<T extends string>(
  args: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const value = args[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new ToolArgumentError(`"${key}" must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

/** Check the arguments both transports share. Input shape is checked by `publish`. */
export function publishToolArgs(args: Record<string, unknown>): PublishToolArgs {
  if (args.retainSpec !== undefined && typeof args.retainSpec !== 'boolean') {
    throw new ToolArgumentError('"retainSpec" must be a boolean');
  }
  const key = args.idempotencyKey;
  if (key !== undefined && typeof key !== 'string') {
    throw new ToolArgumentError('"idempotencyKey" must be a string');
  }
  const name = args.destination;
  const path = args.path;
  if (name !== undefined && typeof name !== 'string') {
    throw new ToolArgumentError('"destination" must be a string');
  }
  if (path !== undefined && typeof path !== 'string') {
    throw new ToolArgumentError('"path" must be a string');
  }
  if ((name === undefined) !== (path === undefined)) {
    throw new ToolArgumentError('"destination" and "path" go together');
  }
  const input: Record<string, unknown> = {};
  for (const field of ['intent', 'content', 'spec', 'theme'] as const) {
    if (args[field] !== undefined) input[field] = args[field];
  }
  return {
    input,
    quality: optionalEnum(args, 'quality', PUBLISH_QUALITIES, 'standard'),
    visibility: optionalEnum(args, 'visibility', PUBLISH_VISIBILITIES, 'private'),
    ...(key === undefined ? {} : { idempotencyKey: key }),
    retainSpec: args.retainSpec === true,
    ...(name === undefined || path === undefined ? {} : { destination: { name, path } }),
  };
}

/** A receipt as a tool result: a failed one is a tool error the model can act on. */
export function receiptResult(receipt: PublishReceipt): ToolResult {
  return receipt.ok ? text(receipt) : failure(receipt);
}
