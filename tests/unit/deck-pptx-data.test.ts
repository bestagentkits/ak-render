import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { legendEntries, wrapper } from '../../src/deck/pptx/legend-names.js';

/** The entries of a ZIP stored without compression, as this exporter writes them. */
function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, Uint8Array>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 18, true);
    const start = at + 30 + view.getUint16(at + 26, true);
    out.set(
      new TextDecoder().decode(bytes.subarray(at + 30, start)),
      bytes.subarray(start, start + size),
    );
    at = start + size;
  }
  return out;
}

const text = (data: Uint8Array | undefined) => new TextDecoder().decode(data);
const all = (xml: string, pattern: RegExp) => [...xml.matchAll(pattern)].map((m) => m[1] ?? '');

/** Repeatable, so a failure can be run again. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

const PARTS = {
  en: ['North America', 'enterprise', 'subscription', 'revenue', 'marketplace', 'FY2026'],
  vi: ['Đồng bằng', 'sông Cửu Long', 'miền núi phía Bắc', 'doanh thu', 'khách hàng', 'quý'],
};

/** Names that share long starts and ends and differ somewhere between. */
function names(next: (below: number) => number, language: 'en' | 'vi', count: number): string[] {
  const words = PARTS[language];
  const phrase = (length: number) =>
    Array.from({ length }, () => words[next(words.length)]).join(' ');
  const head = phrase(next(4));
  const tail = phrase(next(4));
  const out = new Set<string>();
  while (out.size < count) {
    const own = next(2) === 0 ? String(out.size + 1) : `${phrase(1 + next(2))} ${out.size}`;
    out.add([head, own, tail].filter(Boolean).join(' '));
  }
  return [...out];
}

const flat = (lines: readonly string[]) => lines.join(' ').replace(/\s+/gu, ' ');

describe('shortened legend names', () => {
  it('never read alike, at any width', () => {
    const next = random(7);
    for (let round = 0; round < 1500; round += 1) {
      const list = names(next, round % 2 === 0 ? 'en' : 'vi', 2 + next(7));
      const tails = list.map(() => (next(3) === 0 ? ' (12.5%)' : ''));
      const max = 6 + next(60);
      const entries = legendEntries(
        list,
        tails,
        wrapper(max, next(2) === 0 ? 1 : 2, (s) => [...s].length),
      );
      const shown = entries.map((entry) => flat(entry.lines));
      expect(new Set(shown).size, `${max}: ${list.join(' | ')} -> ${shown.join(' | ')}`).toBe(
        list.length,
      );
      entries.forEach((entry, i) => {
        expect(flat(entry.lines).endsWith(tails[i] as string)).toBe(true);
        if (!entry.cut) expect(flat(entry.lines)).toContain(list[i]);
      });
    }
  });

  it('wraps to a second line before shortening', () => {
    const [entry] = legendEntries(
      ['alpha beta gamma'],
      [''],
      wrapper(11, 2, (s) => s.length),
    );
    expect(entry).toEqual({ lines: ['alpha beta', 'gamma'], cut: false });
  });
});

const FRAMES = [
  { x: 40, y: 40, w: 560, h: 440 },
  { x: 40, y: 40, w: 480, h: 300 },
  { x: 64, y: 64, w: 1152, h: 592 },
];

/** Every name the chart part caches, and every one its workbook holds. */
function written(parts: Map<string, Uint8Array>, chart: number) {
  const xml = text(parts.get(`ppt/charts/chart${chart}.xml`));
  const cached = (tag: string) =>
    xml
      .split(`<c:${tag}>`)
      .slice(1)
      .map((part) => all(part.slice(0, part.indexOf(`</c:${tag}>`)), /<c:v>([^<]*)<\/c:v>/gu));
  const book = unzip(parts.get(`ppt/embeddings/workbook${chart}.xlsx`) as Uint8Array);
  const sheet = text(book.get('xl/worksheets/sheet1.xml'));
  return {
    series: cached('tx').map((values) => values[0]),
    categories: cached('cat'),
    cells: all(sheet, /<t xml:space="preserve">([^<]*)<\/t>/gu),
  };
}

/** The drawn legend of a slide, one string per entry. */
const drawn = (slide: string) =>
  slide
    .split('<p:sp>')
    .filter((shape) => / name="c\d+ legend \d+"/u.test(shape))
    .map((shape) => flat(all(shape, /<a:t>([^<]*)<\/a:t>/gu)));

