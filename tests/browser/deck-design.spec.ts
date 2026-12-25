/**
 * A branded talk made from a fifty-page report, held against what is drawn:
 * every slide of every variant in the browser, and the same slides as PDF, PNG
 * and PowerPoint. The raster and Office comparisons need poppler and
 * LibreOffice; without them they are annotated as not checked.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect, type Page, test } from '@playwright/test';
import { importBrand } from '../../src/deck/design/brand-import.js';
import { deckVariants } from '../../src/deck/design/variants.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/export.js';
import type { DeckDocument, DeckObject } from '../../src/deck/types.js';
import { exportPage } from '../../src/export/page-export.js';
import {
  BRAND_KIT,
  fiftyPageReport,
  png,
  talkFrom,
  writeBrandKit,
} from '../helpers/design-deck.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('deck-design');

function branded(): DeckDocument {
  const dir = mkdtempSync(join(tmpdir(), 'ak-design-kit-'));
  writeBrandKit(dir);
  const result = importBrand(talkFrom(fiftyPageReport()), BRAND_KIT, dir);
  rmSync(dir, { recursive: true, force: true });
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

const deck = branded();
const variants = deckVariants(deck).variants;
const has = (...tools: string[]) =>
  tools.every((tool) => spawnSync(tool, ['-v']).error === undefined);

const titleOf = (slide: DeckDocument['slides'][number]): string => {
  const title = slide.objects?.find((o: DeckObject) => o.slot === 'title');
  return title?.type === 'text' && typeof title.text === 'string' ? title.text : '';
};
const squeezed = (text: string) => text.normalize('NFC').replace(/\s+/gu, '').toLowerCase();

/** What is wrong with the slide on screen, in stage units. */
function faults(page: Page, id: string): Promise<string[]> {
  return page.evaluate(async (slideId) => {
    const { akDeck } = window as unknown as {
      akDeck: { ready: Promise<unknown>; freeze(t: object): unknown };
    };
    await akDeck.ready;
    akDeck.freeze({ slideId, step: 'final' });
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const slide = document.querySelector(`[data-ak-slide="${slideId}"]`) as HTMLElement;
    const stage = (slide.querySelector('.ak-stage') as HTMLElement).getBoundingClientRect();
    const unit = stage.width / 1280;
    const found: string[] = [];
    const lines: DOMRect[] = [];
    const walker = document.createTreeWalker(slide.querySelector('.ak-stage') as Node, 4);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const parent = node.parentElement as HTMLElement;
      if (node.textContent?.trim() === '' || parent.closest('.ak-sr') !== null) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const size = Number.parseFloat(getComputedStyle(parent).fontSize);
      if (size < 12) found.push(`${size} unit text: ${node.textContent?.slice(0, 30)}`);
      for (const rect of range.getClientRects()) {
        lines.push(rect);
        if (rect.right > stage.right + unit || rect.bottom > stage.bottom + unit) {
          found.push(`text leaves the stage: ${node.textContent?.slice(0, 30)}`);
        }
      }
    }
    const logo = slide.querySelector<HTMLImageElement>('.ak-brand-logo');
    if (logo === null || logo.naturalWidth === 0) found.push('no logo is drawn');
    else {
      const box = logo.getBoundingClientRect();
      for (const line of lines) {
        const wide = Math.min(box.right, line.right) - Math.max(box.left, line.left);
        const high = Math.min(box.bottom, line.bottom) - Math.max(box.top, line.top);
        if (wide > unit && high > unit) found.push('text runs under the logo');
      }
    }
    return found;
  }, id);
}

