import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { auditUiQuick } from '../../src/audit/ui-audit.js';
import { uiAuditPlan } from '../../src/audit/ui-audit-browser.js';
import {
  asPrintLegibility,
  editorialProbeFor,
  hiddenCitationFindings,
} from '../../src/audit/ui-audit-editorial-measured.js';
import { type UiAuditReport, uiAuditFails, uiFinding } from '../../src/audit/ui-audit-report.js';
import { UI_AUDIT_RUBRIC_VERSIONS, UI_RULE_IDS, UI_RULES } from '../../src/audit/ui-audit-rules.js';
import { run } from '../../src/cli.js';
import { AUDIT_UI_QUICK_TOOL } from '../../src/mcp/mcp-tool-definitions.js';

const dir = fileURLToPath(new URL('../../fixtures/editorial-rubric', import.meta.url));
const pagesDir = fileURLToPath(new URL('../../fixtures/pages', import.meta.url));

interface Golden {
  version: number;
  fixtures: Record<string, { quick: string[]; publication: string[] }>;
}
const golden = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as Golden;

/** A fixture as audit input: a parsed spec, or the page text for HTML. */
function input(name: string): unknown {
  const text = readFileSync(join(dir, name), 'utf8');
  return name.endsWith('.html') ? text : parse(text);
}

function editorialOf(report: UiAuditReport): string[] {
  return report.findings
    .filter((finding) => finding.rule.startsWith('editorial/'))
    .map((finding) => `${finding.severity} ${finding.rule} ${finding.path}`)
    .sort();
}

describe('editorial rubric registry', () => {
  const rules = UI_RULE_IDS.flatMap((id) => (id.startsWith('editorial/') ? [UI_RULES[id]] : []));

  it('marks every editorial rule with the rubric and a kind', () => {
    expect(rules.length).toBeGreaterThanOrEqual(12);
    for (const rule of rules) {
      expect(rule?.rubric, rule?.id).toBe('editorial');
      expect(['objective', 'advisory'], rule?.id).toContain(rule?.kind);
    }
  });

  it('never lets an advisory rule fail the default error gate', () => {
    for (const rule of rules) {
      if (rule?.kind === 'advisory') expect(rule.severity, rule.id).not.toBe('error');
    }
  });

  it('versions the golden corpus with the rubric', () => {
    expect(golden.version).toBe(UI_AUDIT_RUBRIC_VERSIONS.editorial);
  });
});

describe('editorial rubric golden corpus (structural)', () => {
  it('covers every fixture in the gallery', () => {
    const files = readdirSync(dir).filter((name) => /\.(yaml|html)$/u.test(name));
    expect(files.sort()).toEqual(Object.keys(golden.fixtures).sort());
  });

  for (const [name, expected] of Object.entries(golden.fixtures)) {
    it(name, () => {
      const report = auditUiQuick(input(name), { source: name, rubric: 'editorial' });
      expect(report.rubric).toEqual({ id: 'editorial', version: 1 });
      expect(editorialOf(report)).toEqual([...expected.quick].sort());
      // Findings name a block and carry evidence and a fix.
      for (const finding of report.findings) {
        expect(finding.evidence.length, finding.rule).toBeGreaterThan(0);
        expect(finding.fix.length, finding.rule).toBeGreaterThan(20);
      }
    });
  }

  it('passes the default gate on every advisory-only fixture', () => {
    for (const name of Object.keys(golden.fixtures)) {
      if (name.endsWith('.html')) continue;
      const report = auditUiQuick(input(name), { source: name, rubric: 'editorial' });
      expect(uiAuditFails(report, 'error'), name).toBe(false);
      for (const finding of report.findings) {
        if (UI_RULES[finding.rule]?.kind === 'advisory') expect(finding.advisory).toBe(true);
      }
    }
  });

  it('is deterministic', () => {
    for (const name of Object.keys(golden.fixtures)) {
      const once = auditUiQuick(input(name), { source: name, rubric: 'editorial' });
      const twice = auditUiQuick(input(name), { source: name, rubric: 'editorial' });
      expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
    }
  });

  it('adds nothing to a report that did not ask for the rubric', () => {
    const report = auditUiQuick(input('bad-flat-grid.yaml'));
    expect(report.rubric).toBeUndefined();
    expect(editorialOf(report)).toEqual([]);
  });

  it('finds nothing structural on the newspaper front page fixture', () => {
    const spec = parse(readFileSync(join(pagesDir, 'newspaper-frontpage.yaml'), 'utf8'));
    expect(editorialOf(auditUiQuick(spec, { rubric: 'editorial' }))).toEqual([]);
  });
});

