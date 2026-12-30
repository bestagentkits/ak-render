/**
 * `ak-render mcp`: the compiler as a Model Context Protocol server over stdio.
 *
 * The tools mirror the CLI so an agent follows the same loop either way:
 * `catalog` → `describe` → `validate` → `render`. `render` writes the HTML to a
 * file and returns only a summary, because the point of the compiler is to keep
 * presentation bytes out of the model's context.
 *
 * The transport is newline-delimited JSON-RPC 2.0 on stdin/stdout, implemented
 * without an SDK so the package keeps its single runtime dependency. Protocol
 * routing and tool contracts are shared with the Streamable HTTP transport;
 * this module only frames lines and runs the local tools. Nothing here touches
 * the network.
 */

import { homedir } from 'node:os';
import type { Interface } from 'node:readline';
import { createInterface } from 'node:readline';
import { nodeMemorySampler } from '../profile/node-memory.js';
import { createStageProfiler, type ProfileStage } from '../profile/stage-profile.js';
import { appsSurfaceFromEnv } from './apps/mcp-app-view.js';
import { CANVAS_INSTRUCTIONS, designsFromEnv, LOCAL_CANVAS_TOOL } from './mcp-canvas-tool.js';
import {
  DOCUMENT_INSTRUCTIONS,
  documentsFromEnv,
  LOCAL_DOCUMENT_TOOL,
} from './mcp-document-tool.js';
import { routeMcpMessage, toolCallResponse } from './mcp-json-rpc-dispatch.js';
import {
  LOCAL_INSTRUCTIONS,
  LOCAL_LIVE_INSTRUCTIONS,
  LOCAL_LIVE_TOOLS,
  LOCAL_SKILL_NOTE,
  LOCAL_TOOLS,
  type McpContext,
} from './mcp-local-tools.js';
import { profileSinkFor } from './mcp-profile.js';
import {
  isModernProtocol,
  JSON_RPC_ERRORS,
  type JsonRpcResponse,
  metaProtocolVersion,
  rpcError,
  type ToolResult,
  toolErrorResult,
} from './mcp-protocol.js';
import { SERVED_SKILLS } from './skills/skill-methods.js';

/** Local tools that are a single pipeline stage, keyed by their fixed name. */
const TOOL_STAGES: Readonly<Record<string, ProfileStage>> = {
  validate: 'validate',
  repair: 'repair',
  patch: 'patch',
};

/**
 * Answer one JSON-RPC message. Resolves to `undefined` for notifications and
 * for responses sent to us, which need no reply. Most tools answer at once;
 * `audit-ui` with the publication preset waits for a browser.
 */
export async function handleMcpMessage(
  message: unknown,
  context: McpContext,
): Promise<JsonRpcResponse | undefined> {
  // `live` is listed only by a server started with --live; `document` and
  // `canvas` only when their folder was approved.
  const live = context.live !== undefined;
  const base = live ? LOCAL_LIVE_TOOLS : LOCAL_TOOLS;
  const guide = live ? LOCAL_LIVE_INSTRUCTIONS : LOCAL_INSTRUCTIONS;
  const extra = [
    context.documents && { tool: LOCAL_DOCUMENT_TOOL, note: DOCUMENT_INSTRUCTIONS },
    context.designs && { tool: LOCAL_CANVAS_TOOL, note: CANVAS_INSTRUCTIONS },
  ].filter((entry) => entry !== undefined);
  const route = routeMcpMessage(message, [...base, ...extra.map((entry) => entry.tool)], {
    instructions: [guide, ...extra.map((entry) => entry.note)].join('\n'),
    skillNote: LOCAL_SKILL_NOTE,
    skills: SERVED_SKILLS,
    ...(context.apps === undefined ? {} : { apps: context.apps }),
  });
  if (route.kind === 'silent') return undefined;
  if (route.kind === 'reply') return route.response;
  // A profile covers one call: batch members run concurrently, so each gets
  // its own profiler. The operation is the tool's fixed name, never an argument.
  const profiler =
    context.profile === undefined
      ? undefined
      : createStageProfiler({ operation: route.tool.name, memory: nodeMemorySampler() });
  // The view's data rides on a result only for a client that declared the view.
  const callContext: McpContext = {
    ...context,
    ...(profiler === undefined ? {} : { profiler }),
    ...(route.view === true && context.apps !== undefined ? { view: context.apps } : {}),
  };
  // A tool that is one pipeline stage is timed as that stage; the others time
  // their own stages through the context's profiler.
  const toolStage = TOOL_STAGES[route.tool.name];
  const call = async () => route.tool.run(route.args, callContext);
  let result: ToolResult;
  try {
    result =
      profiler === undefined || toolStage === undefined
        ? await call()
        : await profiler.timeAsync(toolStage, call);
  } catch (error) {
    result = toolErrorResult(error);
  }
  if (profiler !== undefined) {
    // A tool that answers with an error result stopped in its own stage.
    if (result.isError === true && toolStage !== undefined) profiler.fail(toolStage);
    context.profile?.(profiler.report(result.isError ? 'failed' : 'ok'));
  }
  return toolCallResponse(route, result);
}

/** Answer one line of the stdio transport, or resolve to `undefined` for no reply. */
export async function handleMcpLine(
  line: string,
  context: McpContext,
): Promise<string | undefined> {
  if (line.trim() === '') return undefined;
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return JSON.stringify(rpcError(null, JSON_RPC_ERRORS.parse, 'parse error'));
  }
  // Revision 2025-03-26 allows batches: answer each member, omit the silent ones.
  if (Array.isArray(message)) {
    // Revision 2026-07-28 has no batching, so a batch never carries its requests.
    if (
      message.length === 0 ||
      message.some((member) => isModernProtocol(metaProtocolVersion(member)))
    ) {
      return JSON.stringify(rpcError(null, JSON_RPC_ERRORS.invalidRequest, 'invalid request'));
    }
    const responses = (
      await Promise.all(message.map((member) => handleMcpMessage(member, context)))
    ).filter((response) => response !== undefined);
    return responses.length === 0 ? undefined : JSON.stringify(responses);
  }
  const response = await handleMcpMessage(message, context);
  return response === undefined ? undefined : JSON.stringify(response);
}

/**
 * Serve MCP on stdin/stdout until stdin closes. Logs go to stderr only. A
 * reply is written when its call finishes; every reply carries its request id.
 */
export function serveMcp(
  given: McpContext = {
    cwd: process.cwd(),
    home: homedir(),
    ...profileSinkFor(false, (line) => process.stderr.write(line)),
  },
): Interface {
  // The experimental MCP App view is served only with AK_RENDER_MCP_APPS=1.
  const apps = given.apps ?? appsSurfaceFromEnv(process.env);
  const documents =
    given.documents ??
    documentsFromEnv(process.env, given.cwd, given.home, (line) => process.stderr.write(line));
  const designs =
    given.designs ??
    designsFromEnv(process.env, given.cwd, given.home, (line) => process.stderr.write(line));
  const context: McpContext = {
    ...given,
    ...(apps === undefined ? {} : { apps }),
    ...(documents === undefined ? {} : { documents }),
    ...(designs === undefined ? {} : { designs }),
  };
  const lines = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  lines.on('line', (line) => {
    handleMcpLine(line, context).then(
      (response) => {
        if (response !== undefined) process.stdout.write(`${response}\n`);
      },
      (error: unknown) => {
        // Tool failures are already replies; this is a bug in the transport itself.
        process.stderr.write(
          `ak-render mcp: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      },
    );
  });
  return lines;
}

export type { McpContext };
