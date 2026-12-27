/**
 * The deck half of the local exporter: one PDF page or one PNG per slide, taken
 * from the compiled player through `window.akDeck`. A compiled deck carries
 * only the audience copy, so hidden slides and speaker notes cannot reach a
 * capture. `page-export.ts` owns the browser, the budget and the signals.
 */

import { statSync, writeFileSync } from 'node:fs';
import { STAGE } from '../deck/stage.js';
import { isPipeOrDevice, type StagedOutput, stageOutput } from '../write-whole.js';
import { ExportError } from './export-errors.js';
import { isOneColour, readPngTile } from './png-stitch.js';

/** One stage unit per CSS pixel, so the frame fills the viewport exactly. */
export const DECK_VIEWPORT = { width: STAGE.width, height: STAGE.height };

/** The part of a Playwright page a deck capture needs. */
export interface DeckPage {
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R>;
  emulateMedia(options: { media: 'print' }): Promise<void>;
  screenshot(options: {
    type: 'png';
    timeout: number;
    clip: { x: number; y: number; width: number; height: number };
  }): Promise<Buffer>;
  pdf(options: {
    printBackground: boolean;
    preferCSSPageSize: boolean;
    tagged: boolean;
  }): Promise<Buffer>;
}

export interface DeckCapture {
  out: string;
  remaining: () => number;
  /** Ends the capture once a signal has arrived, so that nothing more is written. */
  check: () => void;
  /** Slides captured so far; a timeout names it. */
  progress: { slides: number; captured: number };
}

export interface DeckCaptured {
  bytes: number;
  /** Files written, in slide order. */
  files: string[];
  slides: number;
  /** 3D figures on the slides; each is drawn as its still picture. */
  stills: number;
}

interface PlayerWindow {
  akDeck?: {
    ready: Promise<unknown>;
    freeze(target?: { slideId?: string; step?: 'final' }): unknown;
  };
}

interface Settled {
  player: boolean;
  slides: { id: string; objects: number }[];
  brokenFonts: string[];
  brokenImages: number;
  stills: number;
}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
      ms,
    );
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Waits for the player, its fonts and its pictures, and refuses a deck that
 * would be captured with a fallback face or a hole where a picture belongs.
 */
export async function settleDeck(
  page: Pick<DeckPage, 'evaluate'>,
  remaining: () => number,
): Promise<Settled> {
  const settled = await withDeadline(
    page.evaluate(async (): Promise<Settled> => {
      const api = (window as unknown as PlayerWindow).akDeck;
      if (api === undefined) {
        return { player: false, slides: [], brokenFonts: [], brokenImages: 0, stills: 0 };
      }
      await api.ready;
      const slides = [...document.querySelectorAll<HTMLElement>('.ak-doc > .ak-slide')];
      // A face only loads once text asks for it, and most slides are not shown yet.
      await Promise.all([...document.fonts].map((face) => face.load().catch(() => undefined)));
      // A picture that failed has no size. Damaged data behind an intact header still
      // reports one, and a frame's SVG `<image>` is not in `document.images`, so the
      // bytes of each source are also decoded in full, one at a time.
      const images = [...document.images];
      const broken = new Set(
        images.filter((image) => image.naturalWidth === 0).map((image) => image.src),
      );
      const sources = new Set([
        ...images.map((image) => image.src),
        ...[...document.querySelectorAll<SVGImageElement>('.ak-slide svg image')].map(
          (image) => image.href.baseVal,
        ),
      ]);
      for (const source of sources) {
        const data = /^data:(image\/(?!svg)[\w.+-]+);base64,(.*)$/su.exec(source);
        if (data === null) continue;
        try {
          // Not `fetch`: the deck's policy refuses every connection.
          // Native decoding avoids creating a JS string and an array entry
          // per byte of a large picture. Keep older local Chromium usable.
          const encoded = data[2] ?? '';
          const native = Uint8Array as typeof Uint8Array & {
            fromBase64?(s: string): Uint8Array<ArrayBuffer>;
          };
          const bytes =
            native.fromBase64?.(encoded) ??
            Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: data[1] ?? '' }));
          bitmap.close();
        } catch {
          broken.add(source);
        }
      }
      return {
        player: true,
        slides: slides.map((slide) => ({
          id: slide.getAttribute('data-ak-slide') ?? '',
          objects: slide.querySelectorAll('.ak-obj').length,
        })),
        brokenFonts: [...document.fonts]
          .filter((face) => face.status === 'error')
          .map((face) => `${face.family} ${face.weight}`),
        brokenImages: broken.size,
        stills: document.querySelectorAll('.ak-slide [data-ak-3d]').length,
      };
    }),
    remaining(),
  );
  if (!settled.player || settled.slides.length === 0) {
    throw new ExportError('load-failed', 'the deck player did not start');
  }
  if (settled.brokenFonts.length > 0) {
    throw new ExportError(
      'load-failed',
      `font(s) did not load: ${[...new Set(settled.brokenFonts)].join(', ')}; a fallback face is not exported as success`,
    );
  }
  if (settled.brokenImages > 0) {
    throw new ExportError(
      'load-failed',
      `${settled.brokenImages} picture(s) did not load; a slide with a hole in it is not exported as success`,
    );
  }
  return settled;
}

