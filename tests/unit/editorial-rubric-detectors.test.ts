import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { auditUiQuick } from '../../src/audit/ui-audit.js';
import { MAX_STORIES } from '../../src/audit/ui-audit-editorial.js';
import {
  editorialMeasuredFindings,
  MEASURE_MAX,
  MEASURE_MIN,
} from '../../src/audit/ui-audit-editorial-measured.js';
import type { EditorialProbeResult } from '../../src/audit/ui-audit-editorial-probe.js';
import { uiAuditFails, uiFinding } from '../../src/audit/ui-audit-report.js';
import { AUDIT_HTML_MAX_LENGTH } from '../../src/mcp/mcp-tool-definitions.js';

const corpusDir = fileURLToPath(new URL('../../fixtures/editorial-rubric/corpus', import.meta.url));

/** A page of exactly `AUDIT_HTML_MAX_LENGTH` characters made of `unit` repeated. */
function adversarial(unit: string): string {
  const head = '<!doctype html><html><body>';
  const body = unit.repeat(Math.ceil((AUDIT_HTML_MAX_LENGTH - head.length) / unit.length));
  return (head + body).slice(0, AUDIT_HTML_MAX_LENGTH);
}

describe('editorial rubric structural scan cost', () => {
  for (const [name, unit] of [
    ['unclosed article.ak-story', '<article class="ak-story">x '],
    ['unclosed h1', '<h1>x '],
    ['unclosed story titles', '<article class="ak-story"><h2 class="ak-story-title">x '],
  ] as const) {
    it(`reads ${AUDIT_HTML_MAX_LENGTH} characters of ${name} in under 2 s`, () => {
      const html = adversarial(unit);
      expect(html.length).toBe(AUDIT_HTML_MAX_LENGTH);
      const started = performance.now();
      const report = auditUiQuick(html, { rubric: 'editorial' });
      expect(performance.now() - started).toBeLessThan(2000);
      expect(report.complete).toBe(true);
    }, 30_000);
  }

  it('reads at most MAX_STORIES stories', () => {
    const story = (index: number) =>
      `<article class="ak-story" data-prominence="feature"><h2 class="ak-story-title">Story ${index}</h2></article>`;
    const html = `<!doctype html><h1>Page</h1>${Array.from({ length: MAX_STORIES + 50 }, (_, i) => story(i)).join('')}`;
    const report = auditUiQuick(html, { rubric: 'editorial' });
    const uniform = report.findings.find((finding) => finding.rule === 'editorial/uniform-weight');
    expect(uniform?.evidence).toContain(`run=${MAX_STORIES} `);
  });

  it('ends an unclosed story where the next one opens', () => {
    const html =
      '<!doctype html><h1>Page</h1>' +
      '<article class="ak-story" data-prominence="lead"><h2 class="ak-story-title"><a href="#a">Lead</a></h2>' +
      '<article class="ak-story" data-prominence="feature"><h2 class="ak-story-title">Second</h2><p class="ak-story-meta">Desk</p></article>';
    const report = auditUiQuick(html, { rubric: 'editorial' });
    // The lead keeps its own link and no source; the second story's byline is not borrowed.
    expect(report.findings.map((finding) => finding.rule)).toContain(
      'editorial/reference-visibility',
    );
  });

  it('still reads closed h1s after an unclosed one is skipped', () => {
    const report = auditUiQuick('<!doctype html><h1 class="a"<b>x</b><h1>One</h1><h1>Two</h1>', {
      rubric: 'editorial',
    });
    const duplicate = report.findings.find((finding) => finding.rule === 'editorial/duplicate-h1');
    expect(duplicate?.evidence).toBe('h1=2');
  });
});

describe('stories inside a titled section', () => {
  const headline = 'A headline that runs far past what a brief can carry before it reads as prose';
  const report = auditUiQuick(
    {
      version: 1,
      meta: { title: headline },
      blocks: [
        {
          type: 'section',
          title: 'Markets',
          blocks: [
            {
              type: 'story',
              id: 'nested',
              prominence: 'brief',
              title: headline,
              href: 'https://example.com/a',
            },
          ],
        },
      ],
    },
    { rubric: 'editorial' },
  );
  const about = (rule: string) =>
    report.findings.filter((finding) => finding.rule === rule && finding.nodeId === 'nested');

  it('measures the headline, which renders as an h3', () => {
    expect(about('editorial/long-headline').map((finding) => finding.evidence)).toEqual([
      `prominence=brief length=${headline.length} limit=72`,
    ]);
    expect(about('editorial/duplicate-h1')).toHaveLength(1);
  });

  it('sees that the headline is the only link to a source', () => {
    expect(about('editorial/reference-visibility')).toHaveLength(1);
  });
});

