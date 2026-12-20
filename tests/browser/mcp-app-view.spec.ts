/**
 * The MCP App view template in a sandboxed iframe harness that plays the host
 * side of the MCP Apps protocol (`ui/initialize`, `ui/notifications/*`, and
 * the proxied `resources/read` and `tools/call`). The harness and the view are
 * served from two different https origins, as a host serves them; the view
 * frames the compiled page in a nested `srcdoc` iframe with no
 * `allow-same-origin`.
 */

import { createHash } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { VIEW_TEMPLATE } from '../../src/mcp/apps/mcp-app-view.js';
import { renderHandleFor } from '../../src/mcp/apps/render-handles.js';
import { compile } from '../../src/render/render.js';

const HOST = 'https://host.test/';
const VIEW = 'https://view.test/view.html';
const SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads';
const SPEC = {
  version: 1,
  meta: { title: 'Quarterly review' },
  blocks: [
    { type: 'hero', title: 'Quarterly review' },
    { type: 'stats', items: [{ label: 'Revenue', value: '$4.2M' }] },
  ],
};

interface Scenario {
  theme?: 'light' | 'dark';
  toolInput?: Record<string, unknown>;
  /** The tool result the host forwards after `ui/notifications/initialized`. */
  result: Record<string, unknown>;
  /** What `resources/read` answers per handle: page text, or a JSON-RPC error. */
  reads: Record<string, { text: string } | { error: Record<string, unknown> }>;
  /** What `tools/call` answers. */
  callResult?: Record<string, unknown>;
}

function renderResult(html: string) {
  const compiled = compile(SPEC, { source: '<spec>' });
  const hex = createHash('sha256').update(html).digest('hex');
  return {
    hex,
    result: {
      content: [{ type: 'text', text: '{"bytes":1}' }],
      structuredContent: {
        title: compiled.ir.meta.title,
        outline: [
          { id: 'n-0dxem7b15w', type: 'hero', heading: 'Quarterly review' },
          { id: 'n-1k2q9vx0aa', type: 'stats' },
        ],
        diagnostics: { error: 0, warning: 0 },
      },
      _meta: {
        'ak-render/view': { version: 1, handle: renderHandleFor(hex), sha256: `sha256:${hex}` },
      },
    },
  };
}

const json = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

function harnessHtml(scenario: Scenario): string {
  return `<!doctype html><html><body>
<iframe id="view" title="view" sandbox="allow-scripts allow-same-origin" src="${VIEW}" style="width:900px;height:900px;border:0"></iframe>
<script>
const scenario = ${json(scenario)};
window.received = [];
const view = document.getElementById('view');
const post = (message) => view.contentWindow.postMessage({ jsonrpc: '2.0', ...message }, 'https://view.test');
window.addEventListener('message', (event) => {
  if (event.source !== view.contentWindow) return;
  const message = event.data;
  window.received.push(message);
  switch (message.method) {
    case 'ui/initialize':
      post({ id: message.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'harness', version: '1' }, hostCapabilities: {}, hostContext: { theme: scenario.theme || 'light' } } });
      break;
    case 'ui/notifications/initialized':
      if (scenario.toolInput) post({ method: 'ui/notifications/tool-input', params: { arguments: scenario.toolInput } });
      post({ method: 'ui/notifications/tool-result', params: scenario.result });
      break;
    case 'resources/read': {
      const answer = scenario.reads[message.params.uri];
      if (answer && answer.error) post({ id: message.id, error: answer.error });
      else if (answer) post({ id: message.id, result: { contents: [{ uri: message.params.uri, mimeType: 'text/html', text: answer.text }] } });
      else post({ id: message.id, error: { code: -32602, message: 'resource not found' } });
      break;
    }
    case 'tools/call':
      post({ id: message.id, result: scenario.callResult });
      break;
  }
});
</script></body></html>`;
}

async function open(page: Page, scenario: Scenario): Promise<void> {
  await page.route(HOST, (route) =>
    route.fulfill({ contentType: 'text/html', body: harnessHtml(scenario) }),
  );
  await page.route(VIEW, (route) =>
    route.fulfill({ contentType: 'text/html', body: VIEW_TEMPLATE.text }),
  );
  await page.goto(HOST);
}

const received = (page: Page) =>
  page.evaluate(() => (window as unknown as { received: { method?: string }[] }).received);