/** Shows one finished slide without chrome, and says where its frame is. */
async function showSlide(page: DeckPage, id: string, remaining: () => number): Promise<void> {
  const box = await withDeadline(
    page.evaluate(async (slideId: string) => {
      const api = (window as unknown as PlayerWindow).akDeck;
      if (api?.freeze({ slideId, step: 'final' }) == null) return undefined;
      const frame = document.querySelector('.ak-doc > .ak-slide.is-current .ak-frame');
      await Promise.all(
        [...(frame?.querySelectorAll('img') ?? [])].map((image) =>
          image.decode().catch(() => undefined),
        ),
      );
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const rect = frame?.getBoundingClientRect();
      return rect && [rect.x, rect.y, rect.width, rect.height].map(Math.round);
    }, id),
    remaining(),
  );
  if (box?.join() !== [0, 0, STAGE.width, STAGE.height].join()) {
    throw new ExportError(
      'capture-failed',
      `slide ${id} is not on the whole stage (${box?.join(', ') ?? 'not found'}); a split or clipped slide is not exported`,
    );
  }
}

/** A uniform capture can be intentional. Check the colour against the actual
 * full-stage paint, so a missing picture or a white screenshot of text still
 * fails. Only take this extra trip to the browser for a one-colour frame. */
async function frameHasContent(
  page: DeckPage,
  shot: Buffer,
  remaining: () => number,
): Promise<boolean> {
  const tile = readPngTile(shot);
  if (!isOneColour(tile)) return true;
  // The first pixel has no neighbours, so every PNG filter leaves it intact.
  const rgb = [...tile.scanlines.subarray(1, 4)];
  const matched = await withDeadline(
    page.evaluate((colour: number[]) => {
      const frame = document.querySelector('.ak-doc > .ak-slide.is-current .ak-frame');
      const objects = frame?.querySelectorAll('.ak-obj');
      if (objects?.length !== 1) return false;
      const paint = objects[0]?.querySelector('.ak-shape-body:not(.ak-round), img');
      if (!(paint instanceof HTMLImageElement || paint instanceof SVGRectElement)) return false;
      if (objects[0]?.querySelector('.ak-shape-text')) return false;
      const box = paint.getBoundingClientRect();
      if (box.left > 0 || box.top > 0 || box.right < innerWidth || box.bottom < innerHeight)
        return false;
      const style = getComputedStyle(paint);
      if (style.visibility !== 'visible' || style.opacity !== '1') return false;
      const canvas = document.createElement('canvas');
      const size = paint instanceof HTMLImageElement ? 32 : 1;
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      if (paint instanceof HTMLImageElement) ctx.drawImage(paint, 0, 0, size, size);
      else {
        if (style.fill === 'none') return false;
        ctx.fillStyle = style.fill;
        ctx.fillRect(0, 0, 1, 1);
      }
      const pixels = ctx.getImageData(0, 0, size, size).data;
      return pixels.every((value, i) => value === (i % 4 === 3 ? 255 : colour[i % 4]));
    }, rgb),
    remaining(),
  );
  return matched === true;
}

/** `talk.png` to `talk-001.png`, `talk-002.png` and so on. */
export function slideFile(out: string, number: number): string {
  const stem = out.replace(/\.png$/iu, '');
  return `${stem}-${String(number).padStart(3, '0')}.png`;
}

/**
 * One PNG per slide. Each capture goes straight to a staged file, so only one
 * slide is held in memory; the files appear once all of them are good.
 */
