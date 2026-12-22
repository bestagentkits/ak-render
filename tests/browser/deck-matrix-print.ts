/**
 * What reaches the paper. Every string of each slide must be in the text of its
 * page. Each page is rendered and every word on it measured against the same
 * page printed without text. Charts must change the page they are on, and each
 * picture on a page must hold the samples of the asset the deck names.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { expect, type Page, type TestInfo } from '@playwright/test';
import type { DeckDocument } from '../../src/deck/index.js';
import { linksOf, pdfLinkProblems } from './deck-matrix-checks.js';
import { changed, decodePng, hideRules, type Picture, rendered } from './deck-matrix-paint.js';
import { textsOf } from './deck-matrix-support.js';

/**
 * Paper is judged at the large-text floor for every word: a rendering at this
 * resolution cannot show small type at its full colour.
 */
const PRINT_FLOOR = 3;
const DPI = 96;

const readable = (text: string): string => text.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

const print = (page: Page) => page.pdf({ preferCSSPageSize: true, printBackground: true });

interface Read {
  file: string;
  text: string[];
  /** The same text in the order it was drawn, which keeps columns apart. */
  raw: string[];
  pages: Buffer[];
}

/** The text of every page, and a rendering of every page. */
function read(pdf: Buffer, info: TestInfo, name: string): Read {
  const directory = info.outputPath(name);
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  const file = `${directory}/deck.pdf`;
  writeFileSync(file, pdf);
  const text = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' }).split('\f');
  const raw = execFileSync('pdftotext', ['-raw', file, '-'], { encoding: 'utf8' }).split('\f');
  execFileSync('pdftoppm', ['-r', String(DPI), '-png', file, `${directory}/page`]);
  const pages = readdirSync(directory)
    .filter((entry) => entry.endsWith('.png'))
    .sort()
    .map((entry) => readFileSync(`${directory}/${entry}`));
  return { file, text, raw, pages };
}

interface Word {
  text: string;
  box: { x: number; y: number; width: number; height: number };
}

/** The words of every page with their boxes, in pixels of the rendering. */
function words(file: string): Word[][] {
  const xml = execFileSync('pdftotext', ['-bbox', file, '-'], { encoding: 'utf8' });
  const scale = DPI / 72;
  return [...xml.matchAll(/<page [^>]*>([\s\S]*?)<\/page>/g)].map(([, body]) =>
    [
      ...(body as string).matchAll(
        /<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g,
      ),
    ].map(([, left, top, right, bottom, text]) => ({
      text: text as string,
      box: {
        x: Number(left) * scale,
        y: Number(top) * scale,
        width: (Number(right) - Number(left)) * scale,
        height: (Number(bottom) - Number(top)) * scale,
      },
    })),
  );
}

/**
 * The words the player draws as decoration, hidden from assistive technology:
 * one list per printed page. They carry no content and are not judged.
 */
const decorations = (page: Page): Promise<string[][]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('.ak-slide')].map((slide) =>
      [...slide.querySelectorAll('.ak-decor[aria-hidden="true"] *')]
        .map((element) => element.textContent?.trim() ?? '')
        .filter(Boolean),
    ),
  );

/** The page's words but for one, the largest, for each decoration word. */
function content(list: Word[], decor: string[]): Word[] {
  const rest = [...list];
  for (const text of decor) {
    const [largest] = rest
      .filter((word) => word.text === text)
      .sort((a, b) => b.box.height - a.box.height);
    if (largest) rest.splice(rest.indexOf(largest), 1);
  }
  return rest;
}

/** Words of each page that cannot be seen, or not well enough to read. */
function unreadable(whole: Read, bare: Picture[], decor: string[][]): string[] {
  return words(whole.file).flatMap((list, i) => {
    const shown = decodePng(whole.pages[i] as Buffer);
    return content(list, decor[i] ?? [])
      .filter((word) => /[\p{L}\p{N}]/u.test(word.text))
      .flatMap((word) => {
        const pixels = changed(shown, bare[i] as Picture, [word.box]);
        const where = `page ${i + 1}: "${word.text}"`;
        if (pixels.length === 0) return [`${where} is not painted`];
        const found = rendered(pixels);
        return found < PRINT_FLOOR
          ? [`${where} has contrast ${found.toFixed(2)}:1, needs ${PRINT_FLOOR}:1`]
          : [];
      });
  });
}

