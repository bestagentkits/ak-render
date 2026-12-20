/**
 * The experimental MCP App view (ADR 0005, issue #293) on the stdio server.
 *
 * With the flag off (no `apps` state) every answer is what it was before the
 * view existed, even for a client that declares the extension. With it on,
 * only a client that declares `io.modelcontextprotocol/ui` with
 * `text/html;profile=mcp-app` gets `_meta.ui` on `render`, the `ui://`
 * template, render handles and the view's result data, in both eras, while
 * `skill://` stays modern-only and compiled bytes never change.
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  APP_MIME_TYPE,
  APPS_EXTENSION,
  appsSurfaceFromEnv,
  createAppsSurface,
  RENDER_EXPIRED,
  renderStructuredContent,
  VIEW_RESULT_META_KEY,
  VIEW_TEMPLATE,
  VIEW_UI_META,
  VIEW_URI,
} from '../../src/mcp/apps/mcp-app-view.js';
import { createRenderHandleStore, renderHandleFor } from '../../src/mcp/apps/render-handles.js';
import { RESOURCE_ERROR_CODES } from '../../src/mcp/capability-manifest.js';
import { routeMcpMessage } from '../../src/mcp/mcp-json-rpc-dispatch.js';
import type { McpContext } from '../../src/mcp/mcp-local-tools.js';
import { handleMcpMessage } from '../../src/mcp-server.js';
import { compile } from '../../src/render/render.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MODERN = '2026-07-28';
const UI_CAPS = { extensions: { [APPS_EXTENSION]: { mimeTypes: [APP_MIME_TYPE] } } };
const SKILL_URI = 'skill://ak-render/SKILL.md';
const SPEC = {
  version: 1,
  meta: { title: 'App view' },
  blocks: [
    { type: 'hero', title: 'App view' },
    { type: 'stats', items: [{ label: 'Blocks', value: '2' }] },
  ],
};
const OTHER_SPEC = { ...SPEC, meta: { title: 'Another page' } };
const ADAPTER_IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*['"`][^'"`]*mcp\/apps\//u;

// biome-ignore lint/suspicious/noExplicitAny: assertions walk arbitrary JSON-RPC replies.
type RpcBody = Record<string, any>;

function workdir(): string {
  return mkdtempSync(join(tmpdir(), 'ak-render-app-view-'));
}

function modern(method: string, params: Record<string, unknown> = {}, caps: object = UI_CAPS) {
  return {
    jsonrpc: '2.0',
    id: 1,
    method,
    params: {
      ...params,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': MODERN,
        'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
        'io.modelcontextprotocol/clientCapabilities': caps,
      },
    },
  };
}

function legacy(method: string, params: Record<string, unknown> = {}) {
  return { jsonrpc: '2.0', id: 1, method, params };
}

const initialize = (capabilities: object) =>
  legacy('initialize', {
    protocolVersion: '2025-11-25',
    capabilities,
    clientInfo: { name: 'test', version: '1.0.0' },
  });

async function send(message: unknown, context: McpContext): Promise<RpcBody> {
  return (await handleMcpMessage(message, context)) as RpcBody;
}

function stripServerInfo(body: RpcBody): RpcBody {
  return JSON.parse(JSON.stringify(body));
}

describe('MCP App view: flag off', () => {
  it('answers a declaring client exactly as one that declares nothing', async () => {
    const cwd = workdir();
    const context: McpContext = { cwd, home: cwd };
    for (const method of ['tools/list', 'server/discover', 'resources/list']) {
      const declared = await send(modern(method, {}, UI_CAPS), context);
      const plain = await send(modern(method, {}, {}), context);
      expect(stripServerInfo(declared)).toEqual(stripServerInfo(plain));
      expect(JSON.stringify(declared)).not.toContain(VIEW_URI);
    }
    const tools = await send(modern('tools/list'), context);
    expect(tools.result.cacheScope).toBe('public');
    expect(tools.result.tools.every((tool: RpcBody) => tool._meta === undefined)).toBe(true);

    const init = await send(initialize(UI_CAPS), context);
    expect(init.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect((await send(legacy('resources/list'), context)).error.code).toBe(-32601);
    expect((await send(modern('resources/read', { uri: VIEW_URI }), context)).error.code).toBe(
      -32602,
    );

    const rendered = await send(
      modern('tools/call', { name: 'render', arguments: { spec: SPEC, out: 'page.html' } }),
      context,
    );
    expect(rendered.result.structuredContent).toBeUndefined();
    expect(Object.keys(rendered.result._meta)).toEqual(['io.modelcontextprotocol/serverInfo']);
  });

  it('reads the flag from the environment, on only for the exact value 1', () => {
    expect(appsSurfaceFromEnv({})).toBeUndefined();
    expect(appsSurfaceFromEnv({ AK_RENDER_MCP_APPS: '0' })).toBeUndefined();
    expect(appsSurfaceFromEnv({ AK_RENDER_MCP_APPS: 'true' })).toBeUndefined();
    expect(appsSurfaceFromEnv({ AK_RENDER_MCP_APPS: '1' })).toMatchObject({ legacyUi: false });
  });
});

describe('MCP App view: flag on, modern era', () => {
  it('links render to the view only for a declaring client, privately cached', async () => {
    const cwd = workdir();
    const context: McpContext = { cwd, home: cwd, apps: createAppsSurface() };
    const declared = await send(modern('tools/list'), context);
    const linked = declared.result.tools.filter((tool: RpcBody) => tool._meta !== undefined);
    expect(linked.map((tool: RpcBody) => tool.name)).toEqual(['render']);
    expect(linked[0]._meta).toEqual({ ui: { resourceUri: VIEW_URI } });
    expect(declared.result.cacheScope).toBe('private');

    const plain = await send(modern('tools/list', {}, {}), context);
    expect(plain.result.cacheScope).toBe('private');
    expect(plain.result.tools.every((tool: RpcBody) => tool._meta === undefined)).toBe(true);
    // Only the link differs between the two variants.
    const unlink = (tools: RpcBody[]) => tools.map(({ _meta: _drop, ...rest }) => rest);
    expect(unlink(declared.result.tools)).toEqual(plain.result.tools);

    // A client that declares the extension without the view's MIME type gets no link.
    const otherMime = await send(
      modern('tools/list', {}, { extensions: { [APPS_EXTENSION]: { mimeTypes: ['text/html'] } } }),
      context,
    );
    expect(JSON.stringify(otherMime)).not.toContain(VIEW_URI);
  });

  it('lists and reads the template with _meta.ui on both', async () => {
    const cwd = workdir();
    const context: McpContext = { cwd, home: cwd, apps: createAppsSurface() };
    const list = await send(modern('resources/list'), context);
    const view = list.result.resources.find((entry: RpcBody) => entry.uri === VIEW_URI);
    expect(view).toMatchObject({ mimeType: APP_MIME_TYPE, _meta: { ui: VIEW_UI_META } });
    expect(view._meta.ui.csp).toEqual({
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
    });
    expect(list.result.resources.some((entry: RpcBody) => entry.uri === SKILL_URI)).toBe(true);
    expect(list.result.cacheScope).toBe('private');
    // A client without the view lists skills only, still privately.
    const plain = await send(modern('resources/list', {}, {}), context);
    expect(JSON.stringify(plain)).not.toContain(VIEW_URI);
    expect(plain.result.cacheScope).toBe('private');

    const read = await send(modern('resources/read', { uri: VIEW_URI }), context);
    expect(read.result.contents).toEqual([
      {
        uri: VIEW_URI,
        mimeType: APP_MIME_TYPE,
        text: VIEW_TEMPLATE.text,
        _meta: { ui: VIEW_UI_META },
      },
    ]);
    expect(read.result.cacheScope).toBe('public');
    // Skills still read on the modern era.
    const skill = await send(modern('resources/read', { uri: SKILL_URI }), context);
    expect(skill.result.contents[0].uri).toBe(SKILL_URI);
  });

  it('keeps content and compiled bytes, adds an outline and a readable handle', async () => {
    const offDir = workdir();
    const onDir = workdir();
    const args = { spec: SPEC, out: 'page.html' };
    const off = await send(modern('tools/call', { name: 'render', arguments: args }), {
      cwd: offDir,
      home: offDir,
    });
    const context: McpContext = { cwd: onDir, home: onDir, apps: createAppsSurface() };
    const on = await send(modern('tools/call', { name: 'render', arguments: args }), context);

    const html = readFileSync(join(onDir, 'page.html'), 'utf8');
    expect(html).toBe(readFileSync(join(offDir, 'page.html'), 'utf8'));
    expect(html).toBe(compile(SPEC, { source: '<spec>' }).html);
    // The model's text is unchanged, apart from the out path. Compare parsed
    // JSON: on Windows the path is escaped inside the text, so a plain string
    // replace of the directory would not match.
    const withoutOut = (text: string) => ({ ...JSON.parse(text), out: undefined });
    expect(withoutOut(on.result.content[0].text)).toEqual(withoutOut(off.result.content[0].text));

    const structured = on.result.structuredContent;
    expect(structured).toEqual(renderStructuredContent(compile(SPEC, { source: '<spec>' })));
    expect(structured.title).toBe('App view');
    expect(structured.outline.map((entry: RpcBody) => entry.type)).toEqual(['hero', 'stats']);
    expect(structured.outline[0].heading).toBe('App view');
    expect(structured.diagnostics).toEqual({ error: 0, warning: 0 });
    expect(JSON.stringify(structured)).not.toMatch(/<[a-z!]/iu);
    expect(JSON.stringify(structured)).not.toContain('blocks');

    const hex = createHash('sha256').update(html).digest('hex');
    expect(on.result._meta[VIEW_RESULT_META_KEY]).toEqual({
      version: 1,
      handle: renderHandleFor(hex),
      sha256: `sha256:${hex}`,
    });
    expect(on.result._meta['io.modelcontextprotocol/serverInfo']).toBeDefined();

    const read = await send(modern('resources/read', { uri: renderHandleFor(hex) }), context);
    expect(read.result.contents).toEqual([
      { uri: renderHandleFor(hex), mimeType: 'text/html', text: html },
    ]);
    expect(read.result.cacheScope).toBe('private');

    // A client without the view gets today's result from the same server.
    const plain = await send(
      modern('tools/call', { name: 'render', arguments: args }, {}),
      context,
    );
    expect(plain.result.structuredContent).toBeUndefined();
    expect(plain.result._meta[VIEW_RESULT_META_KEY]).toBeUndefined();
  });

  it('refuses an evicted or unknown handle with RENDER_EXPIRED', async () => {
    const cwd = workdir();
    const context: McpContext = {
      cwd,
      home: cwd,
      apps: createAppsSurface(createRenderHandleStore({ capacity: 1 })),
    };
    const first = await send(
      modern('tools/call', { name: 'render', arguments: { spec: SPEC, out: 'a.html' } }),
      context,
    );
    await send(
      modern('tools/call', { name: 'render', arguments: { spec: OTHER_SPEC, out: 'b.html' } }),
      context,
    );
    const handle = first.result._meta[VIEW_RESULT_META_KEY].handle;
    const expired = await send(modern('resources/read', { uri: handle }), context);
    expect(expired.result).toBeUndefined();
    expect(expired.error).toMatchObject({
      code: -32602,
      data: { code: RENDER_EXPIRED, uri: handle },
    });
    expect(RENDER_EXPIRED).toBe(RESOURCE_ERROR_CODES.renderExpired);
    const unknown = await send(
      modern('resources/read', { uri: renderHandleFor('0'.repeat(64)) }),
      context,
    );
    expect(unknown.error.data.code).toBe(RENDER_EXPIRED);
  });

  it('declares resources in server/discover on a view surface without skills', () => {
    const route = (apps?: ReturnType<typeof createAppsSurface>) => {
      const answer = routeMcpMessage(modern('server/discover'), [], {
        instructions: 'test',
        ...(apps === undefined ? {} : { apps }),
      });
      if (answer.kind !== 'reply') throw new Error(`unexpected route ${answer.kind}`);
      return (answer.response as RpcBody).result;
    };
    expect(route(createAppsSurface()).capabilities).toEqual({ tools: {}, resources: {} });
    expect(route().capabilities).toEqual({ tools: {} });
  });
});

describe('MCP App view: flag on, legacy era', () => {
  it('serves only the view and handles to a client that declared it', async () => {
    const cwd = workdir();
    const context: McpContext = { cwd, home: cwd, apps: createAppsSurface() };
    const init = await send(initialize(UI_CAPS), context);
    expect(init.result.capabilities).toEqual({ tools: { listChanged: false }, resources: {} });

    const tools = await send(legacy('tools/list'), context);
    expect(tools.result.tools.find((tool: RpcBody) => tool.name === 'render')._meta).toEqual({
      ui: { resourceUri: VIEW_URI },
    });
    expect(tools.result.cacheScope).toBeUndefined();

    const list = await send(legacy('resources/list'), context);
    expect(list.result.resources.map((entry: RpcBody) => entry.uri)).toEqual([VIEW_URI]);
    expect(list.result.cacheScope).toBeUndefined();
    const view = await send(legacy('resources/read', { uri: VIEW_URI }), context);
    expect(view.result.contents[0].text).toBe(VIEW_TEMPLATE.text);

    const rendered = await send(
      legacy('tools/call', { name: 'render', arguments: { spec: SPEC, out: 'page.html' } }),
      context,
    );
    const handle = rendered.result._meta[VIEW_RESULT_META_KEY].handle;
    const page = await send(legacy('resources/read', { uri: handle }), context);
    expect(page.result.contents[0].text).toBe(readFileSync(join(cwd, 'page.html'), 'utf8'));

    // Skills stay a modern-only surface: neither listed nor readable here.
    const skill = await send(legacy('resources/read', { uri: SKILL_URI }), context);
    expect(skill.error.code).toBe(-32602);
    expect(skill.error.data).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain('skill://');
  });

  it('answers a legacy client that declared nothing exactly as before', async () => {
    const cwd = workdir();
    const context: McpContext = { cwd, home: cwd, apps: createAppsSurface() };
    const init = await send(initialize({}), context);
    expect(init.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect((await send(legacy('resources/list'), context)).error.code).toBe(-32601);
    expect((await send(legacy('resources/read', { uri: VIEW_URI }), context)).error.code).toBe(
      -32601,
    );
    const tools = await send(legacy('tools/list'), context);
    expect(JSON.stringify(tools)).not.toContain(VIEW_URI);
  });
});

describe('render handle store', () => {
  const hex = (n: number) => n.toString(16).padStart(64, '0');

  it('evicts the least recently used page by count and by size', () => {
    const store = createRenderHandleStore({ capacity: 2 });
    const a = store.put(hex(1), 'a');
    store.put(hex(2), 'b');
    expect(store.read(a)).toBe('a');
    store.put(hex(3), 'c');
    expect(store.read(a)).toBe('a');
    expect(store.read(renderHandleFor(hex(2)))).toBeUndefined();
    expect(store.size).toBe(2);

    const bounded = createRenderHandleStore({ capacity: 10, maxBytes: 5 });
    bounded.put(hex(1), 'abc');
    bounded.put(hex(2), 'def');
    expect(bounded.read(renderHandleFor(hex(1)))).toBeUndefined();
    // A page larger than the bound is still kept alone, so its own read works.
    const big = bounded.put(hex(3), 'too large');
    expect(bounded.read(big)).toBe('too large');
    expect(bounded.size).toBe(1);
  });

  it('refuses keys that are not a hex SHA-256 and reads nothing for malformed handles', () => {
    const store = createRenderHandleStore();
    expect(() => store.put('nope', 'x')).toThrow(TypeError);
    expect(store.read('ak-render-render://nope')).toBeUndefined();
    expect(store.read(VIEW_URI)).toBeUndefined();
  });
});

describe('MCP App view boundary', () => {
  it('embeds the template byte for byte with its digest', () => {
    const bytes = readFileSync(join(ROOT, 'src/mcp/apps/view/render-view.html'));
    expect(VIEW_TEMPLATE.text).toBe(bytes.toString('utf8'));
    expect(VIEW_TEMPLATE.size).toBe(bytes.length);
    expect(VIEW_TEMPLATE.sha256).toBe(`sha256:${createHash('sha256').update(bytes).digest('hex')}`);
  });

  it('frames the page with exactly the stored-page sandbox tokens, never same-origin', () => {
    expect(VIEW_TEMPLATE.text).toContain(
      "'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads'",
    );
    expect(VIEW_TEMPLATE.text).not.toContain('allow-same-origin');
    expect(VIEW_TEMPLATE.text).not.toContain('innerHTML');
    expect(VIEW_TEMPLATE.text).not.toMatch(/https?:\/\//u);
  });

  it('is imported only from src/mcp: the compiler never imports the adapter', () => {
    const src = join(ROOT, 'src');
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts')) {
          const shown = relative(src, path).split(sep).join('/');
          if (shown.startsWith('mcp/')) continue;
          // Static `from`, side-effect `import '…'` and dynamic `import('…')`.
          if (ADAPTER_IMPORT.test(readFileSync(path, 'utf8'))) offenders.push(shown);
        }
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
  });
});
