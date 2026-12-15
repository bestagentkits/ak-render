import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';
import { auditUi } from '../../src/audit/ui-audit.js';
import type { BrowserLike } from '../../src/audit/ui-audit-browser.js';
import type { UiAuditReport } from '../../src/audit/ui-audit-report.js';

const dir = fileURLToPath(new URL('../../fixtures/editorial-rubric', import.meta.url));
const corpusDir = join(dir, 'corpus');

interface Golden {
  fixtures: Record<string, { quick: string[]; publication: string[] }>;
}
const golden = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as Golden;

function launcher(): () => Promise<BrowserLike> {
  const executablePath = test.info().project.use.launchOptions?.executablePath;
  return () =>
    chromium.launch(
      executablePath === undefined ? {} : { executablePath },
    ) as unknown as Promise<BrowserLike>;
}

async function publication(
  baseDir: string,
  name: string,
  evidenceDir?: string,
): Promise<UiAuditReport> {
  return auditUi(readFileSync(join(baseDir, name), 'utf8'), {
    preset: 'publication',
    rubric: 'editorial',
    source: name,
    baseDir,
    launch: launcher(),
    ...(evidenceDir === undefined ? {} : { evidenceDir }),
  });
}

test.describe('editorial rubric golden corpus (publication)', () => {
  for (const [name, expected] of Object.entries(golden.fixtures)) {
    test(name, async () => {
      test.setTimeout(90_000);
      const report = await publication(dir, name);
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

test('each measured detector of bad-measured.html reports on its own element', async () => {
  test.setTimeout(90_000);
  const report = await publication(dir, 'bad-measured.html');
  const lines = report.findings.map((finding) => `${finding.rule} ${finding.evidence}`);
  const has = (rule: string, evidence: RegExp) =>
    expect(
      lines.some((line) => line.startsWith(`${rule} `) && evidence.test(line)),
      `${rule} ${evidence}\n${lines.join('\n')}`,
    ).toBe(true);
  // Leading too tight for running text (the probe's text threshold).
  has('editorial/tight-line-break', /^\S+ p\.tight .*line-height\/font-size=1 limit=1\.3$/u);
  // A stranded last line of a headline.
  has('editorial/tight-line-break', /^\S+ h3 .*last-line=\d+px widest-line=\d+px$/u);
  // Too wide and, from 768 px, too narrow a measure.
  has('editorial/measure', /^\S+ p\.wide .*chars\/line=\d+/u);
  has('editorial/measure', /^\S+ p\.narrow .*chars\/line=\d+/u);
  expect(
    report.findings.some(
      (finding) => finding.viewport === '375x812' && finding.evidence.startsWith('p.narrow'),
    ),
  ).toBe(false);
  has('editorial/weak-h1', /font-size=20px/u);
});

interface CorpusGolden {
  fixtures: Record<string, { quick: string[]; publication: string[] }>;
}
const corpus = JSON.parse(readFileSync(join(corpusDir, 'expected.json'), 'utf8')) as CorpusGolden;

test.describe('editorial rubric report corpus (publication)', () => {
  for (const [name, expected] of Object.entries(corpus.fixtures)) {
    test(name, async () => {
      test.setTimeout(90_000);
      // Screenshots of every check (375/768/1440 light and dark, no-JS, print) are kept as evidence.
      const evidenceDir = test.info().outputPath('evidence');
      const report = await publication(corpusDir, name, evidenceDir);
      const detail = JSON.stringify(report.findings, null, 2);
      expect(report.complete, detail).toBe(true);
      expect(report.checks.every((check) => check.evidenceRef !== undefined)).toBe(true);
      expect(report.counts.error, detail).toBe(0);
      const found = report.findings
        .filter((finding) => finding.severity !== 'info')
        .map((finding) => `${finding.severity} ${finding.rule} ${finding.path}`)
        .sort();
      expect(found, detail).toEqual([...expected.publication].sort());
    });
  }
});
