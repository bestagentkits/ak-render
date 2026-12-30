import { describe, expect, it, vi } from 'vitest';

const launched: (string | undefined)[] = [];

// An installed browser that exists but cannot start, as Ubuntu's snap stub.
vi.mock('../../src/audit/browser-discovery.js', () => ({
  findBrowser: async () => ({ source: 'installed', path: '/usr/bin/stub', exists: true }),
  // No Playwright build on disk: its default is started with no path.
  browserCandidates: async () => [],
}));
vi.mock('playwright-core', () => ({
  chromium: {
    launch: async (options: { executablePath?: string }) => {
      launched.push(options.executablePath);
      if (options.executablePath !== undefined) throw new Error('snap stub');
      return {
        newContext: () => Promise.reject(new Error('enough')),
        close: async () => {},
      };
    },
  },
}));

const { auditUi } = await import('../../src/audit/ui-audit.js');

const PAGE = {
  version: 1,
  meta: { title: 'Fallback' },
  blocks: [{ type: 'text', text: 'Body.' }],
};

describe('the audit browser', () => {
  it("falls back to Playwright's when the installed one will not start", async () => {
    const report = await auditUi(PAGE, { preset: 'publication' });
    expect(launched).toEqual(['/usr/bin/stub', undefined]);
    expect(report.findings.map((item) => item.rule)).not.toContain('audit/browser-unavailable');
  });

  it('uses a browser the caller named, or reports it', async () => {
    launched.length = 0;
    const report = await auditUi(PAGE, { preset: 'publication', executablePath: '/opt/mine' });
    expect(launched).toEqual(['/opt/mine']);
    const found = report.findings.find((item) => item.rule === 'audit/browser-unavailable');
    expect(found?.fix).toContain('browser path you gave');
  });
});
