import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { numberMarks } from '../../src/data/number-marks.js';
import { valueLabel } from '../../src/deck/chart-format.js';
import { wantedLabels } from '../../src/deck/chart-labels.js';
import { resolveDeck } from '../../src/deck/geometry.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { lineMeets } from '../../src/deck/label-collisions.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { createMeasurer } from '../../src/deck/text-metrics.js';
import { niceBounds } from '../../src/render/chart-scales.js';

/** Read the stored (uncompressed) entries of a ZIP. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, string>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength));
    const data = bytes.subarray(at + 30 + nameLength, at + 30 + nameLength + size);
    out.set(name, new TextDecoder().decode(data));
    at += 30 + nameLength + size;
  }
  return out;
}

/** The inner text of each `open`…`close` pair; the elements read here do not nest. */
const inside = (xml: string, open: string, close: string): string[] =>
  xml
    .split(open)
    .slice(1)
    .map((part) => part.slice(0, part.indexOf(close)));

const NAMES = [
  'Đồng bằng sông Cửu Long mở rộng',
  'Trung du và miền núi phía Bắc',
  'Bắc Trung Bộ và Duyên hải',
  'Thành phố Hồ Chí Minh và vùng phụ cận',
  'Tây Nguyên',
  'Đông Nam Bộ',
];

type Kind = 'column' | 'bar' | 'line' | 'area' | 'pie' | 'doughnut';

interface Spec {
  kind: Kind;
  values: number[][];
  categories?: string[];
  frame?: { x: number; y: number; w: number; h: number };
}

const WIDE = { x: 80, y: 192, w: 1120, h: 416 };
const SMALL = { x: 40, y: 40, w: 420, h: 260 };

function chartDeck({ kind, values, categories, frame = WIDE }: Spec) {
  const count = values[0]?.length ?? 0;
  const object = {
    id: 'c',
    type: 'chart',
    chart: kind,
    categories: categories ?? Array.from({ length: count }, (_, i) => `Q${i + 1}`),
    series: values.map((v, i) => ({ name: `Chuỗi ${i + 1}`, values: v })),
    frame,
  };
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'T', lang: 'vi' },
    slides: [{ id: 's', layout: 'blank', objects: [object] }],
  };
}

interface Label {
  series: number;
  point: number;
  format: string;
  position: string | undefined;
}

function read(spec: Spec, options = {}) {
  // Some of these charts have more categories than a slide can name, which both
  // outputs refuse; the labels they plan are still what is tested.
  const result = exportDeckPptx(chartDeck(spec), { allowOverflow: true, ...options });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  const parts = unzip(result.bytes as Uint8Array);
  const xml = parts.get('ppt/charts/chart1.xml') as string;
  const labels: Label[] = inside(xml, '<c:ser>', '</c:ser>').flatMap((ser, series) =>
    inside(ser, '<c:dLbl>', '</c:dLbl>').flatMap((body) => {
      const format = /formatCode="([^"]*)"/u.exec(body)?.[1];
      const point = Number(/<c:idx val="(\d+)"/u.exec(body)?.[1]);
      return format === undefined
        ? []
        : [
            {
              series,
              point,
              format: format.replaceAll('&quot;', '"'),
              position: /<c:dLblPos val="(\w+)"/u.exec(body)?.[1],
            },
          ];
    }),
  );
  return { result, parts, xml, labels, slide: parts.get('ppt/slides/slide1.xml') as string };
}

const num = (xml: string, tag: string): number =>
  Number(new RegExp(`<c:${tag} val="([^"]+)"`, 'u').exec(xml)?.[1]);

