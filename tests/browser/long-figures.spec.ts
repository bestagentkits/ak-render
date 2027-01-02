import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { themePresetNames } from '../../src/theme/load-theme.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * Figures, labels and attributions longer than their room: a number stays on
 * one line and shrinks to its cell, a phrase breaks only between words, and no
 * page scrolls sideways.
 */

const workspace = browserWorkspace('long-figures');
const WIDTHS = [320, 390, 481, 768, 1024, 1440] as const;
const WORD = 'Abcdefghij'.repeat(6);

const doc = (blocks: unknown[], preset?: string) => ({
  version: 1,
  meta: { title: 'Long figures' },
  ...(preset === undefined ? {} : { theme: { preset } }),
  blocks,
});

const FIGURES = {
  type: 'stats',
  items: [
    { label: 'Downloads', value: '$1,250,000' },
    { label: 'Requests', value: '42,000,000,000' },
    { label: 'Linked', value: '€3,400,000', href: 'https://example.com/figures' },
    { label: 'Score', value: '60' },
    { label: 'Checks', value: '12 of 14' },
  ],
};

async function open(page: Page, name: string, spec: unknown, width: number): Promise<void> {
  const target = workspace.write(name, compile(spec as never).html);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/**
 * Every run of every figure that a line cannot break: how many lines it takes
 * and whether it stays in its cell.
 */
const words = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.ak-stat dd')].flatMap((value) => {
      const cell = value.closest('.ak-stat')?.getBoundingClientRect();
      const walker = document.createTreeWalker(value, NodeFilter.SHOW_TEXT);
      const found: { word: string; lines: number; inside: boolean }[] = [];
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        for (const match of (node.textContent ?? '').matchAll(/[^\t\n\f\r ]+/gu)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const rects = [...range.getClientRects()];
          found.push({
            word: match[0],
            lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
            inside: rects.every(
              (rect) =>
                rect.left >= (cell?.left ?? 0) - 0.5 && rect.right <= (cell?.right ?? 0) + 0.5,
            ),
          });
        }
      }
      return found;
    }),
  );

/** The widest amount by which any stats grid hides content of its own. */
const clipped = (page: Page) =>
  page.$$eval('.ak-stats', (grids) =>
    Math.max(...grids.map((grid) => grid.scrollWidth - grid.clientWidth)),
  );