describe('editorial rubric measured rules (no browser)', () => {
  it('measures attribution on the phone screen, then compares print and no-JS', () => {
    expect(editorialProbeFor(375, 'light', 'screen')?.citations).toBe(true);
    expect(editorialProbeFor(1440, 'light', 'screen')?.measure).toBe(true);
    expect(editorialProbeFor(375, 'light', 'screen')?.measure).toBe(false);
    expect(editorialProbeFor(1440, 'dark', 'screen')).toBeUndefined();
    expect(editorialProbeFor(375, 'light', 'reduced-motion')).toBeUndefined();
    expect(editorialProbeFor(794, 'light', 'print')?.citations).toBe(true);
  });

  it('measures print contrast and small text only with the rubric, adding no check', () => {
    const plain = uiAuditPlan(true);
    const rubric = uiAuditPlan(true, 'editorial');
    expect(rubric).toHaveLength(plain.length);
    const print = rubric.find((check) => check.mode === 'print');
    expect(print?.probe).toMatchObject({ contrast: true, smallText: true });
    expect(plain.find((check) => check.mode === 'print')?.probe.contrast).toBe(false);
  });

  it('reports attribution missing in print as an objective error', () => {
    const screen = [{ nodeId: 'a', selector: 'p.ak-story-meta "Desk"', key: 'a|p|0' }];
    const findings = hiddenCitationFindings(
      screen,
      [],
      { viewport: '794x1123', scheme: 'light', mode: 'print' },
      (location) => ({ path: '$.blocks[0]', nodeId: location.nodeId ?? '' }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: 'editorial/hidden-citation', severity: 'error' });
    expect(findings[0]?.advisory).toBeUndefined();
  });

  it('turns print contrast into an error and print small text into a warning', () => {
    const at = { path: '$', evidence: 'e', viewport: '794x1123', mode: 'print' as const };
    const contrast = asPrintLegibility(uiFinding('ui/text-contrast', { message: 'low', ...at }));
    expect(contrast).toMatchObject({ rule: 'editorial/print-legibility', severity: 'error' });
    const small = asPrintLegibility(uiFinding('ui/small-text', { message: 'small', ...at }));
    expect(small).toMatchObject({ rule: 'editorial/print-legibility', severity: 'warning' });
    const screen = uiFinding('ui/text-contrast', { message: 'low', path: '$', evidence: 'e' });
    expect(asPrintLegibility(screen)).toBe(screen);
  });
});

describe('editorial rubric through the CLI and MCP', () => {
  const capture = () => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      io: {
        stdout: (text: string) => {
          out.push(text);
        },
        stderr: (text: string) => {
          err.push(text);
        },
      },
      out: () => out.join(''),
      err: () => err.join(''),
    };
  };

  it('applies --rubric editorial and names its version', async () => {
    const c = capture();
    expect(
      await run(['audit-ui', join(dir, 'bad-flat-grid.yaml'), '--rubric', 'editorial'], c.io),
    ).toBe(0);
    expect(c.out()).toContain('quick + editorial rubric v1 audit');
    expect(c.out()).toContain('editorial/lead-prominence');
  });

  it('rejects an unknown rubric', async () => {
    const c = capture();
    expect(
      await run(['audit-ui', join(dir, 'bad-flat-grid.yaml'), '--rubric', 'taste'], c.io),
    ).toBe(2);
    expect(c.err()).toContain('--rubric must be one of editorial');
  });

  it('runs the structural rubric on the browser-free MCP tool', async () => {
    const schema = AUDIT_UI_QUICK_TOOL.inputSchema.properties as Record<
      string,
      { enum?: string[] }
    >;
    expect(schema.rubric?.enum).toEqual(['editorial']);
    const result = (await AUDIT_UI_QUICK_TOOL.run(
      { spec: input('bad-buried-lead.yaml'), rubric: 'editorial' },
      undefined,
    )) as { content: { text: string }[] };
    const report = JSON.parse(result.content[0]?.text ?? '') as UiAuditReport;
    expect(report.rubric).toEqual({ id: 'editorial', version: 1 });
    expect(editorialOf(report)).toEqual([
      ...(golden.fixtures['bad-buried-lead.yaml']?.quick ?? []),
    ]);
    expect(() =>
      AUDIT_UI_QUICK_TOOL.run({ spec: input('bad-buried-lead.yaml'), rubric: 'taste' }, undefined),
    ).toThrow('"rubric" must be one of editorial');
  });
});