/** A label's text as Office formats it. */
function shown(value: number, format: string): string {
  if (format.startsWith('"')) return format.slice(1, -1);
  // A quoted unit ends the format, and each comma before it divides by a thousand.
  const [digits = '', unit = ''] = (format.split(';')[0] as string).split('"');
  const commas = digits.length - digits.replace(/,+$/u, '').length;
  const decimals = digits.replace(/,+$/u, '').split('.')[1]?.length ?? 0;
  const scaled = (value / 1000 ** commas).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${scaled}${unit}`;
}

interface Box {
  l: number;
  r: number;
  t: number;
  b: number;
}

const hit = (a: Box, b: Box) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;

/** Where Office draws each written label and bar, from what the file says. */
function geometry(spec: Spec, chart: ReturnType<typeof read>) {
  const { xml, labels } = chart;
  const frame = spec.frame ?? WIDE;
  const font = resolveDeck(chartDeck(spec) as never).theme.body;
  const measurer = createMeasurer(font, 700);
  const layout = inside(xml, '<c:manualLayout>', '</c:manualLayout>')[0] ?? '';
  const plot = {
    x: num(layout, 'x') * frame.w,
    y: num(layout, 'y') * frame.h,
    w: num(layout, 'w') * frame.w,
    h: num(layout, 'h') * frame.h,
  };
  const min = num(xml, 'min');
  const max = num(xml, 'max');
  const share = (v: number) => (v - min) / (max - min);
  const n = spec.values[0]?.length ?? 0;
  const k = spec.values.length;
  const bar = (series: number, point: number): Box => {
    const along = spec.kind === 'bar' ? plot.h : plot.w;
    const band = along / n;
    const thick = band / (k + 0.7);
    const from = point * band + thick * (0.35 + series);
    const a = share(0);
    const b = share(spec.values[series]?.[point] as number);
    const [low, high] = [Math.min(a, b), Math.max(a, b)];
    return spec.kind === 'bar'
      ? {
          l: plot.x + low * plot.w,
          r: plot.x + high * plot.w,
          t: plot.y + from,
          b: plot.y + from + thick,
        }
      : {
          l: plot.x + from,
          r: plot.x + from + thick,
          t: plot.y + plot.h * (1 - high),
          b: plot.y + plot.h * (1 - low),
        };
  };
  const boxes = labels.map(({ series, point, format, position }): Box => {
    const value = spec.values[series]?.[point] as number;
    const width = measurer.width(shown(value, format), 16);
    if (spec.kind === 'line') {
      const cx = plot.x + ((point + 0.5) * plot.w) / n;
      const cy = plot.y + plot.h * (1 - share(value));
      if (position === 'r') return { l: cx + 8, r: cx + 8 + width, t: cy - 8, b: cy + 8 };
      if (position === 'l') return { l: cx - 8 - width, r: cx - 8, t: cy - 8, b: cy + 8 };
      const top = position === 'b' ? cy + 6 : cy - 22;
      return { l: cx - width / 2, r: cx + width / 2, t: top, b: top + 16 };
    }
    const own = bar(series, point);
    if (spec.kind === 'bar') {
      const cy = (own.t + own.b) / 2;
      let l = value < 0 ? own.l - 4 - width : own.r + 4;
      if (position === 'inEnd') l = own.l + 4;
      return { l, r: l + width, t: cy - 7, b: cy + 7 };
    }
    const cx = (own.l + own.r) / 2;
    let t = value < 0 ? own.b + 3 : own.t - 18;
    if (position === 'inEnd') t = own.b - 18;
    return { l: cx - width / 2, r: cx + width / 2, t, b: t + 15 };
  });
  const bars =
    spec.kind === 'column' || spec.kind === 'bar'
      ? spec.values.flatMap((v, s) => v.map((_, p) => bar(s, p)))
      : [];
  // An inside label must lie within its own bar and may cover no other.
  const owners = labels.map((label) =>
    label.position === 'inEnd' ? bar(label.series, label.point) : undefined,
  );
  const strokes =
    spec.kind === 'line'
      ? spec.values.map((v) =>
          v.map((value, i) => ({
            x: plot.x + ((i + 0.5) * plot.w) / n,
            y: plot.y + plot.h * (1 - share(value)),
          })),
        )
      : [];
  return { boxes, bars, owners, frame, strokes };
}

const MAGNITUDES: Record<string, (s: number, p: number) => number> = {
  units: (s, p) => 10 * (p + 1) + s,
  millions: (s, p) => 1_000_000 + 37_000 * s + 11_000 * p,
  decimals: (s, p) => 0.333333333333 * (p + 1) + s / 7,
  negatives: (s, p) => ((s + p) % 2 === 0 ? -1 : 1) * (40 - 3 * p + s),
  close: (s, p) => 100 + 2 * p + ((s + p) % 2),
};

describe('pptx chart value labels', () => {
  it.each(['column', 'bar', 'line'] as const)('never overlap on a %s chart', (kind) => {
    let written = 0;
    for (const series of [1, 2, 3, 5]) {
      for (const count of [2, 4, 8, 14]) {
        for (const [magnitude, value] of Object.entries(MAGNITUDES)) {
          for (const frame of [WIDE, SMALL]) {
            const values = Array.from({ length: series }, (_, s) =>
              Array.from({ length: count }, (_, p) => value(s, p)),
            );
            const categories = Array.from(
              { length: count },
              (_, i) => `${NAMES[i % NAMES.length]} ${i}`,
            );
            const spec = { kind, values, categories, frame };
            const chart = read(spec);
            const { boxes, bars, owners, strokes } = geometry(spec, chart);
            const where = `${kind} ${series}x${count} ${magnitude} ${frame.w}`;
            written += boxes.length;
            boxes.forEach((box, i) => {
              expect(box.l, where).toBeGreaterThanOrEqual(0);
              expect(box.r, where).toBeLessThanOrEqual(frame.w);
              expect(box.t, where).toBeGreaterThanOrEqual(0);
              expect(box.b, where).toBeLessThanOrEqual(frame.h);
              for (const other of boxes.slice(i + 1)) expect(hit(box, other), where).toBe(false);
              for (const line of strokes) {
                const crossed = line.some(
                  (to, p) => p > 0 && lineMeets(line[p - 1] as typeof to, to, box),
                );
                expect(crossed, where).toBe(false);
              }
              const own = owners[i];
              if (own) {
                expect(box.l >= own.l && box.r <= own.r && box.b <= own.b, where).toBe(true);
              }
              for (const mark of bars) {
                const same = own && mark.l === own.l && mark.t === own.t;
                if (!same) expect(hit(box, mark), where).toBe(false);
              }
            });
          }
        }
      }
    }
    expect(written).toBeGreaterThan(500);
  });

  it('writes one value at a shared marker in both web sizes and PowerPoint', () => {
    const spec: Spec = {
      kind: 'line',
      values: [
        [20, 40, 70],
        [75, 40, 23],
      ],
    };
    const { html, diagnostics } = compileDeck(chartDeck(spec));
    expect(diagnostics.map((d) => d.details?.rule)).not.toContain('deck/chart-label-omitted');
    const drawings = html.split('<svg').filter((svg) => svg.includes('ak-chart-point '));
    expect(drawings).toHaveLength(2);
    for (const svg of drawings) {
      expect(svg.match(/<text class="ak-chart-value"[^>]*>40<\/text>/gu)).toHaveLength(1);
    }
    const native = read(spec);
    expect(native.labels.filter((l) => l.point === 1)).toHaveLength(1);
    expect(native.result.report?.deck.map((n) => n.code)).not.toContain('chart-labels-omitted');
    expect(read({ ...spec, kind: 'column' }).labels.filter((l) => l.point === 1)).toHaveLength(2);
  });

  it('writes every label that has room', () => {
    for (const kind of ['column', 'bar', 'line'] as const) {
      expect(read({ kind, values: [[120, 80, 200]] }).labels, kind).toHaveLength(3);
    }
  });

  it('labels every point of a single area series, on an unseen line', () => {
    const { xml } = read({ kind: 'area', values: [[8.5, 12, 15]] }, { strict: true });
    expect(inside(xml, '<c:areaChart>', '</c:areaChart>')[0]).not.toContain('<c:dLbl>');
    const lines = inside(xml, '<c:lineChart>', '</c:lineChart>')[0] ?? '';
    expect(inside(lines, '<c:dLbl>', '</c:dLbl>')).toHaveLength(3);
    expect(lines).toContain('<a:ln><a:noFill/></a:ln>');
    // The first point is on the value axis, so its label moves inwards.
    expect(lines).toMatch(/<c:idx val="0"\/><c:layout><c:manualLayout><c:x val="0\.\d+"/u);
  });

  it('labels the top edge and each last point of several area series', () => {
    const values = [
      [9, 1, 9, 1],
      [1, 9, 1, 2],
    ];
    expect(wantedLabels('area', values).map((s) => s.all)).toEqual([
      [0, 2, 3],
      [1, 3],
    ]);
    const { labels } = read({ kind: 'area', values });
    // The unseen lines come after the areas, so their series count on from them.
    const written = labels.map((l) => `${l.series - values.length}:${l.point}`);
    for (const label of written) expect(['0:0', '0:2', '0:3', '1:1', '1:3']).toContain(label);
    expect(written).toEqual(expect.arrayContaining(['0:2', '0:3', '1:1', '1:3']));
  });

  it.each(['column', 'bar', 'line'] as const)(
    'labels all of a %s series, or only its highest, lowest and last',
    (kind) => {
      for (const count of [3, 8, 14, 24]) {
        const values = [1, 2, 3].map((s) =>
          Array.from({ length: count }, (_, p) => 1_000_000 + 1_000 * ((p * 7 + s * 3) % count)),
        );
        for (const frame of [WIDE, SMALL]) {
          const { labels } = read({ kind, values, frame });
          values.forEach((series, s) => {
            const points = labels.filter((l) => l.series === s).map((l) => l.point);
            const key = new Set([
              series.indexOf(Math.max(...series)),
              series.indexOf(Math.min(...series)),
              count - 1,
            ]);
            if (points.length === count) return;
            for (const point of points) expect(key, `${kind} ${count}`).toContain(point);
          });
        }
      }
    },
  );

  it.each(['pie', 'doughnut'] as const)('keeps every %s share in the legend', (kind) => {
    const categories = ['Lớn', 'Nhỏ 1', 'Nhỏ 2', 'Nhỏ 3', 'Không'];
    const spec = { kind, values: [[965, 15, 12, 8, 0]], categories };
    const { xml, labels, parts, result, slide } = read(spec);
    // One rule per chart: not every share fits, so none is on a slice.
    expect(labels).toEqual([]);
    for (const name of ['Lớn (96,5%)', 'Nhỏ 1 (1,5%)', 'Nhỏ 3 (0,8%)', 'Không (0%)']) {
      expect(slide).toContain(`<a:t>${name}</a:t>`);
    }
    // The shares are drawn; the data keeps the names alone.
    expect(xml).toContain('<c:v>Nhỏ 1</c:v>');
    expect(xml).not.toContain('%)');
    const book = [...parts].find(([name]) => name.includes('embeddings'))?.[1];
    expect(book).not.toContain('%)');
    expect(result.report?.deck.map((n) => n.code)).toContain('chart-labels-omitted');
  });

  it('puts every share on its slice when all fit', () => {
    const { xml, labels } = read({ kind: 'pie', values: [[40, 35, 25]] });
    expect(labels.map((l) => l.point)).toEqual([0, 1, 2]);
    expect(xml).not.toContain('(40%)');
  });

  it('prints the same text as the web deck, and keeps full precision in the data', () => {
    const values = [12.3456789, 0.333333333333, 1234.5, 1000000.5, 2.01e12, 5, -40, -0.001];
    for (const value of values) {
      const chart = read({ kind: 'column', values: [[value]] });
      expect(chart.labels, `${value}`).toHaveLength(1);
      const bounds = niceBounds([{ label: 'a', values: [value] }]);
      // The format code is the English one; an application shows it with the
      // reader's marks, which for this deck's language are what the web prints.
      const { text } = valueLabel(value, bounds);
      expect(shown(value, chart.labels[0]?.format as string)).toBe(text);
      expect(chart.xml).toContain(`<c:v>${value}</c:v>`);
      const web = compileDeck(chartDeck({ kind: 'column', values: [[value]] })).html;
      const local = valueLabel(value, bounds, numberMarks('vi')).text;
      expect(web, `${value}`).toContain(`>${local}</text>`);
    }
  });

  it('writes large numbers in the short form of the axis', () => {
    const bounds = niceBounds([{ label: 'a', values: [2.01e12] }]);
    expect(valueLabel(2.01e12, bounds).text).toBe('2.01T');
    expect(valueLabel(1.25e12, bounds).text).toBe('1.25T');
    expect(valueLabel(2e12, bounds).text).toBe('2T');
    expect(valueLabel(900, bounds).text).toBe('900');
  });

  it.each(['column', 'bar', 'line', 'area'] as const)('gives a %s chart the web axis', (kind) => {
    for (const values of [
      [-40, 25, -5, 60],
      [1_200_000, 950_000, 20_000],
      [0.1, 0.3, 0.667],
      [100, 108, 111],
    ]) {
      const bounds = niceBounds([{ label: 'a', values }]);
      const { xml } = read({ kind, values: [values] });
      expect([num(xml, 'min'), num(xml, 'max'), num(xml, 'majorUnit')]).toEqual([
        bounds.min,
        bounds.max,
        bounds.step,
      ]);
      const category = inside(xml, '<c:catAx>', '</c:catAx>')[0] ?? '';
      expect(category).toContain(`<c:tickLblPos val="${bounds.min < 0 ? 'low' : 'nextTo'}"/>`);
    }
  });

  it('draws the doughnut total and series name over the hole', () => {
    const { slide, result } = read({ kind: 'doughnut', values: [[600, 400]] }, { strict: true });
    const centre = inside(slide, '<p:sp>', '</p:sp>').find((s) => s.includes('name="c centre"'));
    expect(centre).toContain('<a:t>1.000</a:t>');
    expect(centre).toContain('<a:t>Chuỗi 1</a:t>');
    expect(slide.indexOf('name="c centre"')).toBeGreaterThan(slide.indexOf('<p:graphicFrame>'));
    expect(JSON.stringify(result.report)).not.toContain('not drawn');
  });

  it('says in text output what it left out, without failing strict', async () => {
    let err = '';
    const io = {
      stdout: () => true,
      stderr: (t: string) => {
        err += t;
        return true;
      },
    };
    const dir = mkdtempSync(join(tmpdir(), 'pptx-labels-'));
    const source = join(dir, 'deck.json');
    const values = [1, 2, 3].map(() => Array.from({ length: 14 }, () => 1_000_000));
    writeFileSync(source, JSON.stringify(chartDeck({ kind: 'column', values })));
    const out = join(dir, 'out.pptx');
    const code = await run(['export', source, '--format', 'pptx', '--out', out, '--strict'], io);
    rmSync(dir, { recursive: true });
    expect(code).toBe(0);
    expect(err).toMatch(/note: chart-labels-omitted: slide 1 \[c\]: \d+ of 42 value labels/u);
  });
});

describe('pptx chart numbers in a deck with other marks', () => {
  it('writes format codes the English way and drawn text with the deck marks', () => {
    const bars = read({ kind: 'column', values: [[1480.5, 2200]] });
    // Office shows a number format with the reader's marks, so none is swapped.
    expect(bars.labels.map((label) => label.format)).toEqual(['#,##0.0', '#,##0']);
    expect(bars.xml).toContain('<c:v>1480.5</c:v>');
    const ring = read({ kind: 'doughnut', values: [[1000, 500]] });
    expect(ring.slide).toContain('<a:t>1.500</a:t>');
    expect(ring.labels.map((label) => label.format)).toEqual(['0.0%', '0.0%']);
  });
});

describe('the margin between a line point label and another series', () => {
  /** Seeded, so that a failure names the same chart every run. */
  const random = (seed: number) => () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed / 2_147_483_647;
  };

  it('keeps every web label clearly nearer its own point', () => {
    const near: string[] = [];
    let written = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const next = random(seed);
      const values = Array.from({ length: 4 }, () =>
        Array.from({ length: 5 }, () => 10 + Math.floor(next() * 90)),
      );
      const { html } = compileDeck(chartDeck({ kind: 'line', values, frame: SMALL }), {
        allowOverflow: true,
      });
      // The page draws a chart once for wide screens and once, smaller, for phones.
      html.split('<svg').forEach((svg) => {
        const points = [
          ...svg.matchAll(/ak-chart-point ak-chart-s(\d+)"[^>]*? cx="([\d.]+)" cy="([\d.]+)"/gu),
        ].map(([, s, x, y]) => ({ s, x: Number(x), y: Number(y) }));
        const series = [...new Set(points.map((p) => p.s))];
        // A tied figure says whose it is by its tie.
        const untied = svg.replace(
          /<line class="ak-chart-tie [^>]*\/><text [^>]*>[^<]*<\/text>/gu,
          '',
        );
        for (const [, x, y, text] of untied.matchAll(
          /<text class="ak-chart-value" x="([\d.]+)" y="([\d.]+)"[^>]*>(\d+)<\/text>/gu,
        )) {
          written += 1;
          // The baseline lies about a third of the type below the middle.
          const gap = (p: { x: number; y: number }) =>
            Math.hypot(Number(x) - p.x, Number(y) - 5.5 - p.y);
          const readsAs = series.some((name, s) => {
            const mine = points.filter((p) => p.s === name);
            const rivals = points.filter((p) => p.s !== name);
            return (values[s] as number[]).some((value, i) => {
              const own = mine[i];
              return (
                value === Number(text) &&
                own !== undefined &&
                // Across its own point from a rival in the same category, a
                // label needs no margin over that rival, only to be nearer.
                rivals.every((p) =>
                  p.x === own.x && (Number(y) - 5.5 - own.y) * (own.y - p.y) > 0
                    ? gap(p) > gap(own)
                    : gap(p) >= 1.18 * gap(own),
                )
              );
            });
          });
          if (!readsAs) near.push(`seed ${seed}: ${text} at ${x},${y}`);
        }
      });
    }
    expect(written).toBeGreaterThan(100);
    expect(near).toEqual([]);
  });
});

describe('two lines that run close together', () => {
  const CHARTS = [
    [
      [100, 108, 110],
      [101, 107, 111],
    ],
    [
      [100, 108, 110, 116],
      [101, 107, 111, 115],
    ],
  ];

  interface Spot {
    x: number;
    y: number;
  }

  /** How many labels sit nearer to the other series' point than to their own. */
  function misread(
    values: number[][],
    points: Spot[][],
    labels: { series: number; point: number; at: Spot }[],
  ): number {
    return labels.filter(({ series, point, at }) => {
      const gap = (p: Spot) => Math.hypot(at.x - p.x, at.y - p.y);
      const own = gap(points[series]?.[point] as Spot);
      return values.some((_, s) => s !== series && points[s]?.some((p) => gap(p) <= own));
    }).length;
  }

  it.each(CHARTS)('are labelled at every point on the web and on a phone (%#)', (...values) => {
    const all = values.flat();
    const { html } = compileDeck(chartDeck({ kind: 'line', values }));
    const drawings = html.split('<svg').filter((svg) => svg.includes('ak-chart-point '));
    expect(drawings).toHaveLength(2);
    for (const svg of drawings) {
      const circles = [...svg.matchAll(/ak-chart-point [^>]*? cx="([\d.]+)" cy="([\d.]+)"/gu)].map(
        ([, x, y]) => ({ x: Number(x), y: Number(y) }),
      );
      const n = values[0]?.length ?? 0;
      const points = values.map((_, s) => circles.slice(s * n, (s + 1) * n));
      const labels = [
        ...svg.matchAll(
          /<text class="ak-chart-value" x="([\d.]+)" y="([\d.]+)"[^>]*>(\d+)<\/text>/gu,
        ),
      ].map(([, x, y, text]) => {
        const flat = all.indexOf(Number(text));
        // The baseline lies about a third of the type below the middle.
        const at = { x: Number(x), y: Number(y) - 5.5 };
        return { series: Math.floor(flat / n), point: flat % n, at };
      });
      expect(labels).toHaveLength(all.length);
      expect(misread(values, points, labels)).toBe(0);
    }
  });

  it.each(CHARTS)('are labelled at every point in PowerPoint (%#)', (...values) => {
    const spec = { kind: 'line' as const, values };
    const chart = read(spec);
    expect(chart.labels).toHaveLength(values.flat().length);
    const { boxes, strokes } = geometry(spec, chart);
    const labels = chart.labels.map(({ series, point }, i) => {
      const box = boxes[i] as Box;
      return { series, point, at: { x: (box.l + box.r) / 2, y: (box.t + box.b) / 2 } };
    });
    expect(misread(values, strokes, labels)).toBe(0);
  });
});
