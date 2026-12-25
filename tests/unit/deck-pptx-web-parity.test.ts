import { describe, expect, it } from 'vitest';
import { chartSummary } from '../../src/deck/chart-summary.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { COLOR_ROLES } from '../../src/deck/types.js';
import { DIALECT_PRESETS } from '../../src/theme/dialect-presets.js';
import { PRESETS } from '../../src/theme/presets.js';

/** Entries are stored, so each part's text sits in the file as written. */
function parts(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, string>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength));
    const start = at + 30 + nameLength;
    out.set(name, new TextDecoder().decode(bytes.subarray(start, start + size)));
    at = start + size;
  }
  return out;
}

const deck = (slides: unknown[], theme?: string) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Parity', lang: 'en' },
  ...(theme === undefined ? {} : { theme }),
  slides,
});

function exported(input: unknown, options = {}) {
  const result = exportDeckPptx(input, options);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return { ...result, parts: parts(result.bytes as Uint8Array) };
}

const table = {
  id: 't',
  type: 'table',
  slot: 'body',
  columns: ['Region', 'Revenue'],
  rows: [['North', 12]],
};

const readable = (background: string) => [
  {
    id: `${background}-kpi`,
    layout: 'kpi',
    background,
    objects: [
      { id: `${background}--h`, type: 'text', slot: 'title', text: 'Figures' },
      { id: `${background}--a`, type: 'text', slot: 'metrics', text: '25%\nGrowth\nYear on year' },
      { id: `${background}--b`, type: 'text', slot: 'metrics', text: '98%\nHappy' },
    ],
  },
  {
    id: `${background}-table`,
    layout: 'title-content',
    background,
    objects: [
      { id: `${background}--th`, type: 'text', slot: 'title', text: 'Table' },
      { ...table, id: `${background}--t` },
    ],
  },
  {
    id: `${background}-roadmap`,
    layout: 'roadmap',
    background,
    objects: [
      { id: `${background}--p`, type: 'text', slot: 'phases', text: 'Plan\nWhat comes first' },
    ],
  },
  {
    id: `${background}-agenda`,
    layout: 'agenda',
    background,
    objects: [
      {
        id: `${background}--l`,
        type: 'text',
        slot: 'body',
        items: ['Opening', { text: 'Detail', level: 1 }, 'Close'],
      },
      {
        id: `${background}--c`,
        type: 'chart',
        chart: 'column',
        frame: { x: 700, y: 200, w: 480, h: 300 },
        categories: ['A', 'B'],
        series: [
          { name: 'One', values: [1, 2] },
          { name: 'Two', values: [2, 1] },
        ],
      },
    ],
  },
];

