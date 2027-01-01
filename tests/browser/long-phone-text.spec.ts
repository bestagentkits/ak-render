import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { presetNames } from '../../src/theme/presets.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * Text longer than its room: a word with nowhere to break must not widen a
 * phone page or be cut off, and a short phrase in a figure's place breaks only
 * at its spaces.
 */

const workspace = browserWorkspace('long-phone-text');
const showcase = readFileSync(
  fileURLToPath(new URL('../../fixtures/pages/theme-showcase.yaml', import.meta.url)),
  'utf8',
);

const WORD = 'unbreakable-in-one-piece-'.replaceAll('-', 'x').repeat(3).slice(0, 60);

const PHRASES = [
  'light + dark',
  'all good',
  'daily',
  'read only',
  '47 min',
  '3.1 times',
  '2 hours',
  '$4 a month',
];

async function open(page: Page, name: string, html: string) {
  // Figures that count up show their final text at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`file://${workspace.write(name, html)}`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** How far the page scrolls sideways, and the hero text that shows outside it. */
const heroAtWidth = () => {
  const hero = document.querySelector('.ak-hero') as HTMLElement;
  const edge = hero.getBoundingClientRect();
  const outside: string[] = [];
  for (const text of hero.querySelectorAll('p')) {
    const range = document.createRange();
    range.selectNodeContents(text);
    for (const line of range.getClientRects()) {
      if (line.left < edge.left - 1 || line.right > edge.right + 1) {
        outside.push(`${text.className || 'description'}: ${Math.round(line.right - edge.right)}`);
        break;
      }
    }
  }
  return {
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    outside,
  };
};

/**
 * The words of stats values that break across lines or leave their own cell,
 * and how many values were read. A counting figure keeps the text it shows in a
 * span beside the one a screen reader reads.
 */
const brokenWords = () => {
  const broken: string[] = [];
  let read = 0;
  for (const value of document.querySelectorAll<HTMLElement>('.ak-stat dd')) {
    const shown = value.querySelector('[aria-hidden="true"]') ?? value;
    const text = [...shown.childNodes].find((node): node is Text => node instanceof Text);
    if (text === undefined) continue;
    read += 1;
    const edge = value.getBoundingClientRect().right;
    for (const word of text.data.matchAll(/[^\t\n ]+/g)) {
      const range = document.createRange();
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      const lines = [...range.getClientRects()];
      if (lines.length > 1) broken.push(`${text.data}: ${word[0]} is split`);
      else if (lines.some((line) => line.right > edge + 1)) {
        broken.push(`${text.data}: ${word[0]} leaves its cell`);
      }
    }
  }
  return { read, broken };
};

for (const preset of presetNames()) {
  test(`long hero words stay on a phone page (${preset})`, async ({ page }) => {
    const spec = {
      version: 1,
      meta: { title: 'Long words' },
      theme: { preset },
      blocks: [{ type: 'hero', eyebrow: WORD, title: 'Short', description: WORD }],
    };
    await open(page, `hero-${preset}`, compile(spec as never).html);
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(heroAtWidth), `at ${width}`).toEqual({ sideways: 0, outside: [] });
    }
  });

  test(`a short stats phrase wraps only at spaces (${preset})`, async ({ page }) => {
    const spec = {
      version: 1,
      meta: { title: 'Phrases' },
      theme: { preset },
      blocks: [{ type: 'stats', items: PHRASES.map((value) => ({ label: 'Figure', value })) }],
    };
    // The narrowest cell the list lays out, on a tablet and on a desktop, where
    // themes draw their figures at different sizes. The rule joins a sheet of the
    // page, which its content policy allows.
    const { html } = compile(spec as never);
    const end = html.lastIndexOf('</style>');
    const narrow = '.ak-main .ak-stats{grid-template-columns:180px 180px}';
    await open(page, `phrases-${preset}`, `${html.slice(0, end)}${narrow}${html.slice(end)}`);
    for (const width of [576, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const cell = await page.locator('.ak-stat').first().boundingBox();
      expect(cell?.width, `cell at ${width}`).toBeLessThanOrEqual(181);
      expect(await page.evaluate(brokenWords), `at ${width}`).toEqual({
        read: PHRASES.length,
        broken: [],
      });
    }
  });

  test(`the theme showcase keeps its stats words whole (${preset})`, async ({ page }) => {
    const source = showcase.replace('preset: editorial', `preset: ${preset}`);
    await open(page, `showcase-${preset}`, compile(source).html);
    for (const width of [320, 390, 576, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(brokenWords), `at ${width}`).toEqual({ read: 3, broken: [] });
    }
  });
}

// A rail sets no figure large enough to split a word, so a phrase list there
// looks as it would with nothing to fit.
test('a rail figure keeps its size beside a phrase', async ({ page }) => {
  const rail = (value: string) => ({
    version: 1,
    meta: { title: 'Rail' },
    blocks: [
      {
        type: 'editorial-layout',
        rail: [{ type: 'stats', items: [{ label: 'Outage', value }] }],
        lead: [
          {
            type: 'story',
            id: 'lead',
            prominence: 'lead',
            title: 'A lead story',
            summary: 'A short standfirst.',
          },
        ],
      },
    ],
  });
  await page.setViewportSize({ width: 768, height: 900 });
  const size = () =>
    page.locator('.ak-bs-rail .ak-stat dd').evaluate((node) => getComputedStyle(node).fontSize);
  await open(page, 'rail-short', compile(rail('47 min') as never).html);
  const short = await size();
  await open(page, 'rail-phrase', compile(rail('2 hours') as never).html);
  expect(await page.locator('.ak-stats[data-ak-fit="phrase"]').count()).toBe(1);
  expect(await size()).toBe(short);
});
