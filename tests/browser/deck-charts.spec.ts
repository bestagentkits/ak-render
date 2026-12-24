import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { presetNames } from '../../src/theme/presets.js';

const NAMES = [
  'Đồng bằng sông Cửu Long',
  'Miền núi phía Bắc',
  'Duyên hải miền Trung',
  'TP. Hồ Chí Minh',
  'Tây Nguyên',
  'Đông Nam Bộ',
  'Hà Nội',
  'Đà Nẵng',
];

const WIDE = { x: 80, y: 150, w: 1120, h: 500 };
const SMALL = { x: 40, y: 150, w: 420, h: 280 };

const chart = (
  kind: string,
  values: number[][],
  categories = values[0]?.map((_, i) => NAMES[i % NAMES.length] as string) ?? [],
  frame = WIDE,
) => ({
  type: 'chart',
  chart: kind,
  title: kind,
  categories,
  series: values.map((v, i) => ({ name: `Chuỗi ${i + 1}`, values: v })),
  frame,
});

const many = (series: number, count: number, value: (s: number, p: number) => number) =>
  Array.from({ length: series }, (_, s) => Array.from({ length: count }, (_, p) => value(s, p)));

const quarters = (n: number) => Array.from({ length: n }, (_, i) => `Q${i + 1}`);
const months = Array.from({ length: 14 }, (_, i) => `Tháng ${i + 1}`);

const millions = many(3, 8, (s, p) => 1_000_000.5 + 37_000 * s * (p % 3) + 11_000 * p);
const signed = [
  [12.3456789, -40, 5, -0.333333333333, 1234.5, -600],
  [-300, 25, -5, 60, -1000, 900],
];

const CHARTS = [
  chart('column', millions, quarters(8)),
  chart('bar', millions),
  chart('line', millions, quarters(8)),
  chart(
    'line',
    [
      [100, 108, 110],
      [101, 107, 111],
    ],
    ['T1', 'T2', 'T3'],
  ),
  chart('area', [[8.5, 12, 15, 21]], ['T1', 'T2', 'T3', 'T4']),
  chart('line', [months.map((_, i) => 1234.5 + 97 * (i % 5))], months),
  chart('column', signed),
  chart('bar', signed),
  chart('line', signed),
  chart('area', [signed[1] as number[]]),
  chart(
    'column',
    [
      [120, 80, 200, 45],
      [60, 90, 30, 150],
    ],
    NAMES.slice(0, 4),
    SMALL,
  ),
  chart(
    'line',
    many(4, 6, (s, p) => 100 + 2 * p + ((s + p) % 2)),
  ),
  chart(
    'column',
    many(1, 8, (_, p) => -1000 + 130 * p),
  ),
  chart(
    'bar',
    many(5, 4, (s, p) => (p % 2 === 0 ? -1 : 1) * (40 + s)),
  ),
];

const deck = (objects: object[], extra: object = {}) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Charts', lang: 'vi' },
  slides: objects.map((object, i) => ({
    id: `s${i}`,
    layout: 'blank',
    objects: [{ id: `c${i}`, ...object }],
    ...extra,
  })),
});

async function open(page: Page, html: string): Promise<void> {
  const file = test.info().outputPath('charts.html');
  writeFileSync(file, html);
  await page.goto(pathToFileURL(file).href);
}

/** Every value label that covers something it should not, from real layout boxes. */
function clashes() {
  type Box = { left: number; right: number; top: number; bottom: number };
  // A text box includes the face's line gap; the figures sit inside it.
  const figures = (el: Element): Box => {
    const { left, right, top, bottom, height } = el.getBoundingClientRect();
    return { left, right, top: top + height * 0.12, bottom: bottom - height * 0.12 };
  };
  const meet = (a: Box, b: Box) =>
    a.left < b.right - 0.5 &&
    a.right > b.left + 0.5 &&
    a.top < b.bottom - 0.5 &&
    a.bottom > b.top + 0.5;
  const found: string[] = [];
  let written = 0;
  for (const svg of document.querySelectorAll<SVGSVGElement>('svg.ak-plot')) {
    if (svg.getBoundingClientRect().width === 0) continue;
    const where = `${svg.closest('.ak-slide')?.id} ${svg.closest('.ak-obj')?.id}`;
    const values = [...svg.querySelectorAll('.ak-chart-value')];
    const others = [...svg.querySelectorAll('.ak-chart-label, rect.ak-chart-bar')];
    // Lines and markers, as points on screen.
    const strokes = [...svg.querySelectorAll<SVGPathElement>('path.ak-chart-line')].flatMap(
      (path) => {
        const to = path.getScreenCTM() as DOMMatrix;
        return Array.from({ length: 801 }, (_, i) =>
          path.getPointAtLength((path.getTotalLength() * i) / 800).matrixTransform(to),
        );
      },
    );
    written += values.length;
    values.forEach((value, i) => {
      const box = figures(value);
      const say = (what: string) => found.push(`${where} "${value.textContent}" over ${what}`);
      for (const other of values.slice(i + 1)) {
        if (meet(box, figures(other))) say(`"${other.textContent}"`);
      }
      for (const other of others) {
        const target = other.tagName === 'rect' ? other.getBoundingClientRect() : figures(other);
        if (meet(box, target)) say(other.textContent?.trim() || other.getAttribute('class') || '');
      }
      if (
        strokes.some((p) => p.x > box.left && p.x < box.right && p.y > box.top && p.y < box.bottom)
      ) {
        say('a series line');
      }
    });
  }
  return { found, written };
}

