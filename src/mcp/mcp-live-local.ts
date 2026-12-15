/**
 * The local `live` tool: the session registry runs in the MCP server process
 * and the viewer routes on a loopback listener that starts on the first
 * `live start`, never before. Only `ak-render mcp --live` lists the tool.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createLocalAssetCheck } from '../assets/local-asset-check.js';
import { createModelResolver } from '../assets/model-assets.js';
import { createPointCloudResolver } from '../assets/point-cloud-assets.js';
import { isLiveFailure } from '../live/live-contract.js';
import { type LocalLiveServer, startLocalLiveServer } from '../live/live-local-server.js';
import { LIVE_DECLINED_NEXT, type LiveFinalStore } from '../live/live-registry.js';
import { buildThemeCatalog } from '../theme/theme-catalog.js';
import {
  LOCAL_LIVE_DEFINITION,
  liveAction,
  liveSessionId,
  liveStartArgs,
  liveUpdateArgs,
} from './mcp-live-tool.js';
import { failure, ToolArgumentError, type ToolResult, text } from './mcp-protocol.js';
import type { McpTool } from './mcp-tool-definitions.js';

/** The single local writer: the person running the server. */
const LOCAL_OWNER = 'local';

/** Holds the lazily started loopback server for one MCP server process. */
export interface LocalLiveHost {
  server(): Promise<LocalLiveServer>;
  close(): Promise<void>;
}

export function createLocalLiveHost(cwd: string, home: string, port = 0): LocalLiveHost {
  let started: Promise<LocalLiveServer> | undefined;
  return {
    server: () => {
      started ??= startLocalLiveServer({
        port,
        assetDir: cwd,
        compileOptions: {
          themeCatalog: buildThemeCatalog({ cwd, home, discovery: true }),
          modelResolver: createModelResolver(cwd),
          pointCloudResolver: createPointCloudResolver(cwd),
          localAssetCheck: createLocalAssetCheck(cwd),
        },
      });
      return started;
    },
    close: async () => {
      if (started !== undefined) await (await started).close();
    },
  };
}

function fileStore(path: string): LiveFinalStore {
  return {
    put: async (_id, html) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, html, 'utf8');
      return { location: path };
    },
    read: async (location) => readFileSync(location, 'utf8'),
  };
}

function reply(value: unknown): ToolResult {
  return isLiveFailure(value) ? failure(value) : text(value);
}

export interface LiveToolContext {
  cwd: string;
  live?: LocalLiveHost;
}

export const LOCAL_LIVE_TOOL: McpTool<LiveToolContext, Promise<ToolResult>> = {
  ...LOCAL_LIVE_DEFINITION,
  run: async (args, context) => {
    const host = context.live;
    if (host === undefined)
      throw new ToolArgumentError('live preview is not enabled; start the server with --live');
    const action = liveAction(args);
    if (action === 'start') {
      // An opt-out answers without starting the listener at all.
      if (args.live === false) {
        return text({ live: false, source: 'request', next: LIVE_DECLINED_NEXT });
      }
      const server = await host.server();
      return reply(await server.registry.start(LOCAL_OWNER, liveStartArgs(args)));
    }
    const server = await host.server();
    const registry = server.registry;
    switch (action) {
      case 'update':
        return reply(registry.update(LOCAL_OWNER, liveUpdateArgs(args)));
      case 'snapshot': {
        const revision = typeof args.baseRevision === 'number' ? args.baseRevision : undefined;
        return reply(registry.snapshot(LOCAL_OWNER, liveSessionId(args), revision));
      }
      case 'finish': {
        let store: LiveFinalStore | undefined;
        if (args.out !== undefined) {
          if (typeof args.out !== 'string' || !/\.html?$/iu.test(args.out)) {
            throw new ToolArgumentError('"out" must end in .html or .htm');
          }
          store = fileStore(resolve(context.cwd, args.out));
        }
        return reply(await registry.finish(LOCAL_OWNER, liveSessionId(args), store));
      }
      case 'cancel':
        return reply(registry.cancel(LOCAL_OWNER, liveSessionId(args)));
      default:
        return reply(registry.disable(LOCAL_OWNER, liveSessionId(args)));
    }
  },
};
