import { describe, expect, it } from 'vitest';
import { auditUiQuick } from '../../src/audit/ui-audit.js';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import { compile, validate } from '../../src/index.js';

const doc = (blocks: unknown[], locale = 'en') => ({
  version: 1,
  meta: { title: 'Summary', locale },
  blocks,
});

const html = (blocks: unknown[], locale = 'en') => compile(doc(blocks, locale)).html;
const css = (page: string) =>
  [...page.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gu)].map((match) => match[1]).join('\n');
const body = (page: string) =>
  page.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gu, '');

const story = (id: string, extra: Record<string, unknown> = {}) => ({
  type: 'story',
  id,
  title: `Headline ${id}`,
  summary: 'What happened, in one line.',
  ...extra,
});

const digest = (extra: Record<string, unknown>, items: unknown[]) => ({
  type: 'digest-list',
  id: 'summary',
  title: 'Summary',
  items,
  ...extra,
});

/** The markup of the digest list with id `summary`. */
const listOf = (page: string) => {
  const found = /<section[^>]*data-ak-id="summary"[^>]*>[\s\S]*?<\/section>/u.exec(body(page));
  expect(found).not.toBeNull();
  return found?.[0] ?? '';
};

/** Every headline and bar level of a ranked list, in the order drawn. */
const rows = (markup: string) =>
  [...markup.matchAll(/<li class="ak-digest-item"[^>]*>[\s\S]*?<\/li>/gu)].map(([item]) => [
    /<span class="ak-digest-title-line">(?:<a[^>]*>)?([^<]*)/u.exec(item)?.[1],
    /data-ak-pct="(\d+)"/u.exec(item)?.[1],
  ]);

const VARIANTS = ['briefs', 'highlights', 'ranked'] as const;
const variantSheet = (variant: string) => `.ak-digest[data-ak-digest="${variant}"]`;

describe('digest-list variants', () => {
  const items = [{ title: 'One', href: '#alpha' }, { title: 'Two' }];

  it('keeps the plain list as it was and ships no variant styles', () => {
    const page = html([digest({}, items)]);
    expect(listOf(page)).toContain('<ul class="ak-digest-list">');
    expect(listOf(page)).not.toContain('data-ak-digest');
    for (const variant of VARIANTS) expect(css(page)).not.toContain(variantSheet(variant));
  });

  it.each(VARIANTS)('ships the %s styles only for that variant', (variant) => {
    const page = html([digest({ variant }, items)]);
    expect(listOf(page)).toContain(`data-ak-digest="${variant}"`);
    for (const other of VARIANTS) {
      expect(css(page).includes(variantSheet(other))).toBe(other === variant);
    }
  });

  it('numbers highlights that land on their story and name its category', () => {
    const page = html([
      digest({ variant: 'highlights' }, [
        { title: 'The first thing to know', href: '#alpha' },
        { title: 'A thing with no target' },
      ]),
      story('alpha', { category: 'Models' }),
    ]);
    const list = listOf(page);
    expect(list).toContain('<ol class="ak-digest-list">');
    expect(list).toContain('href="#alpha-title"');
    expect(body(page)).toContain('id="alpha-title"');
    expect(list).toContain('<span class="ak-digest-kicker">Models</span>');
    expect(list.match(/ak-digest-kicker/gu)).toHaveLength(1);
  });

  it('ranks by value, measures each against the largest and says what the bar is', () => {
    const page = html([
      digest({ variant: 'ranked' }, [
        { title: 'Half', value: 630 },
        { title: 'Unmeasured' },
        { title: 'Top', value: 1260 },
        { title: 'Trace', value: 1 },
      ]),
    ]);
    const list = listOf(page);
    expect(list).toContain('<ol class="ak-digest-list">');
    expect(rows(list)).toEqual([
      ['Top', '100'],
      ['Half', '50'],
      ['Trace', '1'],
      ['Unmeasured', undefined],
    ]);
    expect(list).toContain('>1,260</');
    expect(list).toContain('Bars show relative interest within this list.');
    expect(list).toMatch(/class="ak-digest-bar" aria-hidden="true"/u);
  });

  it('prints a ranked value as written, and never as zero', () => {
    const list = listOf(
      html([
        digest({ variant: 'ranked' }, [
          { title: 'Large', value: 1554 },
          { title: 'Tiny', value: 0.000000005 },
        ]),
      ]),
    );
    expect(list).toContain('<span class="ak-digest-value">1,554</span>');
    expect(list).toContain('<span class="ak-digest-value">0.000000005</span>');
  });

  it('draws no level for a single measured item', () => {
    const page = html([
      digest({ variant: 'ranked' }, [{ title: 'Only', value: 40 }, { title: 'Other' }]),
    ]);
    const list = listOf(page);
    expect(list).not.toContain('data-ak-pct');
    expect(list).not.toContain('relative interest');
    expect(list).toContain('>40</');
  });

  it('writes the ranked words and number marks of a Vietnamese page', () => {
    const page = html(
      [
        digest({ variant: 'ranked' }, [
          { title: 'Một', value: 1500 },
          { title: 'Hai', value: 3 },
        ]),
      ],
      'vi',
    );
    const list = listOf(page);
    expect(list).toContain('Độ dài thanh thể hiện mức quan tâm tương đối trong danh sách này.');
    expect(list).toContain('>1.500</');
  });

  it('warns that a value outside a ranked list is not shown', () => {
    const result = validate(doc([digest({}, [{ title: 'One', value: 3 }])]));
    expect(result.ok).toBe(true);
    expect(result.diagnostics.map((item) => [item.severity, item.path])).toEqual([
      ['warning', '$.blocks[0].items[0].value'],
    ]);
  });
});

