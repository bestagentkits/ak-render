import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * How an annotated front page reads: labels stay under the headlines, evidence
 * lines up with its story, stories are parted from each other, no column is
 * left mostly empty, and what a chart picks out is told by more than colour.
 */

const fixtures = fileURLToPath(new URL('../../fixtures/', import.meta.url));
const workspace = browserWorkspace('editorial-design');
const PAGES = {
  digest: 'compose/news-digest-annotated.spec.yaml',
  annotated: 'pages/news-annotated.yaml',
  exhibits: 'pages/news-exhibits.yaml',
  rail: 'pages/news-front-rail.yaml',
  findings: 'pages/findings-annotated.yaml',
  report: 'pages/report-exhibits.yaml',
  summary: 'pages/report-summary.yaml',
} as const;

async function open(
  page: Page,
  name: keyof typeof PAGES,
  width: number,
  preset?: string,
): Promise<void> {
  const spec = parse(readFileSync(`${fixtures}${PAGES[name]}`, 'utf8'));
  if (preset !== undefined) spec.theme = { ...spec.theme, preset };
  const target = workspace.write(`${name}-${preset ?? 'own'}`, compile(spec).html);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
}

const sizes = (page: Page, selector: string) =>
  page.$$eval(selector, (found) =>
    found.map((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
  );

for (const preset of ['newspaper', 'editorial', 'executive-report']) {
  for (const width of [1440, 375]) {
    test(`story labels stay under the headline (${preset}, ${width}px)`, async ({ page }) => {
      await open(page, 'digest', width, preset);
      const [kicker = 0] = await sizes(page, '.ak-story-kicker');
      for (const selector of [
        '.ak-status > span',
        '.ak-annot-label',
        '.ak-kind',
        '.ak-signal-source',
      ]) {
        const found = await sizes(page, selector);
        expect(found.length, selector).toBeGreaterThan(0);
        for (const size of found) {
          expect(size, selector).toBeLessThanOrEqual(12);
          expect(Math.abs(size - kicker), selector).toBeLessThanOrEqual(1);
        }
      }
      // A signal's figure leads its source, not the other way round.
      const [source = 0] = await sizes(page, '.ak-signal-source');
      const [figure = 0] = await sizes(page, '.ak-signals strong');
      expect(figure).toBeGreaterThanOrEqual(source * 1.2);
    });
  }
}

for (const width of [1440, 768]) {
  test(`a bar chart in a story starts on its title's edge at ${width}px`, async ({ page }) => {
    for (const name of ['exhibits', 'report', 'digest'] as const) {
      await open(page, name, width);
      const charts = await page.$$eval(
        '.ak-story-exhibits .ak-chart:is([data-ak-kind="bar"], [data-ak-kind="stacked-bar"])',
        (found) =>
          found.map((chart) => {
            const svg = [...chart.querySelectorAll('.ak-chart-canvas > svg')].find(
              (drawing) => getComputedStyle(drawing).display !== 'none',
            ) as Element;
            const range = document.createRange();
            range.selectNodeContents(chart.querySelector('figcaption') as Element);
            const canvas = chart.querySelector('.ak-chart-canvas') as Element;
            return {
              shift: svg.getBoundingClientRect().left - range.getBoundingClientRect().left,
              share: svg.getBoundingClientRect().width / canvas.getBoundingClientRect().width,
            };
          }),
      );
      expect(charts.length, name).toBeGreaterThan(0);
      for (const chart of charts) {
        expect(Math.abs(chart.shift), name).toBeLessThanOrEqual(2);
        expect(chart.share, name).toBeGreaterThanOrEqual(0.85);
      }
    }
  });
}

for (const name of ['exhibits', 'rail', 'digest'] as const) {
  test(`no column of the ${name} front page ends mostly empty`, async ({ page }) => {
    await open(page, name, 1440);
    const columns = await page.$$eval('.ak-broadsheet > *', (found) =>
      found.map((column) => {
        const layout = (column.parentElement as Element).getBoundingClientRect();
        const bottom = Math.max(
          ...[...column.children].map((child) => child.getBoundingClientRect().bottom),
        );
        return {
          region: column.className,
          sticky: getComputedStyle(column).position === 'sticky',
          tail: (layout.bottom - bottom) / layout.height,
        };
      }),
    );
    for (const column of columns.filter((one) => !one.sticky)) {
      expect(column.tail, column.region).toBeLessThanOrEqual(0.3);
    }
    if (!columns.some((column) => column.sticky)) return;
    // A short rail rides down the page beside the columns it summarises.
    const top = await page.evaluate(() => {
      const layout = document.querySelector('.ak-broadsheet') as Element;
      window.scrollTo(0, layout.getBoundingClientRect().bottom + window.scrollY - innerHeight);
      return (document.querySelector('.ak-bs-rail') as Element).getBoundingClientRect().top;
    });
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top).toBeLessThanOrEqual(100);
  });
}

test('a story spaces its flags, evidence and notes apart', async ({ page }) => {
  await open(page, 'digest', 1440);
  const measured = await page.evaluate(() => {
    const rect = (element: Element) => element.getBoundingClientRect();
    const leading = (selector: string) => {
      const style = getComputedStyle(document.querySelector(selector) as Element);
      return Number.parseFloat(style.lineHeight) / Number.parseFloat(style.fontSize);
    };
    return {
      flags: [...document.querySelectorAll('.ak-story > .ak-status')].map(
        (flags) => rect(flags).top - rect(flags.previousElementSibling as Element).bottom,
      ),
      exhibits: [...document.querySelectorAll('.ak-story > .ak-story-exhibits')].flatMap(
        (exhibits) => [
          rect(exhibits).top - rect(exhibits.previousElementSibling as Element).bottom,
          ...(exhibits.nextElementSibling === null
            ? []
            : [rect(exhibits.nextElementSibling).top - rect(exhibits).bottom]),
        ],
      ),
      labels: [...document.querySelectorAll('.ak-annot-label')].map((label) => {
        const range = document.createRange();
        range.setStartAfter(label);
        range.setEndAfter((label.parentElement as Element).lastChild as Node);
        return (range.getClientRects()[0] as DOMRect).top - rect(label).bottom;
      }),
      notes: leading('.ak-why'),
      summary: leading('.ak-story-summary'),
    };
  });
  for (const gap of measured.flags) expect(gap).toBeGreaterThanOrEqual(12);
  for (const gap of measured.exhibits) expect(gap).toBeGreaterThanOrEqual(16);
  expect(measured.labels.length).toBeGreaterThan(0);
  for (const gap of measured.labels) {
    expect(gap).toBeGreaterThanOrEqual(3);
    expect(gap).toBeLessThanOrEqual(6);
  }
  expect(Math.abs(measured.notes - measured.summary)).toBeLessThanOrEqual(0.05);
});

for (const width of [1440, 375]) {
  test(`a story with notes or evidence is parted from the next at ${width}px`, async ({ page }) => {
    for (const name of ['annotated', 'digest'] as const) {
      await open(page, name, width);
      const joins = await page.$$eval('.ak-story + .ak-story', (found) =>
        found
          .filter((story) =>
            story.previousElementSibling?.querySelector('.ak-story-exhibits, .ak-annot'),
          )
          .map((story) => {
            const last = [...(story.previousElementSibling as Element).children]
              .filter((child) => child.getBoundingClientRect().height > 0)
              .at(-1) as Element;
            return {
              gap:
                (story.firstElementChild as Element).getBoundingClientRect().top -
                last.getBoundingClientRect().bottom,
              rule: Number.parseFloat(getComputedStyle(story).borderTopWidth),
            };
          }),
      );
      expect(joins.length, name).toBeGreaterThan(0);
      for (const join of joins) {
        // Twice the space between two exhibits of one story, and more.
        expect(join.gap, name).toBeGreaterThanOrEqual(32);
        expect(join.gap >= 40 || join.rule > 0, name).toBe(true);
      }
    }
  });
}

test('the inverse note casts no shadow on the columns below', async ({ page }) => {
  for (const name of ['rail', 'digest'] as const) {
    await open(page, name, 1440);
    await expect(page.locator('[data-surface="inverse"]')).toHaveCSS('box-shadow', 'none');
  }
});

for (const width of [1440, 375]) {
  test(`every source of a row reads as one kind of chip at ${width}px`, async ({ page }) => {
    await open(page, 'findings', width);
    const chips = await page.$$eval('.ak-story-cites .ak-srcchip', (found) =>
      found.map((chip) => {
        const box = chip.getBoundingClientRect();
        const style = getComputedStyle(chip);
        const reach = getComputedStyle(chip, '::after');
        const beyond =
          reach.content === 'none'
            ? 0
            : -Number.parseFloat(reach.top) - Number.parseFloat(style.borderTopWidth);
        return {
          shape: `${style.borderRadius} ${style.borderColor} ${style.backgroundColor}`,
          height: box.height,
          left: box.left,
          top: box.top - beyond,
          bottom: box.bottom + beyond,
        };
      }),
    );
    expect(chips).toHaveLength(3);
    expect(new Set(chips.map((chip) => chip.shape)).size).toBe(1);
    expect(new Set(chips.map((chip) => Math.round(chip.height))).size).toBe(1);
    if (width > 768) return;
    expect(new Set(chips.map((chip) => Math.round(chip.left))).size).toBe(1);
    for (const [index, chip] of chips.entries()) {
      // A slim chip to look at, a full target to touch, and no two targets meet.
      expect(chip.height).toBeLessThanOrEqual(32);
      expect(chip.bottom - chip.top).toBeGreaterThanOrEqual(44);
      expect(chip.top).toBeGreaterThanOrEqual((chips[index - 1]?.bottom ?? 0) - 0.5);
    }
  });
}

test('no section of a showcase page leaves half its width blank for long', async ({ page }) => {
  for (const name of ['annotated', 'report'] as const) {
    await open(page, name, 1440);
    const runs = await page.$$eval('.ak-section', (found) =>
      found.map((section) => {
        const box = section.getBoundingClientRect();
        const leaves = [...section.querySelectorAll('p,h2,h3,h4,li,svg,table,figure,dl,blockquote')]
          .map((leaf) => leaf.getBoundingClientRect())
          .filter((leaf) => leaf.width > 0 && leaf.height > 0);
        let run = 0;
        let worst = 0;
        for (let y = box.top; y < box.bottom; y += 10) {
          const level = leaves.filter((leaf) => leaf.top <= y + 40 && leaf.bottom >= y - 40);
          const covered =
            level.length === 0
              ? 0
              : Math.max(...level.map((leaf) => leaf.right)) -
                Math.min(...level.map((leaf) => leaf.left));
          run = covered < box.width * 0.6 ? run + 10 : 0;
          worst = Math.max(worst, run);
        }
        return worst;
      }),
    );
    expect(Math.max(...runs), name).toBeLessThanOrEqual(600);
  }
});

test('a highlighted row is told by weight and outline, not colour alone', async ({ page }) => {
  for (const name of ['exhibits', 'report'] as const) {
    await open(page, name, 1440);
    const charts = await page.$$eval(
      '.ak-story-exhibits .ak-chart:is([data-ak-kind="bar"], [data-ak-kind="stacked-bar"])',
      (found) =>
        found.map((chart) => {
          const svg = [...chart.querySelectorAll('.ak-chart-canvas > svg')].find(
            (drawing) => getComputedStyle(drawing).display !== 'none',
          ) as Element;
          const weights = (named: boolean) =>
            [...svg.querySelectorAll('text.ak-chart-label')]
              .filter((text) => text.classList.contains('ak-chart-hi') === named)
              .map((text) => Number(getComputedStyle(text).fontWeight));
          return {
            kind: chart.getAttribute('data-ak-kind'),
            group: chart.getAttribute('data-ak-highlight'),
            named: weights(true),
            others: weights(false),
            frames: svg.querySelectorAll('.ak-chart-frame').length,
            outlines: [...svg.querySelectorAll('.ak-chart-bar.ak-chart-hi')].map(
              (bar) => getComputedStyle(bar).stroke,
            ),
          };
        }),
    );
    expect(charts.length, name).toBeGreaterThan(0);
    for (const chart of charts) {
      expect(chart.named.length, name).toBeGreaterThan(0);
      for (const weight of chart.named) expect(weight).toBeGreaterThanOrEqual(700);
      for (const weight of chart.others) expect(weight).toBeLessThan(700);
      if (chart.kind === 'stacked-bar') {
        expect(chart.frames).toBe(1);
        expect(new Set(chart.outlines)).toEqual(new Set(['none']));
      } else {
        expect(chart.frames).toBe(0);
        expect(chart.outlines.every((stroke) => stroke !== 'none')).toBe(true);
      }
    }
  }
});

/** The lowest inked row of a clipped screenshot, as a page coordinate. */
async function inkBottom(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
): Promise<number> {
  const shot = await page.screenshot({ clip });
  const rows = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let last = -1;
    for (let at = 0; at < pixels.length; at += 4) {
      const ink = [0, 1, 2].reduce(
        (sum, channel) =>
          sum + Math.abs((pixels[at + channel] as number) - (pixels[channel] as number)),
        0,
      );
      if (ink > 90) last = Math.floor(at / 4 / canvas.width);
    }
    return last + 1;
  }, shot.toString('base64'));
  return clip.y + rows;
}

