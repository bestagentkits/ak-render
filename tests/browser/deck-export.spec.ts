/**
 * A deck as PDF and PNG: one page or file per visible slide, at the stage's
 * size, matching what the player shows. The page rasters need poppler, which
 * the browser job installs; `DECK_MATRIX_PRINT=required` makes its absence fail.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { ExportError, exportPage } from '../../src/export/page-export.js';
import { browserWorkspace } from './browser-workspace.js';
import { decodePng, type Picture } from './deck-matrix-paint.js';

const fixture = fileURLToPath(new URL('../../fixtures/decks/keynote-en.yaml', import.meta.url));
const workspace = browserWorkspace('deck-export');
const html = compileDeck(readFileSync(fixture, 'utf8'), { source: 'keynote-en' }).html;
const SLIDES = 15;
const deckOptions = { deck: true, executablePath: chromium.executablePath() } as const;
const hasPoppler = ['pdftoppm', 'pdftotext'].every(
  (tool) => spawnSync(tool, ['-v']).error === undefined,
);

/** Share of pixels where some channel differs by more than `by`. */
function differing(a: Picture, b: Picture, by: number): number {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let count = 0;
  for (let i = 0; i < a.width * a.height; i += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      const x = a.data[i * a.step + channel] as number;
      if (Math.abs(x - (b.data[i * b.step + channel] as number)) > by) {
        count += 1;
        break;
      }
    }
  }
  return count / (a.width * a.height);
}

/** The player itself, one finished slide at a time: what an export is held to. */
async function reference(path: string): Promise<Buffer[]> {
  // The same browser binary as the export: another build rasterises edges its own way.
  const browser = await chromium.launch({ executablePath: deckOptions.executablePath });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
    colorScheme: 'light',
  });
  await page.goto(`file://${path}`);
  await page.evaluate(
    () => (window as unknown as { akDeck: { ready: Promise<unknown> } }).akDeck.ready,
  );
  const ids = await page
    .locator('.ak-doc > .ak-slide')
    .evaluateAll((slides) => slides.map((slide) => slide.getAttribute('data-ak-slide') ?? ''));
  const shots: Buffer[] = [];
  for (const slideId of ids) {
    await page.evaluate(async (id) => {
      const { akDeck } = window as unknown as { akDeck: { freeze(t: object): unknown } };
      akDeck.freeze({ slideId: id, step: 'final' });
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, slideId);
    shots.push(await page.screenshot());
  }
  await browser.close();
  return shots;
}

test.describe('deck export', () => {
  test.describe.configure({ timeout: 180_000 });

  test('every visible slide is one PNG equal to the stage, and one equal page', async ({
    browserName: _browser,
  }, info) => {
    const path = workspace.write('keynote', html);
    const out = join(dirname(path), 'k.png');
    const png = await exportPage({ ...deckOptions, html, format: 'png', out });
    expect(png.deck).toMatchObject({ slides: SLIDES, stills: 1 });
    expect([png.blockedRequests, png.missingAssets]).toEqual([0, 0]);
    const files = png.deck?.files ?? [];
    expect(files).toHaveLength(SLIDES);
    const shots = files.map((file) => readFileSync(file));
    const stage = await reference(path);
    expect(stage).toHaveLength(SLIDES);
    const off = shots.flatMap((shot, i) => {
      const share = differing(decodePng(shot), decodePng(stage[i] as Buffer), 16);
      return share > 0.001 ? [`slide ${i + 1}: ${share}`] : [];
    });
    expect(off).toEqual([]);

    const pdfOut = join(dirname(path), 'k.pdf');
    const pdf = await exportPage({ ...deckOptions, html, format: 'pdf', out: pdfOut });
    expect(pdf.deck).toMatchObject({ slides: SLIDES });
    const bytes = readFileSync(pdfOut).toString('latin1');
    const boxes = [...bytes.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/gu)];
    expect(boxes).toHaveLength(SLIDES);
    for (const [, width, height] of boxes) {
      expect(Math.abs(Number(width) - 960)).toBeLessThan(0.1);
      expect(Math.abs(Number(height) - 540)).toBeLessThan(0.1);
    }

    if (!hasPoppler) {
      expect(process.env.DECK_MATRIX_PRINT, 'poppler is not installed').not.toBe('required');
      info.annotations.push({ type: 'not-checked', description: 'PDF page rasters: no poppler' });
      return;
    }
    const text = execFileSync('pdftotext', [pdfOut, '-'], { encoding: 'utf8' });
    for (const hidden of ['Keyboard shortcuts', 'Jump to slide', 'PRIVATE-NOTE']) {
      expect(text).not.toContain(hidden);
    }
    const prefix = info.outputPath('page');
    execFileSync('pdftoppm', ['-r', '192', '-png', pdfOut, prefix]);
    const pages = readdirSync(dirname(prefix))
      .filter((name) => name.startsWith('page-'))
      .sort();
    expect(pages).toHaveLength(SLIDES);
    const shares = pages.map((name, i) =>
      differing(
        decodePng(readFileSync(join(dirname(prefix), name))),
        decodePng(shots[i] as Buffer),
        64,
      ),
    );
    info.annotations.push({
      type: 'page-difference',
      description: shares.map((share) => share.toFixed(4)).join(' '),
    });
    // Two rasterisers differ along edges; a lost or moved object differs in area.
    expect(Math.max(...shares)).toBeLessThan(0.015);
  });

  test('the same deck gives the same bytes', async () => {
    const dir = dirname(workspace.write('keynote', html));
    for (const format of ['png', 'pdf'] as const) {
      const [a, b] = [join(dir, `a.${format}`), join(dir, `b.${format}`)];
      const first = await exportPage({ ...deckOptions, html, format, out: a });
      const second = await exportPage({ ...deckOptions, html, format, out: b });
      (first.deck?.files ?? []).forEach((file, i) => {
        expect(readFileSync(file).equals(readFileSync(second.deck?.files[i] as string))).toBe(true);
      });
    }
  });

  for (const [what, broken, message] of [
    ['a font', html.replace(/data:font\/woff2;base64,/gu, '$&AAAA'), /font\(s\) did not load/u],
    [
      'a picture',
      html.replace(/data:image\/jpeg;base64,/gu, '$&AAAA'),
      /picture\(s\) did not load/u,
    ],
  ] as const) {
    test(`${what} that does not load fails the export and writes nothing`, async () => {
      expect(broken).not.toBe(html);
      const dir = dirname(workspace.write('keynote', html));
      for (const format of ['png', 'pdf'] as const) {
        const out = join(dir, `broken-${what.slice(2)}.${format}`);
        const failed = exportPage({ ...deckOptions, html: broken, format, out });
        await expect(failed).rejects.toThrow(message);
        await expect(failed).rejects.toBeInstanceOf(ExportError);
        expect(readdirSync(dir).filter((name) => name.startsWith('broken-'))).toEqual([]);
      }
    });
  }

  test('a budget too short for the deck says so and writes nothing', async () => {
    const dir = dirname(workspace.write('keynote', html));
    const out = join(dir, 'late.png');
    const failed = exportPage({ ...deckOptions, html, format: 'png', out, timeoutMs: 1_200 });
    await expect(failed).rejects.toMatchObject({ code: 'timeout' });
    expect(readdirSync(dir).filter((name) => name.startsWith('late'))).toEqual([]);
  });
});