/** Every text of every slide, marked so that one class takes it all away. */
async function withoutText(page: Page, info: TestInfo): Promise<Picture[]> {
  await hideRules(page);
  await page.evaluate(() => {
    const generated = (element: Element, part: string) =>
      !['none', 'normal'].includes(getComputedStyle(element, part).content);
    for (const element of document.querySelectorAll('.ak-slide *')) {
      if (
        [...element.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()) ||
        generated(element, '::before') ||
        generated(element, '::after')
      ) {
        element.setAttribute('data-dm-text', '');
      }
    }
    document.documentElement.classList.add('ak-dm-notext');
  });
  const bare = read(await print(page), info, 'bare').pages.map(decodePng);
  await page.evaluate(() => {
    document.documentElement.classList.remove('ak-dm-notext');
    for (const element of document.querySelectorAll('[data-dm-text]')) {
      element.removeAttribute('data-dm-text');
    }
  });
  return bare;
}

/**
 * The colour samples of each picture on one page. Soft masks are listed beside
 * their pictures and carry no colour of their own.
 */
function placed(file: string, number: number): Sample[] {
  const prefix = `${file}-p${number}`;
  const range = ['-f', String(number), '-l', String(number)];
  const list = execFileSync('pdfimages', ['-list', ...range, file], { encoding: 'utf8' })
    .split('\n')
    .slice(2)
    .filter(Boolean)
    .map((line) => line.trim().split(/\s+/)[2]);
  execFileSync('pdfimages', ['-png', ...range, file, prefix]);
  const directory = prefix.slice(0, prefix.lastIndexOf('/'));
  const stem = prefix.slice(prefix.lastIndexOf('/') + 1);
  return readdirSync(directory)
    .filter((entry) => entry.startsWith(`${stem}-`))
    .sort()
    .flatMap((entry, i) =>
      list[i] === 'image' ? [colours(readFileSync(`${directory}/${entry}`))] : [],
    );
}

interface Sample {
  width: number;
  height: number;
  /** Red, green and blue of every pixel. */
  data: Buffer;
}

function colours(png: Buffer): Sample {
  const { width, height, step, data } = decodePng(png);
  const out = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i += 1) data.copy(out, i * 3, i * step, i * step + 3);
  return { width, height, data: out };
}

/**
 * Whether the placed picture is the asset, or one rectangle cut from it, as a
 * picture that covers its frame is printed.
 */
export function cutFrom(placedPicture: Sample, asset: Sample): boolean {
  const { width, height, data } = placedPicture;
  if (width > asset.width || height > asset.height) return false;
  // Less than half of either side would no longer show the picture.
  if (width * 2 < asset.width || height * 2 < asset.height) return false;
  for (let y = 0; y <= asset.height - height; y += 1) {
    for (let x = 0; x <= asset.width - width; x += 1) {
      let row = 0;
      while (row < height) {
        const from = ((y + row) * asset.width + x) * 3;
        const part = asset.data.subarray(from, from + width * 3);
        if (!part.equals(data.subarray(row * width * 3, (row + 1) * width * 3))) break;
        row += 1;
      }
      if (row === height) return true;
    }
  }
  return false;
}

/** Pages whose pictures are not the ones the deck names. */
function wrongPictures(file: string, deck: DeckDocument): string[] {
  return deck.slides.flatMap((slide, i) => {
    const wanted = (slide.objects ?? []).flatMap((object) => {
      if (object.type !== 'image' || object.src === undefined) return [];
      const asset = deck.assets?.[object.src.replace(/^asset:/, '')] as { data: string };
      return [{ id: object.id, samples: colours(Buffer.from(asset.data, 'base64')) }];
    });
    if (wanted.length === 0) return [];
    const found = placed(file, i + 1);
    return wanted
      .filter(({ samples }) => !found.some((picture) => cutFrom(picture, samples)))
      .map(({ id }) => `${slide.id}/${id}: page ${i + 1} does not hold its picture`);
  });
}

