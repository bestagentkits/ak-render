import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';
import type { Env } from '../../apps/cloud/src/bindings.js';
import { REMOTE_TOOLS, type RemoteMcpContext } from '../../apps/cloud/src/remote-mcp-endpoint.js';
import { auditUi } from '../../src/audit/ui-audit.js';
import { launchPlaywrightChromium } from '../../src/audit/ui-audit-browser.js';
import { localBrowserRendering } from './browser-rendering-shim.js';

/**
 * The remote publication audit against the local CLI's. The remote side is the
 * Worker's own `audit-ui` tool: it runs the shared audit core through the
 * `@cloudflare/puppeteer` driver, here over a Browser Run binding stand-in
 * backed by the same Chromium the local side launches through Playwright, the
 * way `ak-render audit-ui --preset publication --chromium <path>` does. The two
 * reports must be equal apart from `evidenceRef`, which only a local run with
 * an evidence directory writes.
 */

const pagesDir = fileURLToPath(new URL('../../fixtures/pages', import.meta.url));

const BROKEN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Broken</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;background:#ffffff">
  <section data-ak-id="wide"><div style="width:1200px;height:20px;background:#eee">wide</div></section>
  <section data-ak-id="faint"><p style="color:#d0d0d0;background:#ffffff">Barely readable text on white.</p></section>
  <section data-ak-id="remote"><img src="https://example.com/remote.png" alt="Remote"></section>
</body></html>`;

function withoutEvidence(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value), (key, item: unknown) =>
    key === 'evidenceRef' ? undefined : item,
  );
}

async function remoteAudit(
  binding: Env['BROWSER'],
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const tool = REMOTE_TOOLS.find((entry) => entry.name === 'audit-ui');
  if (tool === undefined) throw new Error('no remote audit-ui tool');
  const allow = { limit: async () => ({ success: true }) };
  const context: RemoteMcpContext = {
    env: {
      ENTITLEMENTS_URL: 'https://entitlements.invalid',
      RATE_LIMIT_AUDIT: allow,
      RATE_LIMIT_FREE: allow,
      RATE_LIMIT_VALIDATE: allow,
      BROWSER: binding,
    } as unknown as Env,
    now: new Date(),
    origin: 'https://render.invalid',
    clientIp: '127.0.0.1',
    principal: async () => ({ ok: true, principal: { subject: 'parity', scopes: ['render'] } }),
    requestId: 'parity',
  };
  const result = await tool.run(args, context);
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  return JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown>;
}

test.describe('audit-ui publication preset on Browser Run', () => {
  const executablePath = (): string =>
    test.info().project.use.launchOptions?.executablePath ?? chromium.executablePath();

  for (const [name, args, local] of [
    [
      'plan.yaml',
      { spec: readFileSync(join(pagesDir, 'plan.yaml'), 'utf8'), preset: 'publication' },
      readFileSync(join(pagesDir, 'plan.yaml'), 'utf8'),
    ],
    ['a broken HTML page', { html: BROKEN_PAGE, preset: 'publication' }, BROKEN_PAGE],
  ] as const) {
    test(`matches the local CLI report on ${name}`, async () => {
      test.setTimeout(120_000);
      const path = executablePath();
      const browserRun = localBrowserRendering(path);
      try {
        const remote = await remoteAudit(browserRun.binding, { ...args });
        const expected = await auditUi(local, {
          preset: 'publication',
          baseDir: pagesDir,
          launch: () => launchPlaywrightChromium(path),
        });
        expect(expected.complete, JSON.stringify(expected.findings, null, 2)).toBe(true);
        expect(withoutEvidence(remote)).toEqual(withoutEvidence(expected));
        // One session per audit, acquired with every outbound connection denied.
        expect(browserRun.acquired).toEqual([{ allowedDomains: [] }]);
      } finally {
        browserRun.close();
      }
    });
  }
});
