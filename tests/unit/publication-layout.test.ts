import { describe, expect, it } from 'vitest';
import {
  digestEstimate,
  storiesUnderLead,
  storyHeight,
} from '../../src/blocks/editorial/column-balance.js';
import { composeSpec } from '../../src/index.js';
import { compile } from '../../src/render/render.js';

const page = (blocks: string) => `version: 1
meta:
  title: Layout fixture
theme:
  preset: newspaper
policy:
  network: deny
blocks:
${blocks}`;

const SUMMARY = 'A standfirst long enough to give the story a few printed lines. '.repeat(4).trim();

const BARE = { title: 40, text: 200, body: false, picture: false };

const frontPage = (secondary: number, lead = '') =>
  page(`  - type: editorial-layout
    lead:
      - { type: story, id: lead, prominence: lead, title: Short lead${lead} }
    secondary:
${Array.from({ length: secondary }, (_, i) => `      - { type: story, id: second-${i + 1}, title: Story ${i + 1}, summary: '${SUMMARY}' }`).join('\n')}
`);

/** Story ids in the order the markup places them, split by column. */
function columns(html: string): string[][] {
  const lead = html.indexOf('<div class="ak-bs-lead">');
  const secondary = html.indexOf('<div class="ak-bs-secondary">');
  const ids = (part: string) =>
    [...part.matchAll(/<article [^>]*data-ak-id="([^"]+)"/gu)].map((match) => match[1] ?? '');
  return [ids(html.slice(lead, secondary)), ids(html.slice(secondary))];
}