/** Why the printed deck lacks something; empty when every page is complete. */
export async function printProblems(
  page: Page,
  deck: DeckDocument,
  info: TestInfo,
): Promise<string[]> {
  const whole = read(await print(page), info, 'pages');
  const problems = deck.slides.flatMap((slide, i) =>
    (slide.objects ?? []).flatMap((object) =>
      textsOf(object)
        .filter(
          (value) =>
            ![whole.text[i], whole.raw[i]].some((text) =>
              readable(text ?? '').includes(readable(value)),
            ),
        )
        .map((value) => `${slide.id}/${object.id}: "${value}" is not on page ${i + 1}`),
    ),
  );
  problems.push(...pdfLinkProblems(whole.file, deck, linksOf(deck)));
  const decor = await decorations(page);
  problems.push(...unreadable(whole, await withoutText(page, info), decor));
  problems.push(...wrongPictures(whole.file, deck));
  const drawings = (opacity: string) =>
    page.evaluate((value) => {
      for (const node of document.querySelectorAll<HTMLElement>('.ak-deck-chart svg')) {
        if (value) node.style.setProperty('opacity', value, 'important');
        else node.style.removeProperty('opacity');
      }
    }, opacity);
  await drawings('0');
  const without = read(await print(page), info, 'undrawn');
  await drawings('');
  deck.slides.forEach((slide, i) => {
    if (!(slide.objects ?? []).some((o) => o.type === 'chart')) return;
    if (whole.pages[i]?.equals(without.pages[i] as Buffer) !== false) {
      problems.push(`${slide.id}: its chart is not drawn on page ${i + 1}`);
    }
  });
  return problems;
}

/** Take content off the paper only, or spoil it, and each way must be reported. */
export async function proveUnprintedFails(
  page: Page,
  deck: DeckDocument,
  info: TestInfo,
): Promise<void> {
  // A link removed, and one pointed elsewhere, on paper that is otherwise whole.
  for (const to of [null, '#s-cover']) {
    await page.evaluate((href) => {
      for (const a of document.querySelectorAll<HTMLAnchorElement>('#ak-o-sources-body a')) {
        a.dataset.dmWas = a.getAttribute('href') ?? '';
        if (href === null) a.removeAttribute('href');
        else a.setAttribute('href', href);
      }
    }, to);
    const spoiled = read(await print(page), info, 'relinked');
    const lost = pdfLinkProblems(spoiled.file, deck, linksOf(deck));
    expect(lost, `links set to ${to} go unnoticed`).toHaveLength(linksOf(deck).length);
    await page.evaluate(() => {
      for (const a of document.querySelectorAll<HTMLAnchorElement>('[data-dm-was]')) {
        a.setAttribute('href', a.dataset.dmWas ?? '');
        delete a.dataset.dmWas;
      }
    });
  }
  const gone = [
    '#ak-o-column-chart svg',
    '#ak-o-plan-table-table table',
    '#ak-o-sources-body',
    '#ak-o-voice-attribution',
  ];
  await page.evaluate((selectors) => {
    const sheet = document.styleSheets[0] as CSSStyleSheet;
    const add = (rule: string) => sheet.insertRule(`@media print{${rule}}`, sheet.cssRules.length);
    add(`${selectors.join(',')}{display:none!important}`);
    add('#ak-o-agenda-body,#ak-o-agenda-body *{color:#fff!important;background:#fff!important}');
    add('#ak-o-story-image img{display:none!important}');
    // Another of the deck's pictures where this one belongs.
    const swapped = document.querySelector<HTMLImageElement>('#ak-o-system-image img');
    const other = document.querySelector<HTMLImageElement>('#ak-o-story-image img');
    if (swapped && other) swapped.src = other.src;
  }, gone);
  await page.evaluate(() =>
    Promise.all([...document.images].map((image) => image.decode().catch(() => undefined))),
  );
  const found = await printProblems(page, deck, info);
  for (const slide of ['column', 'story', 'plan-table', 'sources', 'voice', 'system']) {
    expect(
      found.some((problem) => problem.startsWith(slide)),
      `${slide} spoilt on paper goes unnoticed`,
    ).toBe(true);
  }
  const agenda = deck.slides.findIndex((slide) => slide.id === 'agenda') + 1;
  expect(
    found.some((problem) => problem.startsWith(`page ${agenda}: `)),
    'white text on white paper goes unnoticed',
  ).toBe(true);
}