test.describe('deck design', () => {
  test.describe.configure({ timeout: 180_000 });

  for (const variant of variants) {
    test(`every slide of the ${variant.name} look is clean and offline`, async ({ page }) => {
      const requests: string[] = [];
      page.on('request', (request) => {
        if (!/^(file|data|blob):/u.test(request.url())) requests.push(request.url());
      });
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const path = workspace.write(variant.name, compileDeck(variant.deck).html);
      await page.goto(pathToFileURL(path).href);
      const found: string[] = [];
      for (const slide of variant.deck.slides) {
        for (const fault of await faults(page, slide.id as string)) {
          found.push(`${slide.id}: ${fault}`);
        }
      }
      expect(found).toEqual([]);
      expect(requests).toEqual([]);
    });
  }

  test('the logo is over a full-slide picture and a spaced face name is read', async ({ page }) => {
    const photo = png(32, 18, [10, 40, 20]).toString('base64');
    const cover: DeckDocument = {
      ...deck,
      brand: { ...(deck.brand as NonNullable<DeckDocument['brand']>), heading: 'Source Sans 3' },
      assets: { ...deck.assets, forest: { type: 'image/png', data: photo } },
      slides: [
        {
          id: 'one',
          layout: 'cover',
          objects: [
            {
              id: 'photo',
              type: 'image',
              src: 'asset:forest',
              alt: 'A dark forest',
              frame: { x: 0, y: 0, w: 1280, h: 720 },
            },
            { id: 'head', type: 'text', slot: 'title', text: 'Orders grew' },
          ],
        },
      ],
    };
    await page.setViewportSize({ width: 1280, height: 720 });
    const path = workspace.write('cover', compileDeck(cover).html);
    await page.goto(pathToFileURL(path).href);
    const found = await page.evaluate(async () => {
      await (window as unknown as { akDeck: { ready: Promise<unknown> } }).akDeck.ready;
      const logo = document.querySelector('.ak-brand-logo') as HTMLElement;
      // It lets clicks through, so it is made hittable to ask what is on top.
      logo.style.pointerEvents = 'auto';
      const box = logo.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const title = document.querySelector('.ak-obj-text h2, .ak-obj-text p') as Element;
      return { onTop: top === logo, family: getComputedStyle(title).fontFamily };
    });
    expect(found.onTop).toBe(true);
    expect(found.family).toMatch(/^"Source Sans 3",/u);
    // A phone reads the slide as a column, where a place on the stage means nothing.
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(page.locator('.ak-brand-logo')).toBeHidden();
  });

  test('HTML, PNG, PDF and PowerPoint hold the same slides and titles', async ({
    browserName: _browser,
  }, info) => {
    const html = compileDeck(deck).html;
    const options = { deck: true, executablePath: chromium.executablePath(), html } as const;
    const path = workspace.write('talk', html);
    const png = await exportPage({ ...options, format: 'png', out: join(dirname(path), 's.png') });
    expect(png.deck?.files).toHaveLength(deck.slides.length);
    expect([png.blockedRequests, png.missingAssets]).toEqual([0, 0]);
    const pdf = join(dirname(path), 'talk.pdf');
    const printed = await exportPage({ ...options, format: 'pdf', out: pdf });
    expect(printed.deck).toMatchObject({ slides: deck.slides.length });

    const office = exportDeckPptx(deck);
    if (!office.ok) throw new Error(JSON.stringify(office.diagnostics));
    const pptx = join(dirname(path), 'talk.pptx');
    writeFileSync(pptx, office.bytes as Uint8Array);

    if (!has('pdftotext')) {
      info.annotations.push({ type: 'not-checked', description: 'PDF text: no poppler' });
      return;
    }
    const pages = (file: string) =>
      execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' })
        .split('\f')
        .slice(0, -1);
    const missing = (file: string) => {
      const read = pages(file);
      expect(read).toHaveLength(deck.slides.length);
      return deck.slides.flatMap((slide, i) =>
        squeezed(read[i] as string).includes(squeezed(titleOf(slide))) ? [] : [`${slide.id}`],
      );
    };
    expect(missing(pdf)).toEqual([]);
    if (!has('soffice')) {
      info.annotations.push({ type: 'not-checked', description: 'PowerPoint: no LibreOffice' });
      return;
    }
    const out = info.outputPath('office');
    execFileSync(
      'soffice',
      [
        `-env:UserInstallation=${pathToFileURL(info.outputPath('profile')).href}`,
        '--headless',
        '--convert-to',
        'pdf',
        '--outdir',
        out,
        pptx,
      ],
      { timeout: 120_000 },
    );
    expect(missing(join(out, 'talk.pdf'))).toEqual([]);
  });
});
