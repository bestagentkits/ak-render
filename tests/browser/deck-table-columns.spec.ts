/**
 * A column of figures is right aligned, so the column that starts after it
 * stands clear of it, and the rows are measured with the room that takes.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';

test.use({ viewport: { width: 1280, height: 720 } });

const columns = ['Tỷ lệ chuyển đổi', 'Tháng ghi nhận', 'Doanh thu', 'Ghi chú'];
const row = (note: string) => ['18%', 'Tháng 11/2026', '1.250', note];

async function open(page: Page, theme: string, rows: string[][][]): Promise<string[]> {
  const made = compileDeck(
    {
      kind: 'deck',
      version: 1,
      theme,
      meta: { title: 'Bảng', lang: 'vi' },
      slides: rows.map((body, i) => ({
        id: `t${i}`,
        layout: 'blank',
        objects: [
          {
            id: `o${i}`,
            type: 'table',
            frame: { x: 80, y: 80, w: 720, h: 420 },
            columns,
            rows: body,
          },
        ],
      })),
    },
    { allowOverflow: true },
  );
  const file = test.info().outputPath('table.html');
  writeFileSync(file, made.html);
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
  return made.diagnostics.flatMap((d) => (d.nodeId === undefined ? [] : [d.path]));
}

/** The least clear room between a figure and the words of the next column, in layout px. */
const clearRoom = (page: Page) =>
  page
    .locator('.ak-obj-table table')
    .first()
    .evaluate((table) => {
      const words = (cell: Element): DOMRect => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getBoundingClientRect();
      };
      const scale = table.getBoundingClientRect().width / (table as HTMLElement).offsetWidth;
      return Math.min(
        ...[...(table as HTMLTableElement).rows].map((line) => {
          const [figure, next] = [line.cells[0] as Element, line.cells[1] as Element];
          return (words(next).left - words(figure).right) / scale;
        }),
      );
    });

for (const theme of ['editorial', 'blueprint', 'terminal-mono']) {
  test(`words stand clear of the figures before them (${theme})`, async ({ page }) => {
    await open(page, theme, [[row('Ổn định'), row('Tăng')]]);
    expect(await clearRoom(page)).toBeGreaterThanOrEqual(28);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await clearRoom(page)).toBeGreaterThanOrEqual(16);
  });

  test(`a table said to fit stays inside its frame (${theme})`, async ({ page }) => {
    const note = 'Kết quả được ghi nhận sau đợt rà soát của nhóm phụ trách khu vực phía Bắc';
    const bodies = Array.from({ length: 24 }, (_, i) =>
      Array.from({ length: 3 + (i % 8) }, () => [
        '18%',
        note.slice(0, 20 + i * 2),
        '1.250',
        note.slice(0, 8 + i),
      ]),
    );
    const said = await open(page, theme, bodies);
    const outside = await page.locator('.ak-obj-table').evaluateAll((frames) =>
      frames.map((frame) => {
        const slide = frame.closest('.ak-slide') as HTMLElement;
        slide.classList.add('is-current');
        const table = frame.querySelector('table') as HTMLElement;
        return table.offsetHeight - (frame as HTMLElement).offsetHeight;
      }),
    );
    const silent = outside.filter((_, i) => !said.includes(`slides[${i}].objects[0]`));
    expect(silent.length).toBeGreaterThan(5);
    expect(silent.filter((over) => over > 1)).toEqual([]);
  });
}