const layout = (extra: Record<string, unknown>) => ({
  type: 'editorial-layout',
  id: 'front',
  lead: [story('alpha', { prominence: 'lead' })],
  secondary: [story('beta'), story('gamma')],
  aside: [digest({}, [{ title: 'Aside item' }])],
  ...extra,
});
const RAIL = [
  digest({ id: 'points', variant: 'highlights' }, [{ title: 'Point one', href: '#alpha' }]),
  {
    type: 'stats',
    id: 'numbers',
    items: [{ label: 'Score', value: '60%', href: '#beta' }],
  },
];

describe('editorial-layout rail', () => {
  it('leaves a layout without a rail unchanged', () => {
    const page = html([layout({})]);
    expect(page).toContain('data-regions="lead secondary aside"');
    expect(css(page)).not.toContain('.ak-bs-rail');
    expect(body(page)).not.toContain('ak-bs-rail');
  });

  it('puts the rail first and runs the secondary stories under the lead', () => {
    const page = html([layout({ rail: RAIL })]);
    const markup = body(page);
    expect(markup).toContain('data-regions="rail lead aside"');
    expect(markup).not.toContain('ak-bs-secondary');
    const order = [
      'class="ak-bs-rail"',
      'data-ak-id="points"',
      'data-ak-id="numbers"',
      'class="ak-bs-lead"',
      'data-ak-id="alpha"',
      'data-ak-id="beta"',
      'data-ak-id="gamma"',
      'class="ak-bs-aside"',
    ].map((needle) => markup.indexOf(needle));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(css(page)).toContain('.ak-bs-rail{');
    // Reading order is DOM order: the rail adds no `order` declaration.
    const reorders = (text: string) => text.match(/[{;]order:/gu)?.length ?? 0;
    expect(reorders(css(page))).toBe(reorders(css(html([layout({})]))));
  });

  it('is not judged as an outweighed lead, since one column holds both', () => {
    const long = { body: 'word '.repeat(300) };
    const heavy = {
      lead: [story('alpha', { prominence: 'lead' })],
      secondary: [story('beta', long), story('gamma', long)],
    };
    const ruleIds = (extra: Record<string, unknown>) =>
      auditUiQuick(doc([layout({ ...heavy, ...extra })]), {
        rubric: 'editorial',
      }).findings.map((finding) => finding.rule);
    expect(ruleIds({})).toContain('editorial/secondary-density');
    expect(ruleIds({ rail: RAIL })).not.toContain('editorial/secondary-density');
  });

  it('is read first when a deck outline is made from the page', () => {
    const page = doc([
      { type: 'heading', level: 2, text: 'Front' },
      layout({
        lead: [{ type: 'text', text: 'Lead words come second.' }],
        secondary: [],
        aside: [],
        rail: [{ type: 'text', text: 'Rail words come first.' }],
      }),
    ]);
    const outline = JSON.stringify(composeDeckOutline({ report: page, durationMinutes: 5 }));
    expect(outline).toContain('Rail words come first.');
    expect(outline.indexOf('Rail words come first.')).toBeLessThan(
      outline.indexOf('Lead words come second.'),
    );
  });
});

describe('stats item links', () => {
  const stats = (items: unknown[]) => ({ type: 'stats', id: 'numbers', items });

  it('leaves figures without a link unchanged', () => {
    const page = html([stats([{ label: 'Score', value: '60%' }])]);
    expect(body(page)).toContain('<dd>60%</dd>');
    expect(css(page)).not.toContain('.ak-stat-link');
  });

  it('links a figure to its story and names what the figure measures', () => {
    const page = html([
      stats([
        { label: 'Score', value: '60%', href: '#alpha' },
        { label: 'Price', value: '-50%' },
      ]),
      story('alpha'),
    ]);
    expect(body(page)).toContain(
      '<dd data-ak-em="10"><a class="ak-stat-link" href="#alpha-title" rel="noreferrer noopener" aria-label="60%: Score">60%</a></dd>',
    );
    // "-50%" is wider than the narrowest cell, so both figures of the list carry a size.
    expect(body(page)).toContain('<dd data-ak-em="10">-50%</dd>');
    expect(css(page)).toContain('.ak-stat-link{');
    expect(css(page)).toContain('min-height:44px');
  });

  it('refuses a script address', () => {
    const result = validate(
      doc([stats([{ label: 'A', value: '1', href: 'javascript:alert(1)' }])]),
    );
    expect(result.ok).toBe(false);
  });
});