for (const preset of ['newspaper', 'executive-report']) {
  for (const width of [1440, 375]) {
    test(`a rank number sits on its title's baseline (${preset}, ${width}px)`, async ({ page }) => {
      await open(page, 'rail', width, preset);
      const items = page.locator('.ak-digest-item[data-ak-rank]');
      const count = await items.count();
      expect(count).toBeGreaterThan(0);
      for (let index = 0; index < count; index += 1) {
        const item = items.nth(index);
        await item.scrollIntoViewIfNeeded();
        const at = await item.evaluate((element) => {
          const probe = document.createElement('span');
          probe.style.cssText = 'display:inline-block;width:0;height:0';
          element.querySelector('.ak-digest-title-line')?.prepend(probe);
          const baseline = probe.getBoundingClientRect().bottom;
          probe.remove();
          return { baseline, left: element.getBoundingClientRect().left };
        });
        const bottom = await inkBottom(page, {
          x: at.left,
          y: at.baseline - 24,
          width: 18,
          height: 34,
        });
        expect(Math.abs(bottom - at.baseline)).toBeLessThanOrEqual(1.5);
      }
    });
  }
}

for (const width of [1440, 375]) {
  test(`tape on a story's metric cards clears its summary at ${width}px`, async ({ page }) => {
    await open(page, 'report', width);
    const gaps = await page.$$eval('.ak-story-exhibits .ak-kpi-card', (cards) =>
      cards.map((card) => {
        const summary = card.closest('.ak-story')?.querySelector('.ak-story-summary') as Element;
        const tape = Number.parseFloat(getComputedStyle(card, '::before').top);
        return card.getBoundingClientRect().top + tape - summary.getBoundingClientRect().bottom;
      }),
    );
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(6);
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`a faded slice still stands off its card in the ${scheme} scheme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, 'report', 1440);
    const ratios = await page.$$eval('.ak-chart-slice:not(.ak-chart-hi)', (slices) =>
      slices
        .filter((slice) => (slice.closest('svg') as Element).getBoundingClientRect().width > 0)
        .map((slice) => {
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d', {
            willReadFrequently: true,
          }) as CanvasRenderingContext2D;
          const paint = (color: string, alpha: number) => {
            context.globalAlpha = alpha;
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
          };
          const luminance = (color: number[]) =>
            color
              .map((channel) => channel / 255)
              .map((part) => (part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4))
              .reduce((sum, part, at) => sum + part * ([0.2126, 0.7152, 0.0722][at] ?? 0), 0);
          const layers: Element[] = [];
          for (let at = slice.closest('figure'); at !== null; at = at.parentElement) {
            layers.unshift(at);
          }
          let surface = paint('#fff', 1);
          for (const layer of layers) surface = paint(getComputedStyle(layer).backgroundColor, 1);
          const style = getComputedStyle(slice);
          const mark = paint(style.fill, Number(style.opacity));
          const [high = 0, low = 0] = [luminance(mark), luminance(surface)].sort((a, b) => b - a);
          return (high + 0.05) / (low + 0.05);
        }),
    );
    expect(ratios.length).toBeGreaterThan(0);
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(3);
  });
}

test('the digest rail stays in sight all the way down a laptop window', async ({ page }) => {
  await open(page, 'digest', 1440);
  await page.setViewportSize({ width: 1440, height: 780 });
  const seen = await page.evaluate(() => {
    const layout = (document.querySelector('.ak-broadsheet') as Element).getBoundingClientRect();
    const rail = document.querySelector('.ak-bs-rail') as Element;
    const from = layout.top + window.scrollY;
    const to = layout.bottom + window.scrollY - innerHeight;
    const steps: { at: number; top: number; bottom: number }[] = [];
    for (let at = from; at < to + 100; at += 100) {
      window.scrollTo(0, Math.min(at, to));
      const box = rail.getBoundingClientRect();
      steps.push({ at: window.scrollY, top: box.top, bottom: box.bottom - innerHeight });
    }
    return { travel: to - from, height: rail.getBoundingClientRect().height, steps };
  });
  // The layout is long enough that a rail left in place would scroll away.
  expect(seen.travel).toBeGreaterThan(seen.height);
  for (const step of seen.steps) {
    expect(step.top, `rail top at ${step.at}`).toBeGreaterThanOrEqual(-0.5);
    expect(step.bottom, `rail bottom at ${step.at}`).toBeLessThanOrEqual(0.5);
  }
});

test('the boxes of an aside share one width', async ({ page }) => {
  await open(page, 'exhibits', 1440);
  const widths = await page.$$eval('.ak-bs-aside > *', (boxes) =>
    boxes.map((box) => box.getBoundingClientRect().width),
  );
  expect(widths.length).toBeGreaterThan(1);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
});

/** Each story that follows another: the space between their words, and its rule. */
const storyJoins = (page: Page, column: string) =>
  page.$$eval(`${column} > .ak-story + .ak-story`, (found) =>
    found.map((story) => {
      const last = [...(story.previousElementSibling as Element).children]
        .filter((child) => child.getBoundingClientRect().height > 0)
        .at(-1) as Element;
      return {
        title: story.querySelector('.ak-story-title')?.textContent,
        gap:
          (story.firstElementChild as Element).getBoundingClientRect().top -
          last.getBoundingClientRect().bottom,
        rule: Number.parseFloat(getComputedStyle(story).borderTopWidth),
      };
    }),
  );

for (const width of [1440, 375]) {
  test(`every story of a secondary column is parted from the one before at ${width}px`, async ({
    page,
  }) => {
    await open(page, 'exhibits', width);
    const joins = await storyJoins(page, '.ak-bs-secondary');
    expect(joins.length).toBeGreaterThan(1);
    for (const join of joins) {
      expect(join.gap >= 40 || join.rule > 0, `before ${join.title}`).toBe(true);
    }
  });

  test(`a story closed by its named sources is parted from the next at ${width}px`, async ({
    page,
  }) => {
    const spec = {
      version: 1,
      meta: { title: 'Sources close a story' },
      blocks: [
        {
          type: 'editorial-layout',
          lead: [{ type: 'story', title: 'The lead', summary: 'One.' }],
          secondary: [
            { type: 'story', title: 'A sourced story', summary: 'Two.', cites: ['notes'] },
            { type: 'story', title: 'The next story', summary: 'Three.' },
          ],
        },
        {
          type: 'references',
          items: [{ id: 'notes', title: 'Release notes', kind: 'official' }],
        },
      ],
    };
    const target = workspace.write('sourced-join', compile(spec as never).html);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`file://${target}`, { waitUntil: 'load' });
    const joins = await storyJoins(page, '.ak-bs-secondary');
    expect(joins).toHaveLength(1);
    expect(joins[0]?.rule).toBeGreaterThan(0);
  });
}