test.describe('deck chart value labels', () => {
  // Without script every slide is laid out one after another.
  test.use({ javaScriptEnabled: false });

  for (const [name, viewport, atLeast] of [
    ['stage', { width: 1280, height: 800 }, 80],
    // Fewer on a phone: a figure that does not clearly favour its own point is left out.
    ['phone', { width: 390, height: 800 }, 75],
  ] as const) {
    test(`cover no mark, line, axis text or each other (${name})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(page, compileDeck(deck(CHARTS), { allowOverflow: true }).html);
      const { found, written } = await page.evaluate(clashes);
      expect(found).toEqual([]);
      expect(written).toBeGreaterThan(atLeast);
    });
  }

  test('write a negative bar value past its own end', async ({ page }) => {
    await open(page, compileDeck(deck([chart('bar', [[-600, 900]], ['a', 'b'])])).html);
    const svg = page.locator('svg.ak-plot--wide');
    const bar = await svg.locator('rect.ak-chart-bar').first().boundingBox();
    const text = await svg.locator('.ak-chart-value', { hasText: '-600' }).boundingBox();
    expect((text?.x ?? 0) + (text?.width ?? 0)).toBeLessThanOrEqual(bar?.x ?? 0);
  });
});

test('a chart title is set in the bold heading face', async ({ page }) => {
  await open(page, compileDeck(deck([chart('column', [[1, 2]], ['a', 'b'])])).html);
  const found = await page.locator('.ak-plot-title').evaluate((title) => {
    const { fontSize, fontWeight, lineHeight, fontFamily } = getComputedStyle(title);
    const probe = title.appendChild(document.createElement('span'));
    probe.style.fontFamily = 'var(--ak-font-heading)';
    const heading = getComputedStyle(probe).fontFamily;
    probe.remove();
    return { fontSize, fontWeight, lineHeight, heading: fontFamily === heading };
  });
  expect(found).toEqual({ fontSize: '20px', fontWeight: '700', lineHeight: '28px', heading: true });
});

/** The stored entries of a ZIP, as one string. */
const zipText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const rgb = (hex: string | undefined): number[] =>
  [0, 2, 4].map((at) => Number.parseInt(hex?.slice(at, at + 2) ?? '', 16));

/** The slice fills of a pie, reading theme accents out of the theme. */
function pptxSlices(file: string): number[][] {
  const accent = (n: string) =>
    new RegExp(`<a:accent${n}><a:srgbClr val="(\\w{6})"`, 'u').exec(file)?.[1];
  const fills =
    /<c:bubble3D val="0"\/><c:spPr><a:solidFill><a:(?:schemeClr val="accent(\d)"|srgbClr val="(\w{6})")/gu;
  return [...file.matchAll(fills)].map(([, slot, own]) => rgb(own ?? accent(slot as string)));
}

test('PowerPoint and the web give each series the same colour in every theme', async ({ page }) => {
  test.setTimeout(180_000);
  const categories = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const pie = chart('pie', [categories.map(() => 1)], categories);
  for (const theme of presetNames()) {
    const input = { ...deck([pie]), theme: { preset: theme } };
    await open(page, compileDeck(input).html);
    for (const scheme of ['light', 'dark'] as const) {
      const web = await page.evaluate((mode) => {
        document.documentElement.setAttribute('data-theme', mode);
        const canvas = document.createElement('canvas').getContext('2d');
        return [...document.querySelectorAll('svg.ak-plot--wide path.ak-chart-slice')].map(
          (slice) => {
            if (canvas === null) return '';
            canvas.fillStyle = getComputedStyle(slice).fill;
            canvas.fillRect(0, 0, 1, 1);
            return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)];
          },
        );
      }, scheme);
      const file = zipText(exportDeckPptx(input, { scheme }).bytes as Uint8Array);
      const office = pptxSlices(file);
      expect(office).toHaveLength(8);
      expect(new Set(office.map(String)).size, `${theme} ${scheme}`).toBe(8);
      expect(web).toHaveLength(8);
      web.forEach((color, i) => {
        const off = (color as number[]).map((v, c) => Math.abs(v - (office[i]?.[c] ?? -9)));
        expect(Math.max(...off), `${theme} ${scheme} series ${i + 1}`).toBeLessThanOrEqual(1);
      });
    }
  }
});

test('eight series keep eight colours on bars, lines and legends', async ({ page }) => {
  const rows = Array.from({ length: 8 }, (_, s) => [s + 1, s + 2]);
  for (const kind of ['column', 'bar', 'line', 'area']) {
    await open(page, compileDeck(deck([chart(kind, rows, ['a', 'b'])])).html);
    const paint = await page.evaluate(() => {
      const fill = (selector: string, property: 'fill' | 'stroke') =>
        [...document.querySelectorAll(selector)].map((mark) =>
          property === 'fill'
            ? getComputedStyle(mark).getPropertyValue('--s')
            : getComputedStyle(mark)[property],
        );
      return {
        marks: fill('svg.ak-plot--wide :is(rect.ak-chart-bar, path.ak-chart-line)', 'fill'),
        legend: fill('.ak-plot-legend li', 'fill'),
      };
    });
    expect(new Set(paint.marks).size, kind).toBe(8);
    expect(new Set(paint.legend).size, kind).toBe(8);
  }
});

test('series colours also match on the strong slide backgrounds', async ({ page }) => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const pie = chart('pie', [names.map(() => 1)], names);
  for (const background of ['accent', 'muted', 'text']) {
    const input = deck([pie], { background });
    await open(page, compileDeck(input).html);
    const web = await page.evaluate(() => {
      const canvas = document.createElement('canvas').getContext('2d');
      const frame = document.querySelector('.ak-frame');
      return [...document.querySelectorAll('svg.ak-plot--wide path.ak-chart-slice')].map(
        (slice) => {
          if (canvas === null || frame === null) return [];
          // Translucent colours are read over the slide they sit on.
          canvas.fillStyle = getComputedStyle(frame).backgroundColor;
          canvas.fillRect(0, 0, 1, 1);
          canvas.fillStyle = getComputedStyle(slice).fill;
          canvas.fillRect(0, 0, 1, 1);
          return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        },
      );
    });
    const file = zipText(exportDeckPptx(input).bytes as Uint8Array);
    const slices = pptxSlices(file);
    expect(slices, background).toHaveLength(8);
    web.forEach((color, i) => {
      const off = color.map((v, c) => Math.abs(v - (slices[i]?.[c] ?? -9)));
      expect(Math.max(...off), `${background} series ${i + 1}`).toBeLessThanOrEqual(1);
    });
  }
});

test('a short legend name stays on one line and a long one is not cut', async ({ page }) => {
  const long = 'Doanh thu định kỳ từ khách hàng doanh nghiệp tại khu vực phía Bắc '
    .repeat(3)
    .trim();
  const series = [...Array.from({ length: 7 }, (_, i) => `Series ${i + 1}`), long];
  const object = {
    ...chart(
      'column',
      series.map((_, i) => [i + 1, i + 2]),
      ['a', 'b'],
    ),
    series: series.map((name, i) => ({ name, values: [i + 1, i + 2] })),
  };
  for (const theme of ['paper-ink', 'terminal-mono']) {
    await open(page, compileDeck({ ...deck([object]), theme: { preset: theme } }).html);
    const items = await page.locator('.ak-plot-legend li').evaluateAll((list) => {
      const box = list[0]?.closest('.ak-obj')?.getBoundingClientRect();
      return list.map((item) => {
        const range = document.createRange();
        range.selectNodeContents(item);
        const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
        const rect = item.getBoundingClientRect();
        const inside =
          box !== undefined && rect.right <= box.right + 1 && rect.bottom <= box.bottom + 1;
        return { lines, inside, cut: item.scrollWidth > item.clientWidth + 1 };
      });
    });
    expect(
      items.slice(0, 7).map((item) => item.lines),
      theme,
    ).toEqual(Array(7).fill(1));
    expect(
      items.filter((item) => item.cut || !item.inside),
      theme,
    ).toEqual([]);
  }
});

test('many long series names leave the chart title clear', async ({ page }) => {
  const object = {
    ...chart('column', [[1, 2]], ['a', 'b']),
    title: 'Doanh thu theo khu vực và nhóm khách hàng',
    series: Array.from({ length: 8 }, (_, i) => ({
      name: `Khách hàng doanh nghiệp miền Bắc ${i + 1}`,
      values: [i + 1, i + 2],
    })),
  };
  for (const size of [
    { width: 1280, height: 720 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await open(page, compileDeck(deck([object]), { allowOverflow: true }).html);
    const gaps = await page.evaluate(() => {
      const box = (selector: string) =>
        (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
      const title = box('.ak-plot-title');
      const legend = box('.ak-plot-legend');
      const plots = [...document.querySelectorAll('.ak-plot')]
        .map((plot) => plot.getBoundingClientRect())
        .filter((plot) => plot.height > 0);
      return [legend.top - title.bottom, (plots[0]?.top ?? 0) - legend.bottom];
    });
    for (const gap of gaps) expect(gap, `${size.width}`).toBeGreaterThanOrEqual(-1);
  }
});

const REGION = 'Doanh thu định kỳ từ khách hàng doanh nghiệp tại khu vực';
const PLACES = ['phía Bắc', 'phía Nam', 'miền Trung', 'Tây Nguyên', 'đồng bằng', 'ven biển'];

test('eight long series names leave room for the plot in a small frame', async ({ page }) => {
  const object = {
    ...chart('column', [[1, 2]], ['a', 'b']),
    title: 'Doanh thu',
    frame: { x: 80, y: 200, w: 544, h: 420 },
    series: [...PLACES, 'hải đảo', 'biên giới'].map((place, i) => ({
      name: `${REGION} ${place}`,
      values: [i + 1, i + 2],
    })),
  };
  await open(page, compileDeck(deck([object]), { allowOverflow: true }).html);
  const seen = await page.evaluate(() => {
    const box = (selector: string) =>
      (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
    const items = [...document.querySelectorAll('.ak-plot-legend li')] as HTMLElement[];
    return {
      plot: box('.ak-plot--wide').height / box('.ak-obj').height,
      past: box('.ak-plot--wide').bottom - box('.ak-obj').bottom,
      cut: items.filter((li) => li.scrollWidth > li.clientWidth + 1).length,
      names: new Set(items.map((li) => li.innerText.replace(/\s+/g, ' '))).size,
    };
  });
  expect(seen.plot).toBeGreaterThanOrEqual(0.4);
  expect(seen.past).toBeLessThanOrEqual(1);
  expect(seen.cut).toBe(0);
  expect(seen.names).toBe(8);
});

test('shortened pie legend names still read differently', async ({ page }) => {
  const object = {
    ...chart(
      'pie',
      [[6, 5, 4, 3, 2, 1]],
      PLACES.map((place) => `${REGION} ${place}`),
    ),
    frame: { x: 80, y: 200, w: 640, h: 360 },
  };
  await open(page, compileDeck(deck([object]), { allowOverflow: true }).html);
  const names = await page
    .locator('.ak-plot--wide .ak-chart-key')
    .evaluateAll((list) => list.map((text) => text.textContent ?? ''));
  expect(names).toHaveLength(6);
  expect(new Set(names).size).toBe(6);
  for (const [i, place] of PLACES.entries()) expect(names[i]).toContain(place);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`a phone keeps the series colours of the slide (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const rows = Array.from({ length: 3 }, (_, i) => [i + 1, i + 3]);
    for (const kind of ['column', 'bar', 'line', 'area', 'pie', 'doughnut']) {
      const slices = kind === 'pie' || kind === 'doughnut';
      const object = chart(
        kind,
        slices ? [[3, 2, 1]] : rows,
        slices ? ['a', 'b', 'c'] : ['a', 'b'],
      );
      const { html } = compileDeck(deck([object]));
      const colours = async (width: number, variant: string) => {
        await page.setViewportSize({ width, height: 844 });
        await open(page, html);
        return page.evaluate((plot) => {
          const paint = (selector: string, of: (style: CSSStyleDeclaration) => string) => [
            ...new Set(
              [...document.querySelectorAll(selector)].map((mark) => of(getComputedStyle(mark))),
            ),
          ];
          const marks = `${plot} :is(.ak-chart-bar, .ak-chart-line, .ak-chart-slice)`;
          return {
            series: paint(marks, (style) => style.getPropertyValue('--s')),
            lines: paint(`${plot} .ak-chart-line`, (style) => style.stroke),
            slices: paint(`${plot} .ak-chart-slice`, (style) => style.fill),
            legend: [...document.querySelectorAll('.ak-plot-legend li')].map(
              (item) => getComputedStyle(item, '::before').backgroundColor,
            ),
            swatches: paint(`${plot} .ak-chart-swatch`, (style) => style.fill),
          };
        }, variant);
      };
      const wide = await colours(1280, '.ak-plot--wide');
      const phone = await colours(390, '.ak-plot--compact');
      expect(phone.series, kind).toHaveLength(3);
      expect(phone, kind).toEqual(wide);
      expect([...phone.series, ...phone.legend].join(), kind).not.toMatch(/rgba\(0, 0, 0, 0\)/);
    }
  });
}
