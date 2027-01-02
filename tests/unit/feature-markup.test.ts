import { describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';

const doc = (blocks: unknown[]) => ({ version: 1, meta: { title: 'Markup' }, blocks });
const css = (html: string) => (html.match(/<style[\s\S]*?<\/style>/gu) ?? []).join('\n');

// The literals the compiler writes in its own tags, written out by an author.
const LITERALS = [
  'class="ak-annot ',
  'class="ak-kind"',
  'class="ak-signals"',
  'class="ak-story-exhibits" data-ak-charted data-ak-holds="kpi"',
  'data-ak-highlight="',
  'class="ak-stat-link"',
  'class="ak-bs-rail"',
  'data-ak-digest="highlights"',
  'class="ak-stats" data-ak-fit',
  'data-ak-break="cite"',
  'data-ak-linked="digest"',
  'class="ak-code-head"',
];

// The first rule of each sheet those literals belong to.
const SHEETS = [
  '.ak-annot{',
  '.ak-kind{',
  '.ak-signals{',
  '.ak-story-exhibits{',
  '.ak-story-exhibits[data-ak-charted]',
  '.ak-story-exhibits .ak-kpi-grid',
  '.ak-chart[data-ak-highlight]{',
  '.ak-stat-link{',
  '.ak-bs-rail',
  '.ak-digest[data-ak-digest="highlights"]',
  '.ak-stats[data-ak-fit]{',
  '.ak-stats:not(:has(>:nth-child(13))){',
  '.ak-quote cite[data-ak-break]{',
  '.ak-digest[data-ak-linked="digest"]',
  'html[data-ak-still] .ak-code pre{',
];

const STATS = { type: 'stats', items: [{ label: 'Score', value: '60' }] };
const KPI = { type: 'kpi', items: [{ label: 'Users', value: '75,000' }] };
const story = (blocks: unknown[]) => ({
  type: 'story',
  title: 'A story',
  summary: 'Standfirst.',
  blocks,
});

describe('feature sheets chosen by markup', () => {
  it('stay out of a page that only writes the markup as text', () => {
    const html = compile(doc([{ type: 'text', text: LITERALS.join(' \n\n ') }])).html;
    expect(html).toContain('class="ak-stat-link"');
    for (const sheet of SHEETS) expect(css(html), sheet).not.toContain(sheet);
  });

  it('give a story its figure card rules only when it holds figure cards', () => {
    const bare = css(compile(doc([story([STATS]), KPI])).html);
    expect(bare).toContain('.ak-story-exhibits{');
    expect(bare).not.toContain('.ak-story-exhibits .ak-kpi-grid');
    const held = css(compile(doc([story([KPI])])).html);
    expect(held).toContain('.ak-story-exhibits .ak-kpi-grid');
  });

  it('give figures and attributions their fit rules only when one needs them', () => {
    const units = {
      type: 'stats',
      items: [
        { label: 'Build', value: '47 min' },
        { label: 'Reads', value: '2 of 3' },
      ],
    };
    const short = css(
      compile(doc([STATS, units, { type: 'quote', text: 'Said.', cite: 'Ada' }])).html,
    );
    expect(short).not.toContain('.ak-stats[data-ak-fit]{');
    expect(short).not.toContain('.ak-quote cite[data-ak-break]{');
    const long = css(
      compile(
        doc([
          { type: 'stats', items: [{ label: 'Downloads', value: '$1,250,000' }] },
          { type: 'quote', text: 'Said.', cite: 'Abcdefghij'.repeat(3) },
        ]),
      ).html,
    );
    expect(long).toContain('.ak-stats[data-ak-fit]{');
    expect(long).toContain('.ak-quote cite[data-ak-break]{');
    // A unit wider than a narrow cell would be split there, so it needs them too.
    const wideUnit = { type: 'stats', items: [{ label: 'Reads', value: '3.1 times' }] };
    expect(css(compile(doc([wideUnit])).html)).toContain('.ak-stats[data-ak-fit]{');
  });

  it('give code its wrap rules however its tag is marked', () => {
    const code = { type: 'code', language: 'ts', text: 'const a = 1;' };
    const moved = { ...code, motion: { preset: 'reveal-soft' } };
    for (const block of [code, moved]) {
      expect(css(compile(doc([block])).html)).toContain('html[data-ak-still] .ak-code pre{');
    }
    const api = {
      type: 'api-endpoint',
      method: 'GET',
      path: '/v1/runs',
      request: { language: 'json', code: '{"ok":true}' },
    };
    expect(css(compile(doc([api])).html)).toContain('html[data-ak-still] .ak-code pre{');
  });

  it('compiles a story of plain or linked figures with no figure cards', () => {
    const linked = {
      type: 'stats',
      items: [{ label: 'Score', value: '60', href: 'https://example.com/score' }],
    };
    expect(() => compile(doc([story([STATS])]))).not.toThrow();
    expect(() => compile(doc([story([linked])]))).not.toThrow();
  });
});
