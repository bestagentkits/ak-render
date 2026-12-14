import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';
import { auditUi } from '../../src/audit/ui-audit.js';
import type { BrowserLike } from '../../src/audit/ui-audit-browser.js';

const dir = fileURLToPath(new URL('../../fixtures/editorial-rubric', import.meta.url));

interface Golden {
  fixtures: Record<string, { quick: string[]; publication: string[] }>;
}
const golden = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as Golden;

test.describe('editorial rubric golden corpus (publication)', () => {
  for (const [name, expected] of Object.entries(golden.fixtures)) {
    test(name, async () => {
      const info = test.info();
      test.setTimeout(90_000);
      const executablePath = info.project.use.launchOptions?.executablePath;
      const launch = () =>
        chromium.launch(
          executablePath === undefined ? {} : { executablePath },
        ) as unknown as Promise<BrowserLike>;
      const report = await auditUi(readFileSync(join(dir, name), 'utf8'), {
        preset: 'publication',
        rubric: 'editorial',
        source: name,
        baseDir: dir,
        launch,
      });
      expect(report.complete, JSON.stringify(report.findings, null, 2)).toBe(true);
      expect(report.rubric).toEqual({ id: 'editorial', version: 1 });
      const found = [
        ...new Set(
          report.findings
            .filter((finding) => finding.rule.startsWith('editorial/'))
            .map((finding) => `${finding.severity} ${finding.rule}`),
        ),
      ].sort();
      expect(found, JSON.stringify(report.findings, null, 2)).toEqual(
        [...expected.publication].sort(),
      );
      // The good pages pass the strictest gate on every check.
      if (name.startsWith('good-')) {
        expect(report.counts, JSON.stringify(report.findings, null, 2)).toEqual({
          error: 0,
          warning: 0,
          info: 0,
        });
      }
    });
  }
});
