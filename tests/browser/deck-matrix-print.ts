/**
 * What reaches the paper: every string of each slide in the text of its page,
 * and every chart and picture as pixels, proven by printing again without it.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { expect, type Page, type TestInfo } from '@playwright/test';
import type { DeckDocument } from '../../src/deck/index.js';
import { textsOf } from './deck-matrix-support.js';

const readable = (text: string): string => text.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

const print = (page: Page) => page.pdf({ preferCSSPageSize: true, printBackground: true });

/** The text of every page, and a small rendering of every page. */
function read(pdf: Buffer, info: TestInfo): { text: string[]; pixels: Buffer[] } {
  const directory = info.outputPath('pages');
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  const file = `${directory}/deck.pdf`;
  writeFileSync(file, pdf);
  const text = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }).split('\f');
  execFileSync('pdftoppm', ['-r', '24', '-png', file, `${directory}/page`]);
  const pixels = readdirSync(directory)
    .filter((name) => name.endsWith('.png'))
    .sort()
    .map((name) => readFileSync(`${directory}/${name}`));
  return { text, pixels };
}

const KINDS = [
  ['chart', '.ak-deck-chart svg'],
  ['image', '.ak-slide img'],
] as const;

/** Why the printed deck lacks something; empty when every page is complete. */
export async function printProblems(
  page: Page,
  deck: DeckDocument,
  info: TestInfo,
): Promise<string[]> {
  const whole = read(await print(page), info);
  const problems = deck.slides.flatMap((slide, i) =>
    (slide.objects ?? []).flatMap((object) =>
      textsOf(object)
        .filter((value) => !readable(whole.text[i] ?? '').includes(readable(value)))
        .map((value) => `${slide.id}/${object.id}: "${value}" is not on page ${i + 1}`),
    ),
  );
  for (const [type, selector] of KINDS) {
    const hide = (opacity: string) =>
      page.evaluate(
        ([query, value]) => {
          for (const node of document.querySelectorAll<HTMLElement>(query as string)) {
            if (value) node.style.setProperty('opacity', value, 'important');
            else node.style.removeProperty('opacity');
          }
        },
        [selector, opacity],
      );
    await hide('0');
    const without = read(await print(page), info);
    await hide('');
    deck.slides.forEach((slide, i) => {
      if (!(slide.objects ?? []).some((o) => o.type === type)) return;
      if (whole.pixels[i]?.equals(without.pixels[i] as Buffer) !== false) {
        problems.push(`${slide.id}: its ${type} is not drawn on page ${i + 1}`);
      }
    });
  }
  return problems;
}

/** Take content off the paper only, and each loss must be reported. */
export async function proveUnprintedFails(
  page: Page,
  deck: DeckDocument,
  info: TestInfo,
): Promise<void> {
  const sheet = [
    '#ak-o-column-chart svg',
    '#ak-o-story-image img',
    '#ak-o-plan-table-table table',
    '#ak-o-sources-body',
    '#ak-o-voice-attribution',
  ];
  await page.evaluate((selectors) => {
    const style = document.styleSheets[0];
    style?.insertRule(
      `@media print{${selectors.join(',')}{display:none!important}}`,
      style.cssRules.length,
    );
  }, sheet);
  const found = await printProblems(page, deck, info);
  for (const slide of ['column', 'story', 'plan-table', 'sources', 'voice']) {
    expect(
      found.some((problem) => problem.startsWith(slide)),
      `${slide} missing from paper goes unnoticed`,
    ).toBe(true);
  }
}