export async function captureDeckPng(page: DeckPage, capture: DeckCapture): Promise<DeckCaptured> {
  if (isPipeOrDevice(capture.out)) {
    throw new ExportError(
      'write-failed',
      'a deck exports one PNG per slide; name a file for --out, not a pipe or a device',
    );
  }
  const settled = await settleDeck(page, capture.remaining);
  const { slides } = settled;
  capture.progress.slides = slides.length;
  const files = slides.map((_, index) => slideFile(capture.out, index + 1));
  const folder = files.find((file) => statSync(file, { throwIfNoEntry: false })?.isDirectory());
  if (folder !== undefined) {
    throw new ExportError('write-failed', `${folder} is a directory, not a file`);
  }
  const staged: StagedOutput[] = [];
  let bytes = 0;
  try {
    for (const [index, slide] of slides.entries()) {
      capture.check();
      await showSlide(page, slide.id, capture.remaining);
      const shot = await page.screenshot({
        type: 'png',
        timeout: capture.remaining(),
        clip: { x: 0, y: 0, ...DECK_VIEWPORT },
      });
      capture.check();
      if (slide.objects > 0 && !(await frameHasContent(page, shot, capture.remaining))) {
        throw new ExportError(
          'capture-failed',
          `slide ${index + 1} (${slide.id}) has ${slide.objects} object(s) but its frame is blank`,
        );
      }
      const file = files[index] as string;
      try {
        const target = stageOutput(file, '.partial');
        staged.push(target);
        writeFileSync(target.partial, shot);
      } catch (error) {
        throw new ExportError('write-failed', `could not write ${file}: ${reason(error)}`);
      }
      bytes += shot.length;
      capture.progress.captured = index + 1;
    }
    for (const [index, target] of staged.entries()) {
      try {
        target.commit();
      } catch (error) {
        throw new ExportError(
          'write-failed',
          `could not write ${files[index]}: ${reason(error)}; ${index} of ${files.length} file(s) were already replaced`,
        );
      }
    }
  } finally {
    for (const target of staged) target.discard();
  }
  return { bytes, files, slides: slides.length, stills: settled.stills };
}

const reason = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? 'unknown error';

/** Chromium stamps the time of printing; a fixed one of the same length keeps the offsets. */
export function withoutPrintDates(pdf: Buffer): Buffer {
  const text = pdf.toString('latin1');
  return Buffer.from(
    text.replace(
      /\/(CreationDate|ModDate) \(D:\d{14}/gu,
      (_all, key: string) => `/${key} (D:19700101000000`,
    ),
    'latin1',
  );
}

/**
 * Chromium writes a classic, uncompressed cross-reference table. Only the
 * offsets it lists start objects: even a whole object header inside a title,
 * alternate text or image cannot add a page.
 */
export function pdfPageCount(pdf: Buffer): number {
  const start = pdf.lastIndexOf('\nxref\n');
  if (start < 0) return 0;
  let count = 0;
  for (const row of pdf.toString('latin1', start).matchAll(/^(\d{10}) \d{5} n\b/gmu)) {
    const at = Number(row[1]);
    const header = pdf.toString('latin1', at, at + 64);
    if (/^\d+ 0 obj\s*<<\s*\/Type\s*\/Page\b/u.test(header)) count++;
  }
  return count;
}

/**
 * One page per slide, printed by the deck's own print stylesheet. The pages are
 * vectors and text, never a raster of the whole deck.
 */
export async function captureDeckPdf(
  page: DeckPage,
  capture: DeckCapture,
): Promise<DeckCaptured & { pdf: Buffer }> {
  const settled = await settleDeck(page, capture.remaining);
  const { slides } = settled;
  capture.progress.slides = slides.length;
  // Frozen: no controls, no motion, every reveal step of every slide shown.
  await showSlide(page, slides[0]?.id ?? '', capture.remaining);
  await page.emulateMedia({ media: 'print' });
  const split = await withDeadline(
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('.ak-doc > .ak-slide')].flatMap((slide) => {
        const box = slide.getBoundingClientRect();
        const hidden = [...slide.querySelectorAll('.ak-obj')].filter((object) => {
          const style = getComputedStyle(object);
          return style.display === 'none' || style.visibility !== 'visible';
        });
        const whole = Math.round(box.width) === 1280 && Math.round(box.height) === 720;
        return whole && hidden.length === 0 ? [] : [slide.getAttribute('data-ak-slide')];
      }),
    ),
    capture.remaining(),
  );
  if (split.length > 0) {
    throw new ExportError(
      'capture-failed',
      `slide(s) ${split.join(', ')} would not print whole on one page`,
    );
  }
  const printed = await withDeadline(
    page.pdf({ printBackground: true, preferCSSPageSize: true, tagged: true }),
    capture.remaining(),
  );
  capture.check();
  const pages = pdfPageCount(printed);
  if (pages !== slides.length) {
    throw new ExportError(
      'capture-failed',
      `the PDF has ${pages} page(s) for ${slides.length} slide(s); a split slide is not exported`,
    );
  }
  capture.progress.captured = slides.length;
  const pdf = withoutPrintDates(printed);
  return {
    pdf,
    bytes: pdf.length,
    files: [capture.out],
    slides: slides.length,
    stills: settled.stills,
  };
}