describe('publication layouts', () => {
  it('moves the first secondary stories under a lead far shorter than its neighbour', () => {
    const [lead = [], secondary = []] = columns(compile(frontPage(5)).html);
    expect(lead.length).toBeGreaterThan(1);
    expect(secondary.length).toBeGreaterThan(0);
    // Reading order is the authored order.
    expect([...lead, ...secondary]).toEqual([
      'lead',
      'second-1',
      'second-2',
      'second-3',
      'second-4',
      'second-5',
    ]);
  });

  it('leaves a balanced front page, or a lone secondary story, as written', () => {
    expect(columns(compile(frontPage(1)).html)[0]).toEqual(['lead']);
    const story = { title: 60, text: 600, body: true, picture: false };
    const short = storyHeight({ ...story, text: 150 }, false);
    expect(storiesUnderLead([storyHeight(story, true)], [short, short])).toBe(0);
  });

  it('lets the rail choose the move but never ask for one', () => {
    const lead = [storyHeight({ title: 40, text: 200, body: false, picture: false }, true)];
    const short = storyHeight({ title: 60, text: 80, body: false, picture: false }, false);
    const secondary = [short, short, short, short];
    expect(storiesUnderLead(lead, secondary)).toBe(1);
    expect(storiesUnderLead(lead, secondary, [digestEstimate(4, 600)])).toBe(2);
    // Lead and second column are close enough: a short rail moves nothing.
    const longer = [storyHeight({ title: 40, text: 800, body: false, picture: false }, true)];
    const brief = storyHeight({ title: 60, text: 40, body: false, picture: false }, false);
    expect(storiesUnderLead(longer, [brief, brief, brief], [digestEstimate(2, 200)])).toBe(0);
  });

  it('counts the blocks, notes and signals a lead story holds', () => {
    const moved = (extra: string) =>
      (columns(compile(frontPage(3, extra)).html)[0]?.length ?? 0) - 1;
    const bare = moved('');
    expect(bare).toBeGreaterThan(0);
    const chart =
      ", blocks: [{ type: chart, kind: bar, labels: [A, B, C], series: [{ label: S, values: [3, 2, 1] }] }, { type: stats, items: [{ label: Score, value: '60' }, { label: Price, value: '3' }] }]";
    expect(moved(chart)).toBeLessThan(bare);
    const notes = `, why: '${SUMMARY} ${SUMMARY}', caveat: '${SUMMARY}', status: [new]`;
    expect(moved(notes)).toBeLessThan(bare);
    const count = '{ source: Forum, value: 554, basis: reported }';
    const signals = `, signals: [${[count, count, count, count].join(', ')}]`;
    expect(storyHeight({ ...BARE, signals: 4 }, true).flow).toBeGreaterThan(
      storyHeight(BARE, true).flow,
    );
    expect(moved(`${notes}${signals}`)).toBeLessThanOrEqual(moved(notes));
  });

  it('reads a composed front page the way its composer planned it', () => {
    const story = (title: string) => ({ title, url: 'https://example.com/a', summary: SUMMARY });
    const { spec, diagnostics } = composeSpec({
      intent: 'news-digest',
      content: {
        issue: { name: 'Today' },
        stories: [
          {
            ...story('Lead'),
            figures: [
              { label: 'Score', value: '60' },
              { label: 'Price', value: '3' },
            ],
            compare: {
              title: 'Index',
              items: [
                { label: 'A', value: 3 },
                { label: 'B', value: 2 },
              ],
            },
            why: SUMMARY,
          },
          // With the lead, as many as the front page takes: none falls to a topic section.
          ...[1, 2, 3].map((n) => story(`Story ${n}`)),
        ],
      },
    });
    expect(diagnostics).toEqual([]);
    type Region = { type: string; id: string }[];
    const blocks = (spec?.blocks ?? []) as unknown as {
      type: string;
      lead: Region;
      secondary: Region;
    }[];
    const layout = blocks.find((block) => block.type === 'editorial-layout');
    const planned = (region: Region = []) =>
      region.filter((block) => block.type === 'story').map((block) => block.id);
    const [lead, secondary] = columns(compile(spec).html);
    expect(lead).toEqual(planned(layout?.lead));
    expect(secondary).toEqual(planned(layout?.secondary));
  });

  it('gives no drop cap to a body that opens with a label', () => {
    const body = (text: string) =>
      compile(page(`  - { type: story, prominence: lead, title: T, body: '${text}' }\n`)).html;
    expect(body('Why it matters: prices fall.')).toContain('<p data-ak-opening="label">Why');
    expect(body('Vì sao đáng chú ý: giá giảm.')).toContain('<p data-ak-opening="label">');
    expect(body('Prices fell today. Why: demand.')).toContain('<p>Prices fell today.');
  });

  it('gives a long broadsheet callout a readable measure and a steady left edge', () => {
    const { html } = compile(page(`  - { type: callout, title: Note, text: '${SUMMARY}' }\n`));
    const broadsheet = 'html[data-r-skin="broadsheet"] .ak-block:is(.ak-callout,.ak-alert) p';
    expect(html).toContain(`${broadsheet}{max-width:var(--ak-measure);overflow-wrap:anywhere}`);
    expect(html).toContain(`${broadsheet}:not(.ak-label){text-align:start}`);
  });

  it('keeps a spaced dash in the masthead with the words before it', () => {
    const html = compile(
      page(`  - { type: publication-header, name: 'Daily brief – 01/01/2027' }\n`),
    ).html;
    expect(html).toContain(
      '<h1 class="ak-masthead-name" data-ak-long>Daily brief\u00a0– 01/01/2027</h1>',
    );
    // A short pair around the dash wraps as one piece.
    const short = compile(
      page(`  - { type: publication-header, name: 'Bản tin AI – 01/01/2027' }\n`),
    );
    expect(short.html).toContain('>Bản tin AI\u00a0–\u2060\u00a001/01/2027</h1>');
  });

  it('starts story rows at the top and hangs a section story from the title edge', () => {
    const { html } = compile(
      page(`  - type: section
    title: Models
    blocks:
      - { type: story, title: Only one }
`),
    );
    expect(html).toContain('align-content:start;row-gap:.55em');
    expect(html).toContain('.ak-section > .ak-story,');
  });

  it('pairs four composed section stories instead of leaving one alone', () => {
    const stories = [
      { title: 'Lead', prominence: 'lead' },
      ...[1, 2, 3, 4].map((n) => ({
        title: `Story ${n}`,
        section: 'Tools',
        prominence: 'standard',
      })),
    ];
    const outcome = composeSpec({
      intent: 'news-digest',
      content: { issue: { name: 'Four' }, stories },
    });
    const spec = outcome.spec as { blocks: { id?: string; blocks?: Record<string, unknown>[] }[] };
    const section = spec.blocks.find((block) => block.id === 'topic-1');
    expect(section?.blocks?.[0]).toMatchObject({ type: 'grid', columns: 2 });
  });
});