describe('chart data of a long-named chart', () => {
  it('is the source in the cache and the workbook, whatever the legend shows', () => {
    const next = random(11);
    const charts = ['line', 'column', 'bar', 'area', 'pie', 'doughnut'].flatMap((kind) =>
      (['en', 'vi'] as const).flatMap((language) =>
        FRAMES.map((frame) => {
          const round = kind === 'pie' || kind === 'doughnut';
          const list = names(next, language, 3 + next(4));
          const categories = round ? list : ['Q1', 'Q2'];
          const series = (round ? ['Tỷ trọng'] : list).map((name, s) => ({
            name,
            values: categories.map((_, i) => 40 + 7 * s + (i === 0 ? 900 : 3 * i)),
          }));
          return { frame, chart: { chart: kind, categories, series } };
        }),
      ),
    );
    // The names of a reported file: two of them read alike when cut.
    const reported = [
      'North America enterprise subscriptions FY2026 actual',
      'North America enterprise subscriptions FY2027 actual',
      'North America enterprise subscriptions FY2027 plan',
    ];
    charts.push({
      frame: FRAMES[0] as (typeof FRAMES)[number],
      chart: {
        chart: 'line',
        categories: ['Q1', 'Q2'],
        series: reported.map((name) => ({ name, values: [1, 2] })),
      },
    });
    const result = exportDeckPptx({
      kind: 'deck',
      version: 1,
      meta: { title: 'T' },
      slides: charts.map(({ chart, frame }, i) => ({
        id: `s${i}`,
        layout: 'blank',
        objects: [{ id: `c${i}`, type: 'chart', frame, ...chart }],
      })),
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const parts = unzip(result.bytes as Uint8Array);
    charts.forEach(({ chart }, i) => {
      const found = written(parts, i + 1);
      const series = chart.series.map((s) => s.name);
      // An area chart draws its lines from a second set of the same series.
      expect([...new Set(found.series)], `${i}`).toEqual(series);
      for (const categories of found.categories) expect(categories).toEqual(chart.categories);
      expect(found.cells, `${i}`).toEqual([...series, ...chart.categories]);
      const legend = drawn(text(parts.get(`ppt/slides/slide${i + 1}.xml`)));
      expect(new Set(legend).size, `${i}: ${legend.join(' | ')}`).toBe(legend.length);
    });
    const last = drawn(text(parts.get(`ppt/slides/slide${charts.length}.xml`)));
    expect(last).toHaveLength(3);
  });
});

/** A format an application shows a negative number in without its sign. */
const losesSign = (format: string): boolean => {
  const sections = format.replaceAll('&quot;', '"').split(';');
  return format.includes('[') || (sections.length > 1 && !sections[1]?.startsWith('-'));
};

const negative = (kind: string, values: number[]) =>
  exportDeckPptx({
    kind: 'deck',
    version: 1,
    meta: { title: 'T' },
    slides: [
      {
        id: 's',
        layout: 'blank',
        objects: [
          {
            id: 'c',
            type: 'chart',
            chart: kind,
            frame: { x: 64, y: 64, w: 1152, h: 592 },
            categories: values.map((_, i) => `Q${i + 1}`),
            series: [{ name: 'Lãi', values }],
          },
        ],
      },
    ],
  });

const canRender = ['soffice', 'pdftotext'].every(
  (tool) => spawnSync(tool, ['-v'], { stdio: 'ignore' }).error === undefined,
);

describe('negative numbers', () => {
  it.each(['column', 'bar', 'line', 'area'])('keep their sign in every %s format', (kind) => {
    for (const scale of [1e-8, 0.01, 1, 1e3, 1e6, 1e9, 1e12, 1e16]) {
      for (const values of [
        [-5, 2, 4],
        [-5, -2, -4],
      ]) {
        const result = negative(
          kind,
          values.map((v) => v * scale),
        );
        const xml = text(unzip(result.bytes as Uint8Array).get('ppt/charts/chart1.xml'));
        const formats = all(xml, /formatCode="([^"]*)"/gu);
        expect(formats.filter(losesSign), `${kind} ${scale}`).toEqual([]);
      }
    }
  });

  it.skipIf(!canRender)('are drawn with their sign by LibreOffice', { timeout: 120_000 }, () => {
    const result = negative('column', [-5_000_000, 2_000_000, 4_000_000]);
    const dir = mkdtempSync(join(tmpdir(), 'pptx-negative-'));
    try {
      writeFileSync(join(dir, 'n.pptx'), result.bytes as Uint8Array);
      const profile = `-env:UserInstallation=${pathToFileURL(join(dir, 'profile')).href}`;
      execFileSync(
        'soffice',
        [profile, '--headless', '--convert-to', 'pdf', '--outdir', dir, join(dir, 'n.pptx')],
        { stdio: 'ignore', timeout: 100_000 },
      );
      execFileSync('pdftotext', ['-layout', join(dir, 'n.pdf'), join(dir, 'n.txt')]);
      const shown = readFileSync(join(dir, 'n.txt'), 'utf8').replaceAll('−', '-');
      // The two ticks below zero and the label of the bar there.
      expect(shown.match(/-\s?[\d.]+M/gu)?.length ?? 0, shown).toBeGreaterThanOrEqual(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('labels of process and roadmap shapes', () => {
  it.each([
    ['process', 'steps'],
    ['roadmap', 'phases'],
  ])('take the heading face and weight on a %s slide', (layout, slot) => {
    const result = exportDeckPptx({
      kind: 'deck',
      version: 1,
      meta: { title: 'T' },
      theme: { preset: 'crimson-press' },
      slides: [
        {
          id: 's',
          layout,
          objects: ['Qualify', 'Prove value'].map((label, i) => ({
            id: `p${i}`,
            type: 'shape',
            shape: 'round-rect',
            slot,
            text: label,
          })),
        },
      ],
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const slide = text(unzip(result.bytes as Uint8Array).get('ppt/slides/slide1.xml'));
    const run =
      /<a:rPr [^>]*b="(\d)"[^>]*>(?:(?!<\/a:rPr>).)*<a:latin typeface="([^"]+)"\/><\/a:rPr><a:t>Qualify/u.exec(
        slide,
      );
    expect(run?.slice(1)).toEqual(['1', '+mj-lt']);
  });
});

describe('area chart lines', () => {
  const SERIES = [
    [40, 46, 44, 52],
    [12, 17, 15, 16],
    [4, 9, 7, 8],
  ];
  const result = () =>
    exportDeckPptx({
      kind: 'deck',
      version: 1,
      meta: { title: 'T' },
      theme: { preset: 'swiss-clean' },
      slides: [
        {
          id: 's',
          layout: 'blank',
          objects: [
            {
              id: 'c',
              type: 'chart',
              chart: 'area',
              frame: { x: 64, y: 64, w: 1152, h: 592 },
              categories: ['Q1', 'Q2', 'Q3', 'Q4'],
              series: SERIES.map((values, i) => ({ name: `S${i + 1}`, values })),
            },
          ],
        },
      ],
    });

  it('are drawn over the fills, and the legend keys are theirs', () => {
    const xml = text(unzip(result().bytes as Uint8Array).get('ppt/charts/chart1.xml'));
    const lines = xml.slice(xml.indexOf('<c:lineChart>'), xml.indexOf('</c:lineChart>'));
    expect(lines.match(/<a:ln w="28575"><a:solidFill>/gu)).toHaveLength(3);
    // The fill's entry goes, so the line's stays.
    expect(all(xml, /<c:legendEntry><c:idx val="(\d)"\/><c:delete val="1"\/>/gu)).toEqual([
      '0',
      '1',
      '2',
    ]);
  });
});

const FAMILY = {
  en: ['existing', 'new'].flatMap((who) =>
    [2026, 2027].map((year) => ({
      name: `Annual recurring revenue from ${who} customers ${year}`,
      parts: [who, String(year)],
    })),
  ),
  vi: ['hiện tại', 'mới'].flatMap((who) =>
    [2026, 2027].map((year) => ({
      name: `Doanh thu định kỳ hằng năm từ khách hàng ${who} ${year}`,
      parts: [who, String(year)],
    })),
  ),
};

/** The legend entries a column chart of `names` draws in a frame of `w` × `h`. */
function drawnLegend(names: string[], w: number, h: number): string[] {
  const bytes = exportDeckPptx({
    kind: 'deck',
    version: 1,
    meta: { title: 'T' },
    slides: [
      {
        id: 's',
        layout: 'blank',
        objects: [
          {
            id: 'c',
            type: 'chart',
            chart: 'column',
            categories: ['a', 'b'],
            series: names.map((name) => ({ name, values: [1, 2] })),
            frame: { x: 40, y: 40, w, h },
          },
        ],
      },
    ],
  }).bytes;
  const slide = text(unzip(bytes as Uint8Array).get('ppt/slides/slide1.xml'));
  return slide
    .split('<p:sp>')
    .map((shape) => all(shape, /<a:t>([^<]*)<\/a:t>/gu).join(' '))
    .filter((shown) => /2026|2027|Annual|Doanh|\[\d\]/u.test(shown));
}

describe('legend names that differ in two places', () => {
  it.each(
    (['en', 'vi'] as const).flatMap((lang) =>
      [
        [544, 456],
        [560, 440],
      ].map(([w, h]) => [lang, w as number, h as number] as const),
    ),
  )('%s at %ix%i keeps who and which year, in whole words', (lang, w, h) => {
    const names = FAMILY[lang].map((entry) => entry.name);
    const shown = drawnLegend(names, w, h);
    expect(shown).toHaveLength(4);
    FAMILY[lang].forEach(({ name, parts }, i) => {
      const words = name.split(' ');
      for (const part of parts) expect(shown[i], shown.join(' | ')).toContain(part);
      for (const word of (shown[i] as string).split(/[…\s]+/u).filter(Boolean)) {
        expect(words, shown[i]).toContain(word);
      }
    });
  });

  it('a small frame still tells the four apart without numbers', () => {
    const shown = drawnLegend(
      FAMILY.en.map((entry) => entry.name),
      480,
      300,
    );
    expect(new Set(shown).size, shown.join(' | ')).toBe(4);
    FAMILY.en.forEach(({ parts }, i) => {
      for (const part of parts) expect(shown[i], shown.join(' | ')).toContain(part);
    });
  });

  it('gives the same file every time', () => {
    const names = FAMILY.en.map((entry) => entry.name);
    expect(drawnLegend(names, 544, 456)).toEqual(drawnLegend(names, 544, 456));
  });
});

const graphemesOf = (value: string) =>
  [...new Intl.Segmenter().segment(value)].map((part) => part.segment);

describe('legend names with long runs that have no space', () => {
  // A CJK grapheme is wide, the rest about half of it.
  const width = (value: string) =>
    graphemesOf(value).reduce((sum, g) => sum + (/[\u2E80-\u9FFF]/u.test(g) ? 14 : 7), 0);

  it.each([
    ['japanese', '日本国内の既存法人顧客向け年間経常収益の実績', ['2026', '2027'], 217],
    ['japanese, narrow', '日本国内の既存法人顧客向け年間経常収益の実績', ['2026', '2027'], 140],
    ['chinese', '华北地区现有企业客户的年度经常性收入总额统计', ['第一季度', '第二季度'], 140],
    ['underscores', 'customer_lifetime_value_enterprise_segment_north', ['v1', 'v2'], 140],
    ['hyphens', 'state-of-the-art-customer-lifetime-value-estimate', ['v1', 'v2'], 140],
  ])('%s: each entry keeps a readable head and what sets it apart', (_, run, ends, max) => {
    const names = ends.map((end) => `${run} ${end}`);
    const shown = legendEntries(names, [], wrapper(max, 2, width)).map((e) => e.lines.join(' '));
    shown.forEach((text, i) => {
      expect(text.startsWith(graphemesOf(run).slice(0, 4).join('')), shown.join(' | ')).toBe(true);
      expect(text).toContain(ends[i]);
    });
  });

  it('a long run between short words is cut inside, not dropped with the start', () => {
    const run = 'customer_lifetime_value_enterprise_segment_north';
    const [first] = legendEntries(
      [`${run} total v1`, `${run} total v2`],
      [],
      wrapper(100, 2, width),
    );
    expect(first?.lines.join(' ')).toMatch(/^cust.*v1$/u);
  });

  it('eight long names take under a second', () => {
    const names = Array.from(
      { length: 8 },
      (_, i) => `${'長い名前'.repeat(250)} ${'word '.repeat(200)}${i}`,
    );
    const started = performance.now();
    // A cheap measure, so the time is that of the cutting itself.
    legendEntries(
      names,
      [],
      wrapper(217, 2, (value) => value.length * 7),
    );
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('legend names are cut between graphemes', () => {
  const family = '👩‍👩‍👧‍👦';
  const names = [`2026revenue${family}क्षि`, '🇻🇳🇺🇸🇯🇵🇩🇪ก้क्षि', `abc ${family}${family}🇻🇳🇻🇳ก้ก้ 2027`];
  const width = (value: string) =>
    graphemesOf(value).reduce((sum, g) => sum + (/\p{Emoji_Presentation}/u.test(g) ? 16 : 8.5), 0);

  it.each([1, 2] as const)('on %i line(s), at every width', (lines) => {
    for (let max = 30; max <= 200; max += 1) {
      legendEntries(names, [], wrapper(max, lines, width)).forEach((entry, i) => {
        if (!entry.cut) return;
        const whole = graphemesOf(names[i] as string);
        const pieces = entry.lines
          .join(' ')
          .replace(/ \[\d\]$/u, '')
          .split(/[…\s]+/u)
          .filter(Boolean);
        for (const piece of pieces) {
          const kept = graphemesOf(piece);
          const found = whole.some((_, at) => kept.every((g, k) => whole[at + k] === g));
          expect(found, `${max}: ${piece}`).toBe(true);
        }
      });
    }
  });
});