for (const preset of [undefined, 'crimson-press', 'terminal-mono', 'data-console']) {
  test(`a long figure stays on one line in its cell (${preset ?? 'default'})`, async ({ page }) => {
    await open(page, `figures-${preset ?? 'default'}`, doc([FIGURES], preset), 320);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      const found = await words(page);
      expect(found.map((entry) => entry.word)).toContain('42,000,000,000');
      for (const entry of found) {
        expect(entry.lines, `${entry.word} at ${width}px`).toBe(1);
        expect(entry.inside, `${entry.word} stays in its cell at ${width}px`).toBe(true);
      }
      expect(await clipped(page), `clipped at ${width}px`).toBeLessThanOrEqual(0);
      expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

/**
 * The figures' sizes as fitted and with the fit taken off the same list, and
 * whether each would stay on one line in its cell at the theme's own size.
 */
const sizes = (page: Page) =>
  page.$eval('.ak-stats', async (list) => {
    await document.fonts.ready;
    const values = [...list.querySelectorAll('dd')];
    const read = () => values.map((value) => getComputedStyle(value).fontSize);
    const fitted = read();
    const held = ['data-ak-fit', 'data-ak-wide', 'data-ak-room'].flatMap((name) => {
      const value = list.getAttribute(name);
      return value === null ? [] : [[name, value] as const];
    });
    for (const [name] of held) list.removeAttribute(name);
    const theme = read();
    const rooms = values.map((value) => {
      const cell = value.closest('.ak-stat') as Element;
      const style = getComputedStyle(cell);
      return cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    });
    const fits = values.every((value, index) => {
      value.style.whiteSpace = 'nowrap';
      const range = document.createRange();
      range.selectNodeContents(value);
      const { width } = range.getBoundingClientRect();
      value.style.whiteSpace = '';
      return width <= (rooms[index] as number);
    });
    for (const [name, value] of held) list.setAttribute(name, value);
    return { fitted, theme, fits };
  });

const row = (values: string[], preset?: string) =>
  doc(
    [{ type: 'stats', items: values.map((value, index) => ({ label: `L${index}`, value })) }],
    preset,
  );

// A fitted figure with room to spare is capped at exactly the theme's own size.
for (const preset of [undefined, 'crimson-press']) {
  test(`a figure with room to spare keeps the theme size (${preset ?? 'default'})`, async ({
    page,
  }) => {
    await open(page, `roomy-${preset ?? 'default'}`, row(['60', '99.9%'], preset), 390);
    for (const width of [390, 600, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const found = await sizes(page);
      expect(found.fitted, `at ${width}px`).toEqual(found.theme);
    }
  });
}

for (const preset of themePresetNames()) {
  test(`an ordinary row of figures shrinks only where it would not fit (${preset})`, async ({
    page,
  }) => {
    await open(page, `row-${preset}`, row(['60', '99.9%', '38 ms', '7'], preset), 600);
    let compared = 0;
    for (const width of [600, 768, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      const found = await sizes(page);
      if (!found.fits) continue;
      compared += 1;
      expect(found.fitted, `at ${width}px`).toEqual(found.theme);
    }
    expect(compared).toBeGreaterThan(0);
  });

  // The size a figure is set at rests on the estimate never being short.
  test(`no figure is wider than its estimate (${preset})`, async ({ page }) => {
    const values = [
      '$1,250,000',
      '42,000,000,000',
      '€3,400,000',
      '¥8,888,888',
      '−12,450,000',
      '99,999,999%',
      '12\u202f500\u202f000,00\u00a0€',
      'Internationalisation',
    ];
    await open(page, `estimate-${preset}`, row(values, preset), 390);
    const found = await page.$$eval('.ak-stat dd', async (figures) => {
      await document.fonts.ready;
      return figures.map((figure) => {
        const range = document.createRange();
        range.selectNodeContents(figure);
        figure.style.whiteSpace = 'nowrap';
        const width = range.getBoundingClientRect().width;
        figure.style.whiteSpace = '';
        return {
          text: figure.textContent,
          real: width / parseFloat(getComputedStyle(figure).fontSize),
          estimate: Number(figure.getAttribute('data-ak-em')) / 4,
        };
      });
    });
    expect(found).toHaveLength(values.length);
    for (const figure of found) {
      expect(figure.real, figure.text ?? '').toBeLessThanOrEqual(figure.estimate);
    }
  });
}

// A worded value that stayed at the theme's size would stand over the figures.
for (const preset of [undefined, 'newspaper']) {
  test(`the figures and the worded values of a list share a size (${preset ?? 'default'})`, async ({
    page,
  }) => {
    const values = ['$1,250,000,000', '12 500 000,00 €', '47 min', 'light + dark'];
    await open(page, `mixed-${preset ?? 'default'}`, row(values, preset), 1440);
    for (const [media, width] of [
      ['screen', 1440],
      ['print', 680],
    ] as const) {
      await page.emulateMedia({ media });
      await page.setViewportSize({ width, height: 900 });
      const found = await page.$$eval('.ak-stat dd', (figures) =>
        figures.map((figure) => getComputedStyle(figure).fontSize),
      );
      expect(found, `on ${media} at ${width}px`).toEqual(found.map(() => found[0]));
    }
  });
}

// Each of these places the list at the width of its content, where a fitted
// cell has no width unless it names one.
const FITTED = {
  type: 'stats',
  items: [
    { label: 'Downloads', value: '$1,250,000' },
    { label: 'Score', value: '60' },
  ],
};
const HOSTS = {
  'rail-layout': {
    type: 'rail-layout',
    rail: [FITTED],
    blocks: [{ type: 'text', text: 'Body.' }],
  },
  'start stack': { type: 'stack', align: 'start', blocks: [FITTED] },
  'center stack': { type: 'stack', align: 'center', blocks: [FITTED] },
  'end stack': { type: 'stack', align: 'end', blocks: [FITTED] },
};

for (const [name, host] of Object.entries(HOSTS)) {
  test(`fitted figures keep their size in a ${name}`, async ({ page }) => {
    await open(page, `host-${name.replace(' ', '-')}`, doc([host]), 320);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      for (const entry of await words(page)) {
        expect(entry.lines, `${entry.word} at ${width}px`).toBe(1);
        expect(entry.inside, `${entry.word} stays in its cell at ${width}px`).toBe(true);
      }
      const shown = await page.$$eval('.ak-stat dd', (figures) =>
        figures.map((figure) => parseFloat(getComputedStyle(figure).fontSize)),
      );
      expect(Math.min(...shown), `size at ${width}px`).toBeGreaterThanOrEqual(16);
      expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

// A rail is a summary column: its figures stop at the size of a figure in a
// story, and a fitted one is no exception.
for (const preset of [undefined, 'crimson-press', 'newspaper', 'terminal-mono']) {
  test(`a long figure in a rail keeps to the rail's size (${preset ?? 'default'})`, async ({
    page,
  }) => {
    const spec = doc(
      [
        {
          type: 'editorial-layout',
          rail: [FIGURES],
          lead: [{ type: 'story', title: 'Lead', summary: 'Body of the lead story.' }],
          secondary: [{ type: 'story', title: 'Second', summary: 'Body of the second story.' }],
          aside: [{ type: 'text', text: 'Aside.' }],
        },
      ],
      preset,
    );
    await open(page, `rail-figures-${preset ?? 'default'}`, spec, 320);
    for (const width of [320, 390, 768, 1100, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const entry of await words(page)) {
        expect(entry.lines, `${entry.word} at ${width}px`).toBe(1);
        expect(entry.inside, `${entry.word} stays in its cell at ${width}px`).toBe(true);
      }
      const over = await page.$$eval('.ak-bs-rail .ak-stat dd', (figures) => {
        const cap = 1.75 * parseFloat(getComputedStyle(document.body).fontSize);
        return figures.map((figure) => parseFloat(getComputedStyle(figure).fontSize) - cap);
      });
      expect(over).toHaveLength(FIGURES.items.length);
      expect(Math.max(...over), `past the rail's figure size at ${width}px`).toBeLessThanOrEqual(
        0.5,
      );
      expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

// Number formatters group digits with spaces a line cannot break at.
for (const preset of [undefined, 'crimson-press']) {
  test(`figures grouped with spaces stay in their cells (${preset ?? 'default'})`, async ({
    page,
  }) => {
    const grouped = row(
      ['12\u202f500\u202f000,00\u00a0€', '42\u00a0000\u00a0000 km', '1 250 000 000', '60'],
      preset,
    );
    await open(page, `grouped-${preset ?? 'default'}`, grouped, 320);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      const found = await words(page);
      expect(found.map((entry) => entry.word)).toContain('1\u00a0250\u00a0000\u00a0000');
      for (const entry of found) {
        expect(entry.lines, `${entry.word} at ${width}px`).toBe(1);
        expect(entry.inside, `${entry.word} stays in its cell at ${width}px`).toBe(true);
      }
      expect(await clipped(page), `clipped at ${width}px`).toBeLessThanOrEqual(0);
      expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

test('a phrase with spaced numbers breaks between words and inside none', async ({ page }) => {
  await open(page, 'phrase', row(['1 200 of 1 500 checks passed', '60']), 320);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const found = await words(page);
    expect(found.map((entry) => entry.word)).toContain('1\u00a0500');
    for (const entry of found) {
      expect(entry.lines, `${entry.word} at ${width}px`).toBe(1);
      expect(entry.inside, `${entry.word} stays in its cell at ${width}px`).toBe(true);
    }
    expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
  }
});

// A newspaper callout centers its lines, each as wide as its own content.
for (const type of ['callout', 'alert']) {
  test(`a long unbroken word stays inside a newspaper ${type}`, async ({ page }) => {
    const spec = doc([{ type, title: WORD, text: `See ${WORD} now.` }], 'newspaper');
    await open(page, `newspaper-${type}`, spec, 320);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });
}

test('a long unbroken label and attribution stay inside the page', async ({ page }) => {
  const spec = doc([
    {
      type: 'stats',
      items: [
        { label: WORD, value: '12' },
        { label: 'Ok', value: '3' },
      ],
    },
    { type: 'quote', text: 'Short quote.', cite: WORD },
    { type: 'stats', items: [{ label: 'One word', value: WORD }] },
  ]);
  await open(page, 'words', spec, 320);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    expect(await clipped(page), `clipped at ${width}px`).toBeLessThanOrEqual(0);
    const spill = await page.$$eval('.ak-stat dt, .ak-stat dd, .ak-quote cite', (boxes) =>
      boxes.map((box) => box.scrollWidth - box.clientWidth),
    );
    expect(Math.max(...spill), `text outside its box at ${width}px`).toBeLessThanOrEqual(1);
  }
});

test('a fitted figure still counts up and settles on the authored value', async ({ page }) => {
  const spec = doc([{ type: 'stats', items: [{ label: 'Downloads', value: '1,250,000' }] }]);
  const target = workspace.write('count', compile(spec as never).html);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
  const value = page.locator('.ak-stat dd');
  await expect(value.locator('[aria-hidden="true"]')).toHaveCount(1);
  await expect(value.locator('[aria-hidden="true"]')).toHaveCount(0);
  await expect(value).toHaveText('1,250,000');
});

// A currency or percent sign belongs to its number: a line never parts them.
for (const preset of themePresetNames()) {
  test(`a sign stays on the line of its number (${preset})`, async ({ page }) => {
    const signed = ['12 500 000,00 €', '€ 1 250 000', '62 %', '$1,250,000,000'];
    await open(page, `signed-${preset}`, row(signed, preset), 320);
    for (const [media, widths] of [
      ['screen', [320, 390, 560, 700, 768, 1024, 1440]],
      // The width of an A4 sheet inside the exporter's margins.
      ['print', [673]],
    ] as const) {
      await page.emulateMedia({ media, reducedMotion: 'reduce' });
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        const found = await page.$$eval('.ak-stat dd', async (figures) => {
          await document.fonts.ready;
          return figures.map((figure) => {
            const range = document.createRange();
            range.selectNodeContents(figure);
            const cell = (figure.closest('.ak-stat') as Element).getBoundingClientRect();
            const rects = [...range.getClientRects()];
            return {
              text: figure.textContent,
              size: parseFloat(getComputedStyle(figure).fontSize),
              lines: new Set(rects.map((rect) => Math.round(rect.bottom))).size,
              inside: rects.every(
                (rect) => rect.left >= cell.left - 0.5 && rect.right <= cell.right + 0.5,
              ),
            };
          });
        });
        for (const figure of found) {
          const at = `${figure.text} on ${media} at ${width}px`;
          expect(figure.lines, at).toBe(1);
          expect(figure.inside, `${at} stays in its cell`).toBe(true);
        }
        // Fitted together, so no figure reads as ranked above another. Grid
        // tracks differ by a hundredth of a pixel, and the sizes with them.
        const sizes = found.map((figure) => figure.size);
        expect(Math.max(...sizes) - Math.min(...sizes), `${media} ${width}px`).toBeLessThan(0.1);
        expect(await clipped(page), `clipped at ${width}px`).toBeLessThanOrEqual(0);
        expect(await sideways(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
      }
    }
  });
}