/** Each row of sources: where its label ends, and where each chip starts. */
const sourceRows = (page: Page) =>
  page.$$eval('.ak-story-cites', (rows) =>
    rows.map((row) => {
      const label = (row.querySelector('.ak-story-cites-label') as Element).getBoundingClientRect();
      return {
        label: { left: label.left, bottom: label.bottom, middle: label.top + label.height / 2 },
        chips: [...row.querySelectorAll('.ak-srcchip')].map((chip) => {
          const box = chip.getBoundingClientRect();
          return { left: box.left, top: box.top, middle: box.top + box.height / 2 };
        }),
      };
    }),
  );

for (const name of ['findings', 'annotated'] as const) {
  test(`wrapped sources of ${name} start under the first source, not the label`, async ({
    page,
  }) => {
    await open(page, name, 1440);
    const rows = await sourceRows(page);
    let wrapped = 0;
    for (const { label, chips } of rows) {
      const [first] = chips;
      // The label reads on the first line, not between the lines.
      expect(Math.abs(label.middle - (first?.middle ?? 0))).toBeLessThanOrEqual(3);
      const lines = new Map<number, number>();
      for (const chip of chips) {
        const line = Math.round(chip.top);
        lines.set(line, Math.min(chip.left, lines.get(line) ?? chip.left));
      }
      if (lines.size > 1) wrapped += 1;
      for (const left of lines.values()) {
        expect(Math.abs(left - (first?.left ?? 0))).toBeLessThanOrEqual(2);
      }
    }
    expect(wrapped, 'a row that wraps').toBeGreaterThan(0);
  });

  test(`sources of ${name} stand one to a line under their label on a phone`, async ({ page }) => {
    await open(page, name, 375);
    for (const { label, chips } of await sourceRows(page)) {
      expect(chips.length).toBeGreaterThan(0);
      for (const [index, chip] of chips.entries()) {
        expect(Math.abs(chip.left - label.left)).toBeLessThanOrEqual(2);
        expect(chip.top).toBeGreaterThanOrEqual(
          index === 0 ? label.bottom : (chips[index - 1]?.top ?? 0) + 28,
        );
      }
    }
  });
}