test.describe('MCP App view', () => {
  test('initializes, reads the handle, verifies it and frames the page', async ({ page }) => {
    const html = compile(SPEC, { source: '<spec>' }).html;
    const { hex, result } = renderResult(html);
    await open(page, { result, reads: { [renderHandleFor(hex)]: { text: html } } });

    const view = page.frameLocator('#view');
    await expect(view.locator('#status')).toHaveText('Verified');
    await expect(view.locator('h1#title')).toHaveText('Quarterly review');
    await expect(view.locator('#outline-summary')).toHaveText('Outline (2 blocks)');
    // Heading-less blocks show a readable type, never an internal id.
    await expect(view.locator('#outline-list li')).toHaveText(['Quarterly reviewHero', 'Stats']);
    await expect(view.locator('#outline-list')).not.toContainText('n-');
    const nested = view.locator('#frame iframe');
    await expect(nested).toHaveAttribute('sandbox', SANDBOX);
    await expect(view.frameLocator('#frame iframe').locator('h1')).toHaveText('Quarterly review');

    const methods = (await received(page)).map((message) => message.method);
    expect(methods[0]).toBe('ui/initialize');
    expect(methods).toContain('ui/notifications/initialized');
    expect(methods).toContain('resources/read');

    // The page runs in an opaque origin: it cannot reach the view's document.
    const pageFrame = page.frames().find((frame) => frame.url() === 'about:srcdoc');
    expect(pageFrame).toBeDefined();
    const reach = await pageFrame?.evaluate(() => {
      try {
        return window.parent.document === null ? 'null' : 'reachable';
      } catch {
        return 'blocked';
      }
    });
    expect(reach).toBe('blocked');
  });

  test('follows the host theme', async ({ page }) => {
    const html = compile(SPEC, { source: '<spec>' }).html;
    const { hex, result } = renderResult(html);
    await open(page, { theme: 'dark', result, reads: { [renderHandleFor(hex)]: { text: html } } });
    const view = page.frameLocator('#view');
    await expect(view.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(view.locator('#status')).toHaveText('Verified');
    // The frame carries the host theme as its color-scheme, which CSS Color
    // Adjustment makes the page's preferred scheme (Firefox applies it;
    // Chromium still follows the system), without changing the page's bytes.
    await expect(view.locator('#frame iframe')).toHaveCSS('color-scheme', 'dark');
  });

  test('switches the frame when the host theme changes', async ({ page }) => {
    const html = compile(SPEC, { source: '<spec>' }).html;
    const { hex, result } = renderResult(html);
    await open(page, { theme: 'light', result, reads: { [renderHandleFor(hex)]: { text: html } } });
    const view = page.frameLocator('#view');
    await expect(view.locator('#frame iframe')).toHaveCSS('color-scheme', 'light');
    await page.evaluate(() => {
      const frame = document.getElementById('view') as HTMLIFrameElement;
      frame.contentWindow?.postMessage(
        {
          jsonrpc: '2.0',
          method: 'ui/notifications/host-context-changed',
          params: { theme: 'dark' },
        },
        'https://view.test',
      );
    });
    await expect(view.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(view.locator('#frame iframe')).toHaveCSS('color-scheme', 'dark');
  });

  test('sizes the frame from the outline, within the viewport', async ({ page }) => {
    const html = compile(SPEC, { source: '<spec>' }).html;
    const { hex, result } = renderResult(html);
    await open(page, { result, reads: { [renderHandleFor(hex)]: { text: html } } });
    const view = page.frameLocator('#view');
    await expect(view.locator('#status')).toHaveText('Verified');
    const height = await view.locator('#frame iframe').evaluate((frame) => frame.clientHeight);
    // hero + stats: well under the old fixed 640px, never above 80% of the view.
    expect(height).toBeLessThan(640);
    expect(height).toBeLessThanOrEqual(900 * 0.8);
    const sizes = (await received(page)).filter(
      (message) => message.method === 'ui/notifications/size-changed',
    );
    expect(sizes.length).toBeGreaterThan(0);
  });

  test('refuses bytes that do not match their checksum', async ({ page }) => {
    const html = compile(SPEC, { source: '<spec>' }).html;
    const { hex, result } = renderResult(html);
    await open(page, { result, reads: { [renderHandleFor(hex)]: { text: `${html}tampered` } } });
    const view = page.frameLocator('#view');
    await expect(view.locator('#status')).toHaveText('Not shown');
    await expect(view.locator('#notice-text')).toHaveText(/changed after it was made/u);
    await expect(view.locator('#notice-text')).not.toContainText('checksum');
    await expect(view.locator('#frame iframe')).toHaveCount(0);
  });

  test('shows the outline and Render again for an expired handle with replayed input', async ({
    page,
  }) => {
    const html = compile(SPEC, { source: '<spec>' }).html;
    const old = renderResult('<!doctype html><title>gone</title>');
    const fresh = renderResult(html);
    const toolInput = { spec: SPEC, out: 'page.html' };
    await open(page, {
      toolInput,
      result: old.result,
      reads: {
        [renderHandleFor(old.hex)]: {
          error: { code: -32602, message: 'expired', data: { code: 'RENDER_EXPIRED' } },
        },
        [renderHandleFor(fresh.hex)]: { text: html },
      },
      callResult: fresh.result,
    });
    const view = page.frameLocator('#view');
    await expect(view.locator('#status')).toHaveText('Expired');
    await expect(view.locator('#outline-summary')).toHaveText('Outline (2 blocks)');
    const again = view.getByRole('button', { name: 'Render again' });
    await expect(again).toBeVisible();
    await again.click();
    await expect(view.locator('#status')).toHaveText('Verified');
    await expect(view.locator('#notice')).toBeHidden();
    const call = (await received(page)).find((message) => message.method === 'tools/call') as {
      params?: unknown;
    };
    expect(call.params).toEqual({ name: 'render', arguments: toolInput });
  });

  test('asks to render again in chat when no tool input was replayed', async ({ page }) => {
    const old = renderResult('<!doctype html><title>gone</title>');
    await open(page, {
      result: old.result,
      reads: {
        [renderHandleFor(old.hex)]: {
          error: { code: -32602, message: 'expired', data: { code: 'RENDER_EXPIRED' } },
        },
      },
    });
    const view = page.frameLocator('#view');
    await expect(view.locator('#notice-text')).toContainText('Ask in the chat');
    await expect(view.getByRole('button', { name: 'Render again' })).toBeHidden();
    await expect(view.locator('#outline')).toBeVisible();
  });
});
