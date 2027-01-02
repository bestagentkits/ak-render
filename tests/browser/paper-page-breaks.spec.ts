import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { parse } from 'yaml';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportPage } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { atEveryPrint } from './at-every-shot.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * A sheet of paper ends where it ends. A chart goes to the next one whole, so
 * its title never stays behind, and the title of a printed tab panel or
 * accordion item goes with what it holds. The page's last line stays with what
 * it closes, no table or figure card is left as an empty part at a sheet's
 * foot, and a table that runs on says what its columns hold again.
 */

const workspace = browserWorkspace('paper-page-breaks');
const root = fileURLToPath(new URL('../..', import.meta.url));
const pagesDir = join(root, 'fixtures/pages');
const hasPoppler = spawnSync('pdftotext', ['-v']).error === undefined;

/** Width and height of an A4 sheet inside the exporter's margins, in CSS pixels. */
const PAPER = 673;
const SHEET = 986;

/** Every page's colophon says what compiled it. */
const COMPILER = '@bestagentkits/render';

const paragraph = (at: number, sentences: number) => ({
  type: 'text',
  text: `Paragraph ${at + 1}. ${'The renderer walks the tree and writes each block in turn. '.repeat(sentences)}`,
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const bars = (title: string) => ({
  type: 'chart',
  kind: 'bar',
  title,
  labels: [
    'Snapshot runtime',
    'Pool prewarming',
    'Region rollout',
    'Edge cache',
    'Build queue',
    'Cold starts',
  ],
  series: [
    { label: 'Before', values: [412, 380, 295, 210, 540, 620] },
    { label: 'After', values: [181, 240, 190, 130, 310, 205] },
  ],
});
const line = (title: string) => ({
  type: 'chart',
  kind: 'line',
  title,
  labels: MONTHS,
  series: [
    { label: 'Requests', values: [120, 132, 101, 134, 190, 230, 210, 240, 260, 300, 330, 360] },
  ],
});
const flow = (title: string) => ({
  type: 'diagram-panel',
  title,
  caption: 'From skill to artifact.',
  spec: {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: { title },
    components: [
      { id: 'spec', label: 'Untrusted Page Spec', role: 'frontend' },
      { id: 'compiler', label: 'Compiler', role: 'worker' },
      { id: 'check', label: 'Verification gate', role: 'worker' },
      { id: 'artifact', label: 'Trusted Artifact', role: 'database' },
    ],
    connections: [
      { from: 'spec', to: 'compiler', label: 'parses and validates' },
      { from: 'compiler', to: 'check', label: 'emits' },
      { from: 'check', to: 'artifact', label: 'signs' },
    ],
  },
});

/** Charts in every column of a front page and of two layouts. */
const front = (preset: string) => ({
  version: 1,
  meta: { title: 'Charts in narrow columns' },
  theme: { preset },
  blocks: [
    {
      type: 'editorial-layout',
      rail: [bars('Rail bars'), flow('Rail flow')],
      lead: [{ type: 'story', title: 'Lead story' }, line('Lead line')],
      aside: [
        line('Aside line'),
        {
          type: 'chart',
          kind: 'pie',
          title: 'Aside share',
          labels: ['Web client', 'Mobile apps', 'Partner API'],
          series: [{ label: 'Share', values: [54, 31, 15] }],
        },
        flow('Aside flow'),
      ],
    },
    {
      type: 'rail-layout',
      rail: [bars('Side bars'), flow('Side flow')],
      blocks: [{ type: 'text', text: 'Main text beside the rail.' }, flow('Main flow')],
    },
    {
      type: 'main-aside',
      aside: [line('Aside two'), flow('Aside two flow')],
      blocks: [{ type: 'text', text: 'Main text.' }],
    },
  ],
});

/** A report whose sources come to the foot of a sheet. */
const sources = (paragraphs: number, items: number) => ({
  version: 1,
  meta: { title: 'Tail' },
  blocks: [
    {
      type: 'chart',
      kind: 'bar',
      title: 'Before the sources',
      labels: ['a', 'b', 'c'],
      series: [{ label: 'x', values: [1, 2, 3] }],
    },
    ...Array.from({ length: paragraphs }, (_, at) => paragraph(at, 3)),
    {
      type: 'section',
      title: 'Sources',
      blocks: [
        {
          type: 'references',
          items: Array.from({ length: items }, (_, at) => ({
            id: `s${at}`,
            title: `Source ${at + 1}`,
            source: 'Desk',
            year: 2026,
          })),
        },
      ],
    },
  ],
});

const SPECS: readonly (readonly [string, () => unknown])[] = [
  ...[
    'fixtures/pages/charts-v2.yaml',
    'fixtures/pages/dashboard.yaml',
    'fixtures/pages/benchmark-report.yaml',
    'fixtures/pages/all-components.yaml',
    'src/recipes/page-recipes/benchmark-report.yaml',
    'src/recipes/page-recipes/research-report.yaml',
    'fixtures/editorial-rubric/corpus/vi-report-table-chart.yaml',
  ].map((file) => [file, () => parse(readFileSync(join(root, file), 'utf8'))] as const),
  ['a newspaper front page', () => front('newspaper')],
  ['a report ending in three sources', () => sources(14, 3)],
  ['a report ending in one source', () => sources(16, 1)],
  ['a swiss-clean front page', () => front('swiss-clean')],
];

const titles = () => ({
  charts: [...document.querySelectorAll('.ak-main .ak-chart > figcaption')].map((node) => ({
    title: node.textContent ?? '',
    // The card's last line, in the page's language.
    data: node.parentElement?.querySelector('summary')?.textContent ?? '',
  })),
  panels: [
    ...document.querySelectorAll(
      '.ak-main :is(.ak-tab-panel-title, .ak-accordion > details > summary)',
    ),
  ].map((node) => node.textContent ?? ''),
  colophon: document.querySelector('.ak-colophon')?.textContent ?? '',
});

// Spacing and case differ between the page and the text read back from a sheet.
const key = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();

/** The lines of each sheet, in the order the page draws them. */
function sheets(file: string): string[][] {
  const text = execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8' });
  return text
    .split('\f')
    .map((sheet) => sheet.split('\n').map(key).filter(Boolean))
    .filter((lines) => lines.length > 0);
}

for (const [at, [name, spec]] of SPECS.entries()) {
  test(`no title is left at the foot of a sheet in ${name}`, async ({ page }) => {
    test.skip(!hasPoppler, 'needs pdftotext');
    test.setTimeout(90_000);
    const html = compile(spec() as never).html;
    const out = join(workspace.dir(), `sheets-${at}.pdf`);
    const [on] = await atEveryPrint(page, titles, () =>
      exportPage({ html, format: 'pdf', out, baseDir: pagesDir }),
    );
    const pages = sheets(out);
    const lines = pages.flatMap((sheet, index) =>
      sheet.map((text) => ({ text, sheet: index + 1 })),
    );
    const split: string[] = [];
    let cursor = 0;
    for (const { title, data } of on?.charts ?? []) {
      const start = lines.findIndex((l, i) => i >= cursor && l.text.includes(key(title)));
      // A chart's card ends at its data table's summary.
      const end = lines.findIndex((l, i) => i > start && l.text.includes(key(data)));
      expect(start, title).toBeGreaterThanOrEqual(0);
      expect(end, title).toBeGreaterThan(start);
      if (lines[start]?.sheet !== lines[end]?.sheet) {
        split.push(`${title}: sheets ${lines[start]?.sheet} to ${lines[end]?.sheet}`);
      }
      cursor = end + 1;
    }
    for (const [index, sheet] of pages.entries()) {
      const last = sheet.at(-1);
      const panel = on?.panels.find((title) => key(title) === last);
      if (panel !== undefined) split.push(`"${panel}" ends sheet ${index + 1}`);
    }
    // Charts held whole move what follows them; the colophon still ends a sheet
    // of content and is never left one to itself.
    const colophon = key(on?.colophon ?? '');
    expect(colophon).toContain(COMPILER);
    if (colophon.includes(pages.at(-1)?.join('') ?? '')) {
      split.push('the last sheet is the colophon');
    }
    expect(on?.charts.length).toBeGreaterThan(0);
    expect(split).toEqual([]);

    // No sheet ends on an empty part of a card: each chart is held whole, and
    // is short enough that a sheet can hold it.
    await page.setViewportSize({ width: PAPER, height: 900 });
    await page.emulateMedia({ media: 'print' });
    await page.goto(`file://${workspace.write(`sheets-${at}`, html)}`, { waitUntil: 'load' });
    const cards = await page.evaluate(() =>
      [...document.querySelectorAll('.ak-main .ak-chart')].map((chart) => ({
        inside: getComputedStyle(chart).breakInside,
        height: chart.getBoundingClientRect().height,
      })),
    );
    expect(cards.filter((card) => card.inside !== 'avoid' || card.height > SHEET)).toEqual([]);
  });
}

/** The sheets of a page as the exporter prints it. */
async function printed(html: string, name: string): Promise<string[][]> {
  const out = join(workspace.dir(), `${name}.pdf`);
  await exportPage({ html, format: 'pdf', out, baseDir: pagesDir });
  return sheets(out);
}

const fromFile = (file: string) =>
  compile(parse(readFileSync(join(root, file), 'utf8')) as never).html;

/** Sheets that hold `head` without `first`, which has to follow it. */
/** The sheets that hold `head` and none of the things it heads. */
const parted = (pages: readonly string[][], head: string, ...headed: readonly string[]) =>
  pages.flatMap((lines, at) => {
    const text = lines.join('');
    return text.includes(key(head)) && !headed.some((part) => text.includes(key(part)))
      ? [`"${head}" without "${headed[0]}" on sheet ${at + 1}`]
      : [];
  });

test('an item of an accordion is not held whole, only its title to what follows', async () => {
  test.skip(!hasPoppler, 'needs pdftotext');
  const titles = [1, 2, 3].map((at) => `Question number ${at}`);
  const html = compile({
    version: 1,
    meta: { title: 'Questions' },
    blocks: [
      {
        type: 'chart',
        kind: 'bar',
        title: 'Small chart',
        labels: ['a', 'b', 'c'],
        series: [{ label: 'x', values: [1, 2, 3] }],
      },
      ...Array.from({ length: 4 }, (_, at) => paragraph(at, 6)),
      {
        type: 'accordion',
        items: titles.map((title) => ({
          title,
          blocks: Array.from({ length: 12 }, (_, at) => paragraph(at, 6)),
        })),
      },
    ],
  } as never).html;
  const pages = await printed(html, 'questions');
  // Items held whole took a sheet each and left the one before them empty.
  expect(pages.length).toBeLessThanOrEqual(7);
  const full = Math.max(...pages.map((lines) => lines.length));
  expect(pages.slice(0, -1).filter((lines) => lines.length < full / 2)).toEqual([]);
  expect(pages.filter((lines) => titles.map(key).includes(lines.at(-1) ?? ''))).toEqual([]);
});

const service = (count: number) => ({
  type: 'stats',
  title: 'Availability',
  items: Array.from({ length: count }, (_, at) => ({
    label: `Service ${at + 1}`,
    value: at === 0 ? '99.97%' : `99.${at}%`,
  })),
});

const HELD: readonly (readonly [string, unknown, string, string])[] = [
  [
    'a table',
    {
      type: 'table',
      title: 'Scenario summary',
      columns: ['Scenario', 'Probability'],
      rows: [
        ['Bear', '25%'],
        ['Base', '50%'],
        ['Bull', '25%'],
      ],
    },
    'Scenario summary',
    'Bear',
  ],
  ['three figures', service(3), 'Availability', '99.97%'],
  ['thirty figures', service(30), 'Availability', '99.97%'],
  [
    'two indicators',
    {
      type: 'kpi',
      title: 'Totals',
      items: [
        { label: 'Requests', value: '402k', delta: '+6.4%', trend: 'up' },
        { label: 'Errors', value: '0.14%' },
      ],
    },
    'Totals',
    '402k',
  ],
];

// Lead-ins that bring each block to the foot of the first or the second sheet.
const FOOT = [13, 14, 32];

for (const [name, block, head, first] of HELD) {
  test(`no empty part of ${name} is left at the foot of a sheet`, async () => {
    test.skip(!hasPoppler, 'needs pdftotext');
    test.setTimeout(90_000);
    const found: string[] = [];
    for (const lead of FOOT) {
      const blocks = Array.from({ length: lead }, (_, at) => ({
        type: 'text',
        text: `Filler line ${at + 1}.`,
      }));
      const html = compile({
        version: 1,
        meta: { title: 'Holds' },
        blocks: [...blocks, block],
      } as never).html;
      const pages = await printed(html, `held-${lead}`);
      found.push(...parted(pages, head, first).map((fault) => `${lead} lines: ${fault}`));
    }
    expect(found).toEqual([]);
  });
}

test('the reports keep their table headers and figure cards with what they head', async () => {
  test.skip(!hasPoppler, 'needs pdftotext');
  const investment = await printed(
    fromFile('fixtures/compose/investment-report.spec.yaml'),
    'investment',
  );
  // The table runs over, and each sheet its header is on holds one of its rows.
  expect(
    parted(investment, 'Probability', 'Europe slips a year', 'Base50%', 'Second 3PL rollout'),
  ).toEqual([]);
  const dashboard = await printed(fromFile('fixtures/pages/complex-dashboard.yaml'), 'complex');
  expect(parted(dashboard, 'Availability, week 39', '99.97%')).toEqual([]);
});

const tables = () =>
  [...document.querySelectorAll('.ak-data-table table')].map((table) => ({
    columns: [...table.querySelectorAll('thead th')].map((cell) => cell.textContent ?? ''),
    rows: [...table.querySelectorAll('tbody tr')].map((row) =>
      [...row.children]
        .slice(0, 3)
        .map((cell) => cell.textContent ?? '')
        .join(''),
    ),
  }));

for (const file of [
  'fixtures/pages/data-tables.yaml',
  'src/recipes/page-recipes/benchmark-report.yaml',
]) {
  test(`a data table that runs on names its columns again in ${file}`, async ({ page }) => {
    test.skip(!hasPoppler, 'needs pdftotext');
    const html = fromFile(file);
    const out = join(workspace.dir(), 'running.pdf');
    const [on] = await atEveryPrint(page, tables, () =>
      exportPage({ html, format: 'pdf', out, baseDir: pagesDir }),
    );
    const pages = sheets(out).map((lines) => lines.join(''));
    const unnamed: string[] = [];
    let running = 0;
    for (const table of on ?? []) {
      const columns = key(table.columns.join(''));
      const holding = pages.flatMap((text, at) =>
        table.rows.some((row) => text.includes(key(row))) ? [at] : [],
      );
      if (holding.length > 1) running += 1;
      unnamed.push(
        ...holding
          .filter((at) => !(pages[at] ?? '').includes(columns))
          .map((at) => `${columns} missing on sheet ${at + 1}`),
      );
    }
    expect(running).toBeGreaterThan(0);
    expect(unnamed).toEqual([]);
  });
}

/** For each sheet, how many separate bands of it are painted in the marker colour. */
function bands(file: string, prefix: string): number[] {
  execFileSync('pdftoppm', ['-r', '30', file, prefix]);
  return readdirSync(dirname(prefix))
    .filter((name) => name.startsWith(`${basename(prefix)}-`) && name.endsWith('.ppm'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((name) => {
      const image = readFileSync(join(dirname(prefix), name));
      // A binary PPM: three header lines, then three bytes to a pixel.
      let at = 0;
      const header: string[] = [''];
      for (; header.length < 4; at += 1) {
        if (image[at] === 10) header.push('');
        else header[header.length - 1] += String.fromCharCode(image[at] ?? 0);
      }
      const width = Number(header[1]?.split(' ')[0]);
      let found = 0;
      let inside = false;
      for (; at < image.length; at += width * 3) {
        let painted = false;
        for (let x = at; x < at + width * 3 && !painted; x += 3) {
          const [red = 0, green = 0, blue = 0] = image.subarray(x, x + 3);
          painted = red > 230 && green < 40 && blue > 230;
        }
        if (painted && !inside) found += 1;
        inside = painted;
      }
      return found;
    });
}

const REPORTS = ['en', 'vi'].map(
  (locale) => `fixtures/editorial-rubric/corpus/${locale}-report-table-chart.yaml`,
);
const PRESETS = [undefined, 'crimson-press', 'swiss-clean', 'newspaper', 'executive-report'];

test('a section rule is never torn from its title', async () => {
  test.skip(!hasPoppler, 'needs pdftotext');
  test.setTimeout(180_000);
  const torn: string[] = [];
  for (const [at, file] of REPORTS.entries()) {
    for (const preset of PRESETS) {
      const spec = parse(readFileSync(join(root, file), 'utf8'));
      if (preset !== undefined) spec.theme = { preset };
      const titles = (spec.blocks as { type: string; title?: string }[]).flatMap((block) =>
        ['section', 'references'].includes(block.type) && block.title !== undefined
          ? [key(block.title)]
          : [],
      );
      expect(titles.length).toBeGreaterThan(0);
      // Painting the head's own box shows on which sheets any of it is drawn.
      const html = compile(spec as never).html.replace(
        '</style>',
        '.ak-main > .ak-block > .ak-section-head{background:#f0f!important}</style>',
      );
      const name = `rule-${at}-${preset ?? 'own'}`;
      const out = join(workspace.dir(), `${name}.pdf`);
      await exportPage({ html, format: 'pdf', out, baseDir: pagesDir });
      const text = execFileSync('pdftotext', ['-raw', out, '-'], { encoding: 'utf8' }).split('\f');
      const drawn = bands(out, join(workspace.dir(), name));
      expect(
        drawn.reduce((sum, count) => sum + count, 0),
        name,
      ).toBeGreaterThanOrEqual(titles.length);
      for (const [sheet, count] of drawn.entries()) {
        const lines = (text[sheet] ?? '').split('\n').map(key);
        // A theme may number its sections before the title.
        const named = titles.filter((title) =>
          lines.some((entry) => entry.replace(/^\d+/u, '') === title),
        );
        if (count > named.length) {
          torn.push(`${file} (${preset ?? 'own'}): sheet ${sheet + 1} has a rule and no title`);
        }
      }
    }
  }
  expect(torn).toEqual([]);
});

/** What of `parts` stands on another sheet than the first of them, in drawing order. */
function split(pages: readonly string[][], parts: readonly string[]): string[] {
  const text = pages.map((lines) => lines.join(''));
  const whole = text.join('');
  const sheet = (offset: number) => {
    let end = 0;
    return (
      text.findIndex((on) => {
        end += on.length;
        return end > offset;
      }) + 1
    );
  };
  const [head = '', ...followers] = parts.map(key);
  const start = whole.indexOf(head);
  if (start < 0) return [`"${parts[0]}" not found`];
  return followers.flatMap((follower, n) => {
    const at = whole.indexOf(follower, start + head.length);
    if (at < 0) return [`"${parts[n + 1]}" not found after "${parts[0]}"`];
    const [from, to] = [sheet(start), sheet(at + follower.length - 1)];
    return from === to ? [] : [`"${parts[0]}" on sheet ${from}, "${parts[n + 1]}" on sheet ${to}`];
  });
}

interface Story {
  category?: string;
  title: string;
  source?: string;
  summary?: string;
}

/** A headline with its kicker, its source line and how its text opens. */
const opening = ({ category, title, source, summary }: Story) =>
  [category, title, source, summary?.split(' ').slice(0, 3).join(' ')].filter(
    (part): part is string => part !== undefined,
  );

const storiesOf = (node: unknown): Story[] => {
  if (Array.isArray(node)) return node.flatMap(storiesOf);
  if (node === null || typeof node !== 'object') return [];
  const own = (node as { type?: string }).type === 'story' ? [node as Story] : [];
  return [...own, ...Object.values(node).flatMap(storiesOf)];
};

test('a printed story headline stays with its source line and opening words', async () => {
  test.skip(!hasPoppler, 'needs pdftotext');
  test.setTimeout(120_000);
  const parted: string[] = [];
  const report = parse(
    readFileSync(join(root, 'fixtures/editorial-rubric/corpus/vi-report-table-chart.yaml'), 'utf8'),
  );
  const columns = await printed(compile(report as never).html, 'story-report');
  for (const story of storiesOf(report)) parted.push(...split(columns, opening(story)));
  // One story moved down a sheet a line at a time, until the sheet ends in its head.
  const story = {
    type: 'story',
    category: 'Harbour',
    title: 'Wharfside headline',
    source: 'Sourcing desk',
    summary: 'Standfirst opens the story with a short account.',
    body: 'Closing words of the body. '.repeat(30),
  };
  for (let lead = 12; lead <= 20; lead += 1) {
    const html = compile({
      version: 1,
      meta: { title: 'Sweep' },
      theme: { preset: 'crimson-press' },
      blocks: [
        ...Array.from({ length: lead }, (_, at) => ({
          type: 'text',
          text: `Filler line ${at + 1}.`,
        })),
        story,
      ],
    } as never).html;
    const pages = await printed(html, `story-${lead}`);
    parted.push(...split(pages, opening(story)).map((fault) => `${lead} lines: ${fault}`));
  }
  expect(parted).toEqual([]);
});

test('a printed story that ends in its source line is not held to what follows it', async () => {
  test.skip(!hasPoppler, 'needs pdftotext');
  test.setTimeout(120_000);
  const brief = {
    type: 'story',
    prominence: 'brief',
    title: 'Wharfside headline',
    source: 'Sourcing desk',
  };
  const ended: number[] = [];
  for (let lead = 14; lead <= 24; lead += 1) {
    const html = compile({
      version: 1,
      meta: { title: 'Sweep' },
      theme: { preset: 'crimson-press' },
      blocks: [
        ...Array.from({ length: lead }, (_, at) => ({
          type: 'text',
          text: `Filler line ${at + 1}.`,
        })),
        brief,
        { type: 'section', title: 'Afterwards', blocks: [paragraph(0, 2)] },
      ],
    } as never).html;
    const pages = await printed(html, `brief-${lead}`);
    expect(split(pages, [brief.title, brief.source])).toEqual([]);
    // Some sheet ends with the brief and leaves the next section to the next.
    if (split(pages, [brief.title, 'Afterwards']).length > 0) ended.push(lead);
  }
  expect(ended.length).toBeGreaterThan(0);
});

/** Where each of `values` stands in a printed page: its sheet, its top and its left edge. */
function places(file: string, values: readonly string[]) {
  const xml = execFileSync('pdftotext', ['-bbox', file, '-'], { encoding: 'utf8' });
  return xml
    .split('<page ')
    .flatMap((sheet, page) =>
      [...sheet.matchAll(/xMin="([\d.]+)" yMin="([\d.]+)"[^>]*>([^<]*)<\/word>/gu)]
        .filter((word) => values.includes(word[3] ?? ''))
        .map((word) => ({ page, left: Number(word[1]), top: Number(word[2]) })),
    );
}

const LISTS: readonly (readonly [string, number, (at: number) => string])[] = [
  ['figures', 26, () => ''],
  ['figures with a long one', 15, (at) => (at === 0 ? ' approximately-fourteen-million' : '')],
];

for (const [name, count, tail] of LISTS) {
  test(`on paper the last row of a long list of ${name} keeps to its columns`, async ({ page }) => {
    test.skip(!hasPoppler, 'needs pdftotext');
    test.setTimeout(90_000);
    const items = Array.from({ length: count }, (_, at) => ({
      label: `Service ${at + 1}.`,
      value: `${at + 100}v${tail(at)}`,
    }));
    const html = compile({
      version: 1,
      meta: { title: 'Figures' },
      blocks: [{ type: 'stats', items }],
    } as never).html;
    const pages = await printed(html, `row-${count}`);
    // No sheet cuts a figure from its name.
    expect(items.flatMap((item) => split(pages, [item.label, item.value]))).toEqual([]);
    const figures = places(
      join(workspace.dir(), `row-${count}.pdf`),
      items.map((_, at) => `${at + 100}v`),
    );
    expect(figures).toHaveLength(count);
    const rows = [...new Set(figures.map(({ page, top }) => `${page}:${Math.round(top)}`))].map(
      (row) => figures.filter(({ page, top }) => `${page}:${Math.round(top)}` === row),
    );
    const [above = [], last = []] = rows.slice(-2);
    // A short last row, so a figure that grew into the room left would show.
    expect(last.length).toBeLessThan(above.length);
    const astray = last.filter(
      (figure) => !above.some((other) => Math.abs(other.left - figure.left) <= 0.75),
    );
    expect(astray).toEqual([]);

    // Nor is a figure of that row wider than the ones above it.
    await page.setViewportSize({ width: PAPER, height: 900 });
    await page.emulateMedia({ media: 'print' });
    await page.goto(`file://${workspace.write(`row-${count}`, html)}`, { waitUntil: 'load' });
    const widths = await page
      .locator('.ak-stat')
      .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().width));
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  });
}

test('a night band that ends a page with charts keeps its ground on paper', async ({ page }) => {
  const html = compile({
    version: 1,
    meta: { title: 'Band' },
    blocks: [
      paragraph(0, 2),
      {
        type: 'section',
        title: 'After dark',
        surface: 'inverse',
        blocks: [bars('Start time'), paragraph(1, 2)],
      },
    ],
  } as never).html;
  await page.setViewportSize({ width: PAPER, height: 900 });
  await page.emulateMedia({ media: 'print' });
  await page.goto(`file://${workspace.write('band', html)}`, { waitUntil: 'load' });
  const band = await page.locator('.ak-section').evaluate((section) => ({
    height: section.getBoundingClientRect().height,
    ground: getComputedStyle(section).backgroundImage,
  }));
  // The band's own text is light, so its ground has to be painted behind it.
  expect(band.height).toBeGreaterThan(0);
  expect(band.ground).toContain('gradient');
});

// A PDF names a destination for each linked element that has a box on paper.
const linkedThrice = ({ chart = false, night = false } = {}) =>
  compile({
    version: 1,
    meta: { title: 'Linked' },
    blocks: [
      {
        type: 'publication-header',
        name: 'Linked',
        sections: ['first', 'second', 'third'].map((id) => ({ label: id, href: `#${id}` })),
      },
      ...['first', 'second', 'third'].map((id, at) => ({
        type: 'section',
        id,
        title: `Part ${id}`,
        ...(night && id === 'second' ? { surface: 'inverse' } : {}),
        blocks: [paragraph(at, 12), ...(chart && id === 'third' ? [bars('Start time')] : [])],
      })),
    ],
  } as never).html;

const LINKED: readonly (readonly [string, () => string])[] = [
  ['a front page', () => fromFile('fixtures/pages/newspaper-frontpage.yaml')],
  ['three sections', () => linkedThrice()],
  ['three sections and a chart', () => linkedThrice({ chart: true })],
  ['three sections with a night band', () => linkedThrice({ night: true })],
];

/** The sheet, from 1, that each section destination of a PDF points at. */
function destinations(file: string): Map<string, number> {
  const pdf = readFileSync(file, 'latin1');
  const objects = new Map(
    Array.from(pdf.matchAll(/(\d+) 0 obj\n([\s\S]*?)endobj/g), (m) => [m[1] ?? '', m[2] ?? '']),
  );
  // The page tree lists the sheets in order, nested when there are many.
  const leaves = (id: string): string[] => {
    const kids = objects.get(id)?.match(/\/Kids \[([^\]]*)\]/)?.[1];
    return kids === undefined
      ? [id]
      : Array.from(kids.matchAll(/(\d+) 0 R/g), (m) => leaves(m[1] ?? '')).flat();
  };
  const root = [...objects].find(
    ([, body]) => /\/Type \/Pages\b/.test(body) && !body.includes('/Parent'),
  );
  const order = leaves(root?.[0] ?? '');
  return new Map(
    Array.from(pdf.matchAll(/\/(ak-sec-[\w-]+) \[(\d+) 0 R/g), (m) => [
      m[1] ?? '',
      order.indexOf(m[2] ?? '') + 1,
    ]),
  );
}

for (const [at, [name, html]] of LINKED.entries()) {
  test(`every section link of ${name} leads to its section in the PDF`, async () => {
    test.skip(!hasPoppler, 'needs pdftotext');
    test.setTimeout(90_000);
    const page = html();
    const out = join(workspace.dir(), `linked-${at}.pdf`);
    await exportPage({ html: page, format: 'pdf', out, baseDir: pagesDir });
    const pages = sheets(out).map((lines) => lines.join(''));
    const found = destinations(out);
    const linked = [...new Set(Array.from(page.matchAll(/href="#(ak-sec-[^"]+)"/g), (m) => m[1]))];
    expect(linked.length).toBeGreaterThan(1);
    const astray = linked.filter((anchor = '') => {
      const title = page.match(new RegExp(`id="${anchor}"[\\s\\S]*?<h2[^>]*>([^<]+)<`))?.[1] ?? '';
      return title === '' || !pages[(found.get(anchor) ?? 0) - 1]?.includes(key(title));
    });
    expect(astray).toEqual([]);
  });
}

/** Seventeen figures too long for a third of a sheet, under a hero. */
const longFigures = () =>
  compile({
    version: 1,
    meta: { title: 'Wide' },
    theme: { preset: 'executive-report' },
    blocks: [
      { type: 'hero', title: 'List of figures' },
      {
        type: 'stats',
        items: Array.from({ length: 17 }, (_, at) => ({
          label: `Figure ${at + 1}`,
          value: `$${(1_000_000 + at * 37_137).toLocaleString('en-US')} million`,
        })),
      },
    ],
  } as never).html;

// Pages without a chart, each with the most sheets its content needs.
const FOOTED: readonly (readonly [string, () => string, number])[] = [
  ['a morning digest', () => fromFile('fixtures/editorial-rubric/corpus/vi-briefs-digest.yaml'), 1],
  [
    'an investment summary',
    () => fromFile('fixtures/compose/investment-report-summary.spec.yaml'),
    2,
  ],
  ['an annotated news page', () => fromFile('fixtures/pages/news-annotated.yaml'), 3],
  ['seventeen long figures', longFigures, 2],
];

for (const [name, html, most] of FOOTED) {
  test(`the footer of ${name} takes no sheet to itself`, async ({ page }) => {
    test.skip(!hasPoppler, 'needs pdftotext');
    test.setTimeout(90_000);
    const out = join(workspace.dir(), 'footed.pdf');
    const [colophon = ''] = await atEveryPrint(
      page,
      () => document.querySelector('.ak-colophon')?.textContent ?? '',
      () => exportPage({ html: html(), format: 'pdf', out, baseDir: pagesDir }),
    );
    const pages = sheets(out);
    expect(key(colophon)).toContain(COMPILER);
    expect(key(colophon)).not.toContain(pages.at(-1)?.join('') ?? '');
    expect(pages.length).toBeLessThanOrEqual(most);
  });
}

/** How many figures stand in each row of a slide, and how far they pass its body area. */
const slideFigures = () => {
  const frame = document.querySelector('.ak-obj-block') as HTMLElement;
  const cards = [...frame.querySelectorAll('.ak-stat')].map((card) => card.getBoundingClientRect());
  const tops = [...new Set(cards.map((card) => Math.round(card.top)))];
  return {
    rows: tops.map((top) => cards.filter((card) => Math.round(card.top) === top).length),
    past: Math.max(...cards.map((card) => card.bottom)) - frame.getBoundingClientRect().bottom,
  };
};

// A slide never runs over sheets, so paper draws the columns the screen has.
test('a slide keeps a long list of figures in its screen columns on paper', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const count of [13, 14, 15, 18, 20]) {
    const html = compileDeck({
      kind: 'deck',
      version: 1,
      meta: { title: 'Figures' },
      theme: 'swiss-clean',
      slides: [
        {
          id: 's',
          layout: 'title-content',
          objects: [
            { id: 't', type: 'text', slot: 'title', text: 'Service levels' },
            {
              id: 'b',
              type: 'block',
              slot: 'body',
              block: {
                type: 'stats',
                items: Array.from({ length: count }, (_, at) => ({
                  label: `Service ${at + 1}`,
                  value: `${at + 10}.5%`,
                })),
              },
            },
          ],
        },
      ],
    } as never).html;
    await page.emulateMedia({ media: 'screen', reducedMotion: 'reduce' });
    await page.goto(`file://${workspace.write(`slide-${count}`, html)}`, { waitUntil: 'load' });
    const screen = await page.evaluate(slideFigures);
    await page.emulateMedia({ media: 'print' });
    const paper = await page.evaluate(slideFigures);
    expect(paper.rows, `${count} figures`).toEqual(screen.rows);
    expect(paper.past, `${count} figures`).toBeLessThanOrEqual(1);
  }
});

/** A page of filler lines that ends in `block`. */
const endingIn = (lead: number, block: unknown) =>
  compile({
    version: 1,
    meta: { title: 'Ends' },
    blocks: [
      ...Array.from({ length: lead }, (_, at) => ({
        type: 'text',
        text: `Filler line ${at + 1}.`,
      })),
      ...[block].flat(),
    ],
  } as never).html;

// Each block, two things in it that belong on one sheet, and a number of filler
// lines that brings its end to a sheet's foot; two either side are tried too.
const ENDS: readonly (readonly [string, unknown, string, string, number])[] = [
  [
    'a closing call to action',
    {
      type: 'cta',
      title: 'Start this week',
      text: 'One command, one file.',
      actions: [
        { label: 'Get started', href: 'signup' },
        { label: 'Read the manual', href: 'docs' },
      ],
    },
    'Start this week',
    'Read the manual',
    9,
  ],
  [
    'a card',
    {
      type: 'card',
      title: 'The challenge',
      text: 'The renderer walks the tree.\n\nIt writes each block in turn.',
    },
    'The challenge',
    'It writes each block in turn.',
    13,
  ],
  [
    'a callout',
    { type: 'callout', tone: 'info', title: 'Out of scope', text: 'Hosting is left out.' },
    'Out of scope',
    'Hosting is left out.',
    13,
  ],
  [
    'an alert',
    {
      type: 'alert',
      tone: 'warning',
      title: 'The network is denied',
      text: 'Remote media becomes a poster and a link, which is why neither block below is a player.',
    },
    'The network is denied',
    'neither block below is a player.',
    13,
  ],
  [
    'a short block of code',
    {
      type: 'code',
      language: 'yaml',
      title: 'A block of the spec',
      text: '- type: text\n  text: declarative only\n',
    },
    'A block of the spec',
    'declarative only',
    13,
  ],
  [
    'a video and its caption',
    {
      type: 'video',
      title: 'Compiler walkthrough',
      poster: 'assets/demo-poster.svg',
      caption: 'This is a poster and a link.',
      src: 'https://media.example.com/walkthrough.mp4',
      fallback: {
        description: 'The pipeline and the artifact.',
        linkText: 'Open the recording',
        url: 'https://media.example.com/walkthrough',
      },
    },
    'Compiler walkthrough',
    'This is a poster and a link.',
    8,
  ],
  [
    'a month of events',
    {
      type: 'calendar',
      month: '2026-10',
      events: [{ date: '2026-10-30', title: 'Retrospective' }],
    },
    'October 2026',
    'Retrospective',
    5,
  ],
  [
    'the last step',
    {
      type: 'steps',
      title: 'Request flow',
      items: [
        { title: 'Gateway authenticates', text: 'The edge checks the key.' },
        { title: 'Orders API validates', text: 'The body is read once.' },
        { title: 'Event bus fans out', text: 'Every consumer gets a copy.' },
      ],
    },
    'Event bus fans out',
    'Every consumer gets a copy.',
    9,
  ],
  [
    'a hero',
    {
      type: 'hero',
      eyebrow: 'Architecture review',
      title: 'What the design supports',
      description: 'The problem and the constraints.',
    },
    'Architecture review',
    'The problem and the constraints.',
    11,
  ],
  [
    'the title of a short digest',
    {
      type: 'digest-list',
      title: 'Coming up',
      items: [{ date: '2026-01-01', title: 'The first item', text: 'One line about it.' }],
    },
    'Coming up',
    'One line about it.',
    13,
  ],
  [
    'a search field',
    { type: 'search', id: 'find', label: 'Find a block', placeholder: 'Type a name' },
    'Find a block',
    'Type a name',
    14,
  ],
  [
    'a callout before a closed dialog',
    [
      { type: 'callout', tone: 'info', title: 'Out of scope', text: 'Hosting is left out.' },
      { type: 'dialog', id: 'more', title: 'More', ariaLabel: 'More', text: 'Nothing else.' },
    ],
    'Out of scope',
    'Hosting is left out.',
    13,
  ],
];

for (const [at, [name, block, first, last, turn]] of ENDS.entries()) {
  test(`${name} at the end of a page stays on one sheet with the footer`, async () => {
    test.skip(!hasPoppler, 'needs pdftotext');
    test.setTimeout(120_000);
    const found: string[] = [];
    for (const lead of [turn - 2, turn - 1, turn, turn + 1, turn + 2]) {
      const pages = await printed(endingIn(lead, block), `ends-${at}-${lead}`);
      const sheet = (text: string) =>
        pages.findIndex((lines) => lines.join('').includes(key(text))) + 1;
      if (sheet(first) !== sheet(last) || sheet(first) === 0) {
        found.push(`${lead} lines: sheets ${sheet(first)} and ${sheet(last)}`);
      }
      if (pages.at(-1)?.every((line) => line.includes(key(COMPILER)))) {
        found.push(`${lead} lines: the footer has the last sheet to itself`);
      }
    }
    expect(found).toEqual([]);
  });
}
