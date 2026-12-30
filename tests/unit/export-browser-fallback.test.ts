import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const launched: (string | undefined)[] = [];
const state = vi.hoisted(() => ({ source: 'installed' }));

// An installed browser that exists but cannot start, as Ubuntu's snap stub.
vi.mock('../../src/audit/browser-discovery.js', () => ({
  findBrowser: async (explicit?: string) => ({
    source: explicit === undefined ? state.source : 'flag',
    path: explicit ?? '/usr/bin/stub',
    exists: true,
  }),
  browserCandidates: async () => [
    { source: 'installed', path: '/usr/bin/stub', exists: true },
    { source: 'playwright', path: '/managed/chrome', exists: true },
  ],
}));
vi.mock('playwright-core', () => ({
  chromium: {
    launch: async (options: { executablePath?: string }) => {
      launched.push(options.executablePath);
      if (options.executablePath !== '/managed/chrome') throw new Error('snap stub');
      return {
        version: () => '1',
        newPage: () => Promise.reject(new Error('enough')),
        close: async () => {},
      };
    },
  },
}));

const { exportPage, launchExportBrowser } = await import('../../src/export/page-export.js');

const dir = mkdtempSync(join(tmpdir(), 'ak-render-export-fallback-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  launched.length = 0;
  state.source = 'installed';
});

const run = (executablePath?: string) =>
  exportPage({
    html: '<!doctype html><p>x',
    format: 'png',
    out: join(dir, 'page.png'),
    ...(executablePath === undefined ? {} : { executablePath }),
  });

describe('the export browser', () => {
  it("falls back to Playwright's when the installed one will not start", async () => {
    // Past the launch: the stand-in page is what fails.
    await expect(run()).rejects.toMatchObject({ code: 'capture-failed' });
    expect(launched).toEqual(['/usr/bin/stub', '/managed/chrome']);
  });

  it('reports the browser that started', async () => {
    const { choice } = await launchExportBrowser(undefined, 10_000);
    expect(choice).toMatchObject({ source: 'playwright', path: '/managed/chrome' });
  });

  it('never replaces a browser the caller named', async () => {
    await expect(run('/opt/mine')).rejects.toMatchObject({
      code: 'browser-unavailable',
      message: expect.stringContaining('/opt/mine did not start'),
    });
    expect(launched).toEqual(['/opt/mine']);

    launched.length = 0;
    state.source = 'env';
    await expect(run()).rejects.toMatchObject({ code: 'browser-unavailable' });
    expect(launched).toEqual(['/usr/bin/stub']);
  });
});
