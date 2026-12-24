/** A pinned frame must be set in the same glyphs as the design's own SVG export. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type Locator, type Page } from '@playwright/test';
import { embedFrame } from '../../src/canvas/bridge/refresh.js';
import { prepareFrame } from '../../src/canvas/io/export-frame.js';
import { frameSvg } from '../../src/canvas/io/export-svg.js';
import { serializeDesign } from '../../src/design/index.js';
import { compile } from '../../src/index.js';
import { board, text } from '../unit/canvas-export-fixtures.js';
import { test } from './canvas-studio-support.js';

const SIZE = { width: 600, height: 200 };

const words = (first: string, second: string) =>
  board(
    [
      text('one', first, { x: 10, y: 10, width: 580, height: 90, textStyle: { fontSize: 26 } }),
      text('two', second, {
        x: 10,
        y: 110,
        width: 580,
        height: 80,
        textStyle: { fontSize: 22, fontWeight: 700 },
      }),
    ],
    {},
    SIZE,
  );

const DESIGNS = [
  words('Quy trình phát hành phần mềm được kiểm tra', 'Mỗi thay đổi đều được kiểm thử'),
  words('Đội ngũ đã đổi mới quy trình', 'Người dùng nhận bản sửa lỗi sớm hơn'),
];

/** The pixels of one SVG alone on a white page with the given font rules. */
const pixels = async (page: Page, folder: string, fonts: string, svg: string) => {
  const file = join(folder, 'alone.html');
  writeFileSync(
    file,
    `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#fff}svg{display:block}${fonts}</style><body><figure class="ak-canvas" style="margin:0">${svg}</figure>`,
  );
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(async () => {
    await Promise.all([...document.fonts].map((face) => face.load()));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  return page.screenshot({ clip: { x: 0, y: 0, ...SIZE } });
};

for (const count of [1, 2]) {
  test(`sets Vietnamese like the design's export with ${count} frame(s) on the page`, async ({
    page,
    studio,
  }) => {
    const host = join(studio.folder, 'page.yaml');
    writeFileSync(
      host,
      'version: 1\nmeta:\n  title: Host\nblocks:\n  - type: text\n    text: Before.\n',
    );
    const designs = DESIGNS.slice(0, count);
    designs.forEach((design, i) => {
      const file = join(studio.folder, `art-${i}.akdesign`);
      writeFileSync(file, serializeDesign(design));
      embedFrame(host, { design: file, frame: 'board', alt: `Drawing ${i}`, id: `art-${i}` });
    });
    await page.setViewportSize({ width: 900, height: 700 });

    const expected: Buffer[] = [];
    for (const design of designs) {
      const svg = frameSvg(prepareFrame(design, 'board', 'svg'));
      expected.push(await pixels(page, studio.folder, '', svg));
    }

    // The font rules of the built page, in its order, and each drawing as it ships.
    const file = join(studio.folder, 'page.html');
    writeFileSync(file, compile(readFileSync(host, 'utf8')).html);
    await page.goto(pathToFileURL(file).href);
    await expect(page.locator('.ak-canvas svg')).toHaveCount(count);
    const built = await page.evaluate(() => {
      const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]);
      // The drawings' font faces, and how the page says their text is to be set.
      const kept = rules.filter((rule) =>
        rule instanceof CSSFontFaceRule
          ? /font-family: "?(AK Geist|AKC )/.test(rule.cssText)
          : rule instanceof CSSStyleRule && rule.selectorText.includes('.ak-text'),
      );
      return {
        fonts: kept.map((rule) => rule.cssText).join(''),
        drawings: [...document.querySelectorAll('.ak-canvas svg')].map((svg) => svg.outerHTML),
      };
    });
    for (const [i, shot] of expected.entries()) {
      const got = await pixels(page, studio.folder, built.fonts, built.drawings[i] as string);
      expect(got.equals(shot), `drawing ${i}`).toBe(true);
    }
  });
}