const luminance = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => {
    const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

/** Every run of every slide and chart that is under the contrast its size needs. */
function faint(files: Map<string, string>): string[] {
  const theme = files.get('ppt/theme/theme1.xml') as string;
  const scheme = (name: string): string =>
    new RegExp(`<a:${name}><a:srgbClr val="([0-9A-F]{6})"`, 'u').exec(theme)?.[1] as string;
  const colour = (xml: string): string | undefined => {
    const found = /<a:solidFill><a:(schemeClr|srgbClr) val="(\w+)"/u.exec(xml);
    if (found === null) return undefined;
    return found[1] === 'srgbClr' ? found[2] : scheme(found[2] as string);
  };
  const out: string[] = [];
  for (const [name, xml] of files) {
    if (!/^ppt\/slides\/slide\d+\.xml$/u.test(name)) continue;
    const page = colour(/<p:bg>.*?<\/p:bg>/su.exec(xml)?.[0] ?? '') ?? scheme('lt1');
    const check = (body: string, under: string) => {
      for (const [, props = '', fill = '', text = ''] of body.matchAll(
        /<a:(?:r|fld [^>]*)><a:rPr ([^>]*)>(.*?)<\/a:rPr><a:t>([^<]*)<\/a:t>/gsu,
      )) {
        const size = Number(/sz="(\d+)"/u.exec(props)?.[1]);
        const large = size >= 1800 || (size >= 1400 && props.includes('b="1"'));
        const ink = colour(fill) as string;
        if (ratio(ink, under) < (large ? 3 : 4.5)) {
          out.push(`${name} "${text}" ${ink} on ${under}`);
        }
      }
    };
    for (const [shape] of xml.matchAll(/<p:sp>.*?<\/p:sp>/gsu)) {
      const own = colour(/<p:spPr>.*?<\/p:spPr>/su.exec(shape)?.[0]?.split('<a:ln')[0] ?? '');
      check(shape, own ?? page);
    }
    // A table sits on the slide's own page colour, with or without a panel.
    for (const [frame] of xml.matchAll(/<a:tbl>.*?<\/a:tbl>/gsu)) check(frame, scheme('lt1'));
    const rels = files.get(`${name.replace('slides/', 'slides/_rels/')}.rels`) ?? '';
    for (const [, chart] of rels.matchAll(/charts\/(chart\d+\.xml)/gu)) {
      const axis = files.get(`ppt/charts/${chart}`) as string;
      for (const [, fill = ''] of axis.matchAll(/<a:defRPr sz="\d+">(.*?)<\/a:defRPr>/gsu)) {
        const ink = colour(fill) as string;
        if (ratio(ink, page) < 4.5) out.push(`${name} ${chart} ${ink} on ${page}`);
      }
    }
  }
  return out;
}

const THEMES = [...Object.keys(PRESETS), ...Object.keys(DIALECT_PRESETS)];

describe('words on every slide background', () => {
  it.each(THEMES)('%s reads in both schemes', (theme) => {
    for (const scheme of ['light', 'dark'] as const) {
      const input = deck(COLOR_ROLES.flatMap(readable), theme);
      const result = exported(input, { scheme });
      expect(faint(result.parts), scheme).toEqual([]);
    }
  });

  it('looks at the footer, the page number, a figure label, a table header and a phase', () => {
    const files = exported(deck(readable('border'))).parts;
    const xml = [...files].filter(([name]) => /slides\/slide\d+\.xml$/u.test(name)).join('');
    for (const word of ['Parity', '1', 'Growth', 'Region', '01']) {
      expect(xml, word).toContain(`<a:t>${word}</a:t>`);
    }
  });
});

const slideOne = (files: Map<string, string>): string =>
  files.get('ppt/slides/slide1.xml') as string;

describe('a table on a slide with a background', () => {
  const slide = (background: string) =>
    deck([{ id: 's', layout: 'title-content', background, objects: [table] }]);

  it('sits on a page-coloured panel reaching past it, as on the web', () => {
    const xml = slideOne(exported(slide('accent')).parts);
    const panel = /<p:sp><p:nvSpPr><p:cNvPr [^>]*name="t panel".*?<\/p:sp>/su.exec(xml)?.[0];
    expect(panel).toContain('<a:solidFill><a:schemeClr val="lt1"/>');
    const offset = (part: string) => Number(/<a:off x="(\d+)"/u.exec(part)?.[1]);
    expect(offset(xml.slice(xml.indexOf('<p:graphicFrame>'))) - offset(panel as string)).toBe(
      10 * 9525,
    );
    expect(xml.indexOf('name="t panel"')).toBeLessThan(xml.indexOf('<a:tbl>'));
  });

  it('has none on a plain slide', () => {
    expect(slideOne(exported(slide('background')).parts)).not.toContain('t panel');
  });
});

describe('content that does not fit', () => {
  const bullets = deck([
    {
      id: 's',
      layout: 'title-content',
      objects: [
        {
          id: 'l',
          type: 'text',
          slot: 'body',
          items: Array.from({ length: 30 }, (_, i) => `Point ${i + 1}`),
        },
      ],
    },
  ]);
  const rows = deck([
    {
      id: 's',
      layout: 'title-content',
      objects: [{ ...table, rows: Array.from({ length: 40 }, (_, i) => [`Row ${i}`, i]) }],
    },
  ]);

  const webErrors = (input: unknown): unknown => {
    try {
      compileDeck(input);
    } catch (error) {
      return (error as { details: { diagnostics: { severity: string; message: string }[] } })
        .details.diagnostics;
    }
    return [];
  };

  it.each([
    ['text', bullets],
    ['a table', rows],
  ])('refuses %s with the web deck’s own finding and writes nothing', (_, input) => {
    const result = exportDeckPptx(input);
    expect(result.ok).toBe(false);
    expect(result.bytes).toBeUndefined();
    const errors = result.diagnostics.filter((d) => d.severity === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.code).toBe('SPEC_BOUNDS_ERROR');
    expect(webErrors(input)).toContainEqual(
      expect.objectContaining({ severity: 'error', message: errors[0]?.message }),
    );
  });

  it.each([
    ['text', bullets],
    ['a table', rows],
  ])('writes %s when overflow is allowed and reports a major loss', (_, input) => {
    const result = exported(input, { allowOverflow: true });
    expect(result.report?.summary).toMatchObject({ major: 1, minor: 0 });
    expect(result.report?.slides[0]?.objects[0]?.loss).toBe('major');
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(exportDeckPptx(input, { allowOverflow: true, strict: true }).ok).toBe(false);
  });
});

describe('an agenda with nested items', () => {
  it('numbers and rules every row in one sequence, the nested one set in', () => {
    const xml = slideOne(exported(deck([readable('background')[3]])).parts);
    expect(xml.match(/<a:buAutoNum type="arabicPlain"\/>/gu)).toHaveLength(3);
    expect(xml.match(/name="Decoration \d+ row rule"/gu)).toHaveLength(2);
    const margins = [...xml.matchAll(/<a:pPr marL="(\d+)" indent="-\d+"/gu)].map((m) =>
      Number(m[1]),
    );
    expect(margins[1]).toBeGreaterThan(margins[0] as number);
    expect(margins[2]).toBe(margins[0]);
    // A paragraph on another level would start its own count.
    expect(xml).not.toContain(' lvl="');
  });
});

describe('a pie beside a doughnut', () => {
  const share = (id: string, chart: string, x: number) => ({
    id,
    type: 'chart',
    chart,
    frame: { x, y: 180, w: 520, h: 460 },
    categories: ['Direct sales channel', 'Partners', 'Online'],
    series: [{ name: 'Share', values: [50, 30, 20] }],
  });
  const slide = deck([
    { id: 's', layout: 'blank', objects: [share('p', 'pie', 80), share('d', 'doughnut', 680)] },
  ]);

  it('is composed alike: one diameter, legends underneath, shares in a column', () => {
    const files = exported(slide).parts;
    const size = (chart: string) =>
      /<c:manualLayout>.*?<c:w val="([\d.]+)"\/><c:h val="([\d.]+)"/su
        .exec(files.get(`ppt/charts/${chart}.xml`) as string)
        ?.slice(1);
    expect(size('chart1')).toBeDefined();
    expect(size('chart1')).toEqual(size('chart2'));
    const xml = slideOne(files);
    for (const id of ['p', 'd']) {
      for (const [n, percent] of [
        [1, '50%'],
        [2, '30%'],
        [3, '20%'],
      ] as const) {
        const box = new RegExp(`name="${id} share ${n}".*?</p:sp>`, 'su').exec(xml)?.[0];
        expect(box).toContain(`<a:t>${percent}</a:t>`);
        expect(box).toContain('algn="r"');
        expect(box).toContain('sz="1500"');
      }
    }
    expect(files.get('ppt/charts/chart1.xml')).not.toContain('<c:showVal val="1"/>');
    expect(files.get('ppt/charts/chart1.xml')).not.toContain('<c:showPercent val="1"/>');
  });
});

describe('a chart with no alternative text', () => {
  const chart = {
    id: 'c',
    type: 'chart' as const,
    chart: 'column' as const,
    frame: { x: 80, y: 80, w: 800, h: 480 },
    categories: ['Q1', 'Q2'],
    series: [{ name: 'Sales "A" & B', values: [1, 2] }],
  };
  const slide = deck([{ id: 's', layout: 'blank', objects: [chart] }]);

  it('is described by the same summary of its data as on the web', () => {
    const summary = chartSummary(chart);
    expect(summary).toBe('column chart. Sales "A" & B: Q1 1, Q2 2');
    const escaped = summary.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
    expect(slideOne(exported(slide).parts)).toContain(`descr="${escaped}"`);
    expect(compileDeck(slide).html).toContain(`aria-label="${escaped}"`);
  });
});
