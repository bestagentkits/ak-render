import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import {
  AUDIT_SESSION_GUARDRAILS,
  adaptPuppeteerBrowser,
  browserRenderingLauncher,
  type PuppeteerPageLike,
  type PuppeteerRequestLike,
} from '../../apps/cloud/src/browser-rendering-audit.js';
import {
  AUDIT_ORIGIN,
  type RouteLike,
  serveVirtualPage,
} from '../../src/audit/ui-audit-browser.js';

/** A puppeteer page that records what the driver asks of it. */
function fakePage(): {
  page: PuppeteerPageLike;
  calls: [string, unknown][];
  emit: (event: string, value: unknown) => void;
} {
  const calls: [string, unknown][] = [];
  const listeners = new Map<string, ((value: never) => void)[]>();
  const record =
    (name: string) =>
    async (value?: unknown): Promise<void> => {
      calls.push([name, value]);
    };
  const page: PuppeteerPageLike = {
    setRequestInterception: record('setRequestInterception'),
    setJavaScriptEnabled: record('setJavaScriptEnabled'),
    setBypassServiceWorker: record('setBypassServiceWorker'),
    setViewport: record('setViewport'),
    emulateMediaType: record('emulateMediaType'),
    emulateMediaFeatures: record('emulateMediaFeatures'),
    emulateTimezone: record('emulateTimezone'),
    createCDPSession: async () => ({
      send: async (method: string, params?: object) => {
        calls.push([method, params]);
      },
    }),
    on: (event, listener) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    goto: async (url) => calls.push(['goto', url]),
    evaluate: async (fn, arg) => fn(arg),
  };
  const emit = (event: string, value: unknown): void => {
    for (const listener of listeners.get(event) ?? []) listener(value as never);
  };
  return { page, calls, emit };
}

function fakeRequest(url: string): PuppeteerRequestLike & { answers: unknown[] } {
  const answers: unknown[] = [];
  return {
    answers,
    url: () => url,
    canBeIntercepted: () => !url.startsWith('data:'),
    respond: async (response) => {
      answers.push({ respond: response });
    },
    abort: async (code) => {
      answers.push({ abort: code });
    },
  };
}

async function openPage(options: Record<string, unknown>) {
  const fake = fakePage();
  const browser = adaptPuppeteerBrowser({
    createBrowserContext: async () => ({ newPage: async () => fake.page, close: async () => {} }),
    close: async () => {},
  });
  const context = await browser.newContext(options);
  const blocked: string[] = [];
  await context.route('**/*', (route: RouteLike) =>
    serveVirtualPage(route, '<!doctype html><p>page</p>', undefined, {
      blocked: (url) => blocked.push(url),
    }),
  );
  const page = await context.newPage();
  return { ...fake, page, blocked };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Browser Run audit driver', () => {
  it('applies the context options the audit core asks for before any request', async () => {
    const { calls } = await openPage({
      viewport: { width: 375, height: 812 },
      javaScriptEnabled: false,
      colorScheme: 'dark',
      reducedMotion: 'no-preference',
      deviceScaleFactor: 1,
      locale: 'en-US',
      timezoneId: 'UTC',
    });
    expect(calls).toEqual([
      ['setViewport', { width: 375, height: 812, deviceScaleFactor: 1 }],
      ['setJavaScriptEnabled', false],
      ['setBypassServiceWorker', true],
      [
        'emulateMediaFeatures',
        [
          { name: 'prefers-color-scheme', value: 'dark' },
          { name: 'prefers-reduced-motion', value: 'no-preference' },
        ],
      ],
      ['emulateTimezone', 'UTC'],
      ['Emulation.setLocaleOverride', { locale: 'en-US' }],
      ['setRequestInterception', true],
    ]);
  });

  it('serves only the inline page and blocks every other request', async () => {
    const { emit, blocked } = await openPage({});
    const page = fakeRequest(`${AUDIT_ORIGIN}/`);
    const asset = fakeRequest(`${AUDIT_ORIGIN}/photo.png`);
    const remote = fakeRequest('https://example.com/font.woff2');
    const inline = fakeRequest('data:font/woff2;base64,AAAA');
    for (const request of [page, asset, remote, inline]) emit('request', request);
    await flush();
    expect(page.answers).toEqual([
      {
        respond: {
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><p>page</p>',
        },
      },
    ]);
    // No baseDir on the Worker: a relative asset is a 404, never a file read.
    expect(asset.answers).toEqual([
      { respond: { status: 404, contentType: 'text/plain', body: 'not found' } },
    ]);
    expect(remote.answers).toEqual([{ abort: 'blockedbyclient' }]);
    // A data: URL cannot be intercepted and is not a network request.
    expect(inline.answers).toEqual([]);
    expect(blocked).toEqual(['https://example.com/font.woff2']);
  });

  it('maps emulateMedia and viewport changes, and refuses evidence screenshots', async () => {
    const { page, calls } = await openPage({});
    calls.length = 0;
    await page.emulateMedia({ media: 'print', colorScheme: 'light', reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 794, height: 1123 });
    expect(calls).toEqual([
      ['emulateMediaType', 'print'],
      [
        'emulateMediaFeatures',
        [
          { name: 'prefers-color-scheme', value: 'light' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ],
      ],
      ['setViewport', { width: 794, height: 1123, deviceScaleFactor: 1 }],
    ]);
    await expect(page.screenshot({ path: 'x.png', fullPage: true, timeout: 1 })).rejects.toThrow(
      'local CLI',
    );
  });

  it('launches one session with every outbound connection denied', async () => {
    const launches: unknown[] = [];
    const binding = {
      quickAction: async () => new Response(null),
      fetch: async () => new Response(null),
    };
    const launch = browserRenderingLauncher(binding, async (endpoint, options) => {
      launches.push({ same: endpoint === binding, options });
      return { createBrowserContext: async () => ({}), close: async () => {} };
    });
    const browser = await launch();
    await browser.close();
    expect(launches).toEqual([{ same: true, options: { guardrails: { allowedDomains: [] } } }]);
    expect(AUDIT_SESSION_GUARDRAILS.allowedDomains).toEqual([]);
  });
});

describe('Worker bundle', () => {
  it('bundles the Browser Run driver and never Playwright', async () => {
    const result = await build({
      entryPoints: ['apps/cloud/src/index.ts'],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'browser'],
      mainFields: ['browser', 'module', 'main'],
      external: ['node:*'],
      metafile: true,
      logLevel: 'silent',
      outdir: 'unused',
    });
    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs.some((path) => path.includes('@cloudflare/puppeteer'))).toBe(true);
    expect(inputs.filter((path) => /playwright/iu.test(path))).toEqual([]);
    const imports = Object.values(result.metafile.outputs).flatMap((output) =>
      output.imports.map((entry) => entry.path),
    );
    expect(imports.filter((path) => /playwright/iu.test(path))).toEqual([]);
  }, 60_000);
});