describe('advisory findings', () => {
  it('clamps an advisory finding asked for as an error to a warning', () => {
    const finding = uiFinding('editorial/uniform-weight', {
      severity: 'error',
      message: 'm',
      path: '$',
      evidence: 'e',
    });
    expect(finding).toMatchObject({ severity: 'warning', advisory: true });
  });

  it('keeps an objective error an error', () => {
    const finding = uiFinding('editorial/hidden-citation', {
      severity: 'error',
      message: 'm',
      path: '$',
      evidence: 'e',
    });
    expect(finding.severity).toBe('error');
    expect(finding.advisory).toBeUndefined();
  });
});

describe('editorialMeasuredFindings', () => {
  const at = { viewport: '1440x900', scheme: 'light' as const, mode: 'screen' as const };
  const place = (location: { nodeId?: string }) => ({ path: `$.${location.nodeId ?? 'x'}` });
  const empty = (): EditorialProbeResult => ({
    measure: [],
    tight: [],
    stranded: [],
    citations: [],
  });
  const rules = (result: EditorialProbeResult, width = 1440) =>
    editorialMeasuredFindings(result, width, at, place).map(
      (finding) => `${finding.rule} ${finding.path}`,
    );

  it('reports a heading as large as the h1, and not a smaller one', () => {
    const h1 = { nodeId: 'h', selector: 'h1', size: 40 };
    expect(rules({ ...empty(), h1, strongest: { nodeId: 's', selector: 'h2', size: 40 } })).toEqual(
      ['editorial/weak-h1 $.s'],
    );
    expect(rules({ ...empty(), h1, strongest: { nodeId: 's', selector: 'h2', size: 39 } })).toEqual(
      [],
    );
  });

  it('reports a measure wider than MEASURE_MAX at any width', () => {
    const wide = { nodeId: 'w', selector: 'p', chars: MEASURE_MAX + 1, lines: 4 };
    const fine = { nodeId: 'f', selector: 'p', chars: MEASURE_MAX, lines: 4 };
    expect(rules({ ...empty(), measure: [wide, fine] })).toEqual(['editorial/measure $.w']);
    expect(rules({ ...empty(), measure: [wide] }, 375)).toEqual(['editorial/measure $.w']);
  });

  it('reports a measure narrower than MEASURE_MIN from 768 px, never on a phone', () => {
    const narrow = { nodeId: 'n', selector: 'p', chars: MEASURE_MIN - 1, lines: 9 };
    const fine = { nodeId: 'f', selector: 'p', chars: MEASURE_MIN, lines: 9 };
    expect(rules({ ...empty(), measure: [narrow, fine] }, 768)).toEqual(['editorial/measure $.n']);
    expect(rules({ ...empty(), measure: [narrow] }, 767)).toEqual([]);
    expect(rules({ ...empty(), measure: [narrow] }, 375)).toEqual([]);
  });

  it('reports tight leading with the limit of its role', () => {
    const findings = editorialMeasuredFindings(
      {
        ...empty(),
        tight: [
          { nodeId: 'h', selector: 'h2', ratio: 0.85, heading: true },
          { nodeId: 't', selector: 'p', ratio: 1.2, heading: false },
        ],
      },
      1440,
      at,
      place,
    );
    expect(findings.map((finding) => [finding.rule, finding.evidence])).toEqual([
      ['editorial/tight-line-break', 'h2 line-height/font-size=0.85 limit=0.9'],
      ['editorial/tight-line-break', 'p line-height/font-size=1.2 limit=1.3'],
    ]);
  });

  it('reports a stranded last headline line', () => {
    const findings = editorialMeasuredFindings(
      { ...empty(), stranded: [{ nodeId: 's', selector: 'h3', last: 40, widest: 600 }] },
      1440,
      at,
      place,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: 'editorial/tight-line-break',
      path: '$.s',
      evidence: 'h3 last-line=40px widest-line=600px',
      severity: 'info',
      advisory: true,
    });
  });

  it('reports nothing for an empty measurement', () => {
    expect(rules(empty())).toEqual([]);
  });
});

interface CorpusGolden {
  fixtures: Record<string, { quick: string[]; publication: string[] }>;
}

describe('editorial rubric report corpus (structural)', () => {
  const golden = JSON.parse(readFileSync(join(corpusDir, 'expected.json'), 'utf8')) as CorpusGolden;

  it('pins every corpus spec, at least 12', () => {
    const files = readdirSync(corpusDir).filter((name) => name.endsWith('.yaml'));
    expect(files.length).toBeGreaterThanOrEqual(12);
    expect(files.sort()).toEqual(Object.keys(golden.fixtures).sort());
  });

  for (const [name, expected] of Object.entries(golden.fixtures)) {
    it(name, () => {
      const spec = parse(readFileSync(join(corpusDir, name), 'utf8'));
      const report = auditUiQuick(spec, { source: name, rubric: 'editorial' });
      expect(
        report.findings.map((finding) => `${finding.severity} ${finding.rule} ${finding.path}`),
      ).toEqual(expected.quick);
      expect(uiAuditFails(report, 'error')).toBe(false);
    });
  }
});
