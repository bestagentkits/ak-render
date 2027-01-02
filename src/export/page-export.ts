/**
 * Local PNG/PDF export of a compiled page through a real Chromium.
 *
 * The page is served from the audit's virtual origin, so it makes zero network
 * requests and local assets resolve only inside the spec's directory. 3D
 * scenes must reach a live WebGL frame before capture; a scene left on its
 * static plan fails the export instead of passing the poster off as success.
 * The browser is never downloaded: an explicit path, `AK_RENDER_CHROMIUM`, an
 * installed Chrome or Edge, or a Chromium Playwright already manages.
 */

import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type BrowserCandidate,
  browserCandidates,
  findBrowser,
} from '../audit/browser-discovery.js';
import { launchDiscovered } from '../audit/browser-launch.js';
import {
  AUDIT_ORIGIN,
  launchPlaywrightChromium,
  type RouteLike,
  serveVirtualPage,
} from '../audit/ui-audit-browser.js';
import { isPipeOrDevice, type StagedOutput, stageOutput, writeWhole } from '../write-whole.js';
import {
  captureDeckPdf,
  captureDeckPng,
  DECK_VIEWPORT,
  type DeckCaptured,
  type DeckPage,
} from './deck-export.js';
import { ExportError, type ExportFormat } from './export-errors.js';
import {
  measureFrameSignal,
  probeScenes,
  unsignalledFrames,
  withHighQuality,
  withStillMark,
} from './export-ready.js';
import { PngStitcher, readPngTile, type StitchIo } from './png-stitch.js';
import { guardSignals, type SignalGuard } from './signal-guard.js';
import { type FitPage, needsStillFit, PAPER_WIDTH, settleStillFit } from './still-fit.js';

export {
  EXPORT_FORMATS,
  ExportError,
  type ExportErrorCode,
  type ExportFormat,
} from './export-errors.js';
export { type BrowserCandidate, browserCandidates };

export const DEFAULT_EXPORT_TIMEOUT_MS = 60_000;
/** Printing all slides as one tagged document can involve hundreds of decoded pictures. */
export const DEFAULT_DECK_PDF_TIMEOUT_MS = 120_000;
export const MAX_EXPORT_TIMEOUT_MS = 300_000;

/**
 * Most device pixels one PNG screenshot may hold. A page that fits is captured
 * in one full-page screenshot, as before; a larger one is captured in bands of
 * at most this many pixels and stitched as a stream, so the memory of an export
 * no longer grows with the page's height. 2880 × 8192 is a 1440 px wide page
 * at scale 2 up to 4096 CSS px tall.
 */
export const MAX_CAPTURE_PIXELS = 2880 * 8192;

/** The browser an export launches; an explicit path that is missing is an error, not a fallback. */
export async function pickBrowser(explicit?: string): Promise<BrowserCandidate> {
  let found: BrowserCandidate | undefined;
  try {
    found = await findBrowser(explicit);
  } catch (error) {
    throw new ExportError('browser-unavailable', firstLine(error));
  }
  if (found === undefined) {
    throw new ExportError(
      'browser-unavailable',
      'no Chrome, Edge or Playwright Chromium found; install one or pass --chromium <path>. Nothing is downloaded.',
    );
  }
  return found;
}

/** WebGL is drawn by the GPU when there is one and by SwiftShader in a headless box. */
const EXPORT_ARGS = ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'];

interface ExportPage {
  route(url: string, handler: (route: RouteLike) => Promise<void>): Promise<void>;
  goto(url: string, options: { waitUntil: string; timeout: number }): Promise<unknown>;
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  emulateMedia(options: { media: 'print' }): Promise<void>;
  waitForFunction(
    fn: () => boolean,
    arg: undefined,
    options: { timeout: number },
  ): Promise<unknown>;
  on(event: 'pageerror', handler: (error: Error) => void): void;
  screenshot(options: {
    type: 'png';
    fullPage: boolean;
    timeout: number;
    clip?: { x: number; y: number; width: number; height: number };
  }): Promise<Buffer>;
  pdf(options: {
    printBackground: boolean;
    format: string;
    margin: Record<string, string>;
  }): Promise<Buffer>;
}
interface ExportBrowser {
  newPage(options: Record<string, unknown>): Promise<ExportPage>;
  close(): Promise<void>;
}

export interface ExportOptions {
  html: string;
  format: ExportFormat;
  out: string;
  /** Directory relative assets resolve against; nothing outside it is served. */
  baseDir?: string;
  executablePath?: string;
  timeoutMs?: number;
  viewport?: { width: number; height: number };
  colorScheme?: 'light' | 'dark';
  /** Device pixel ratio of the capture; 2 keeps edges and the frozen frame crisp. */
  scale?: number;
  /** Extra Chromium flags, appended after the export defaults. */
  launchArgs?: readonly string[];
  /** Largest single PNG capture in device pixels; defaults to `MAX_CAPTURE_PIXELS`. */
  maxCapturePixels?: number;
  /**
   * The page is a compiled deck: one PDF page or one PNG file per slide, at the
   * stage's own size. `viewport` is not read.
   */
  deck?: boolean;
}

export interface ExportReceipt {
  format: ExportFormat;
  out: string;
  bytes: number;
  ms: number;
  browser: { source: BrowserCandidate['source']; path: string; version: string };
  renderer: string;
  quality: 'high';
  /** PNG: bands the page was captured in (1 when it fits one capture). PDF: 1. */
  tiles: number;
  scenes: number;
  /** Pixel size and sampled pixel signal of each frozen 3D frame. */
  frames: { width: number; height: number; colors: number; lit: number }[];
  blockedRequests: number;
  missingAssets: number;
  /** A deck: its slides, the files written and the 3D figures drawn as stills. */
  deck?: Pick<DeckCaptured, 'files' | 'slides' | 'stills'>;
}

/** Load a Playwright driver; Chrome alone is not enough to drive a capture. */
export async function driverAvailable(): Promise<boolean> {
  for (const specifier of ['playwright-core', 'playwright', '@playwright/test']) {
    try {
      const loaded = (await import(specifier)) as { chromium?: unknown };
      if (loaded.chromium !== undefined) return true;
    } catch {
      // Not installed; try the next package.
    }
  }
  return false;
}

const DRIVER_MISSING =
  'no Playwright driver; install playwright-core (npm i playwright-core). It downloads no browser.';

const firstLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? 'unknown error';

const isTimeout = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'TimeoutError' || /timeout/iu.test(error.message));

/** The browser an export drives: offline flags, and no signal handlers of Playwright's own. */
export async function launchExportBrowser(
  executablePath: string | undefined,
  timeoutMs: number,
): Promise<{ browser: ExportBrowser & { version(): string }; choice: BrowserCandidate }> {
  const picked = await pickBrowser(executablePath);
  if (!(await driverAvailable())) throw new ExportError('driver-unavailable', DRIVER_MISSING);
  try {
    const { browser, choice } = await launchDiscovered(
      picked,
      async (path) =>
        (await launchPlaywrightChromium(path, timeoutMs, [...EXPORT_ARGS], {
          handleSignals: false,
        })) as unknown as ExportBrowser & { version(): string },
    );
    return { browser, choice: choice ?? picked };
  } catch (error) {
    throw new ExportError(
      'browser-unavailable',
      `${picked.path} did not start: ${firstLine(error)}`,
    );
  }
}

export async function exportPage(options: ExportOptions): Promise<ExportReceipt> {
  // A signal closes the browser; `end`, after every cleanup, ends the process by it.
  const signals = guardSignals();
  try {
    if (!isPipeOrDevice(options.out)) return await exportToFile(options, signals);
    // A write into a pipe may block this thread for ever, so the capture is held
    // in a private file, and written once the browser, the file and the signal
    // listeners are gone.
    const held = mkdtempSync(join(tmpdir(), '.ak-render-'));
    const drop = () => rmSync(held, { recursive: true, force: true });
    process.once('exit', drop);
    try {
      const receipt = await exportToFile({ ...options, out: join(held, 'capture') }, signals);
      const bytes = readFileSync(join(held, 'capture'));
      drop();
      await signals.end();
      writeAtomically(options.out, bytes);
      // The temporary capture is already gone. A deck's receipt names the
      // same destination in both fields.
      if (receipt.deck) receipt.deck.files = [options.out];
      return { ...receipt, out: options.out };
    } finally {
      drop();
      process.off('exit', drop);
    }
  } finally {
    await signals.end();
  }
}

async function exportToFile(options: ExportOptions, signals: SignalGuard): Promise<ExportReceipt> {
  const started = Date.now();
  const timeoutMs =
    options.timeoutMs ??
    (options.deck && options.format === 'pdf'
      ? DEFAULT_DECK_PDF_TIMEOUT_MS
      : DEFAULT_EXPORT_TIMEOUT_MS);
  const deadline = started + timeoutMs;
  const remaining = (): number => Math.max(1, deadline - Date.now());
  const late = (step: string) =>
    new ExportError('timeout', `${step} did not finish within the ${timeoutMs}ms budget`);
  let choice = await pickBrowser(options.executablePath);
  if (!(await driverAvailable())) throw new ExportError('driver-unavailable', DRIVER_MISSING);
  // Bytes land through a sibling .partial, so a failed export leaves --out as it was.
  let outIsDir = false;
  try {
    outIsDir = statSync(options.out).isDirectory();
  } catch {
    // Nothing there yet.
  }
  if (outIsDir) throw new ExportError('write-failed', `${options.out} is a directory, not a file`);
  let browser: ExportBrowser & { version(): string };
  try {
    const started = await launchDiscovered(
      choice,
      async (path) =>
        (await launchPlaywrightChromium(
          path,
          remaining(),
          [...EXPORT_ARGS, ...(options.launchArgs ?? [])],
          { handleSignals: false },
        )) as unknown as ExportBrowser & { version(): string },
      () => Date.now() < deadline,
    );
    browser = started.browser;
    choice = started.choice ?? choice;
  } catch (error) {
    if (Date.now() >= deadline || isTimeout(error)) throw late('launching the browser');
    throw new ExportError(
      'browser-unavailable',
      `${choice.path} did not start: ${firstLine(error)}`,
    );
  }
  // Closed once: every caller waits for the same end of the browser.
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= browser.close().catch(() => undefined);
    return closing;
  };
  signals.onSignal(close);
  let expired = false;
  let step = 'loading the page';
  const gate = replyGate(remaining, () => {
    if (expired) throw late(step);
  });
  const watchdog = setTimeout(() => {
    expired = true;
    gate.afterReply(() => void close());
  }, remaining());
  let pageError: string | undefined;
  let blockedRequests = 0;
  let missingAssets = 0;
  try {
    const page = await gate.reply(() =>
      browser.newPage({
        viewport: options.deck ? DECK_VIEWPORT : (options.viewport ?? { width: 1440, height: 900 }),
        colorScheme: options.colorScheme ?? 'light',
        // The first, settled frame: the same pose on every export.
        reducedMotion: 'reduce',
        deviceScaleFactor: options.scale ?? 2,
        serviceWorkers: 'block',
        acceptDownloads: false,
        locale: 'en-US',
        timezoneId: 'UTC',
      }),
    );
    page.on('pageerror', (error) => {
      pageError ??= firstLine(error);
    });
    const html = withStillMark(withHighQuality(options.html));
    await page.route('**/*', (handle) =>
      serveVirtualPage(handle, html, options.baseDir, {
        blocked: () => {
          blockedRequests += 1;
        },
        missing: () => {
          missingAssets += 1;
        },
      }),
    );
    try {
      await gate.reply(() =>
        page.goto(`${AUDIT_ORIGIN}/`, { waitUntil: 'load', timeout: remaining() }),
      );
      step = 'loading fonts';
      await gate.reply(() =>
        page.waitForFunction(() => document.fonts.status === 'loaded', undefined, {
          timeout: remaining(),
        }),
      );
      if (!options.deck) {
        step = 'drawing the 3D scenes';
        // A deck carries no 3D runtime; its figures are stills and are counted as such.
        await gate.reply(() =>
          page.waitForFunction(
            () =>
              [...document.querySelectorAll('[data-ak-3d]')].every(
                (el) =>
                  !['static', 'loading'].includes(el.getAttribute('data-ak-3d-state') ?? 'static'),
              ),
            undefined,
            { timeout: remaining() },
          ),
        );
      }
    } catch (error) {
      if (expired || isTimeout(error)) {
        if (pageError !== undefined) throw new ExportError('scene-error', pageError);
        throw late(step);
      }
      throw new ExportError('load-failed', `the page did not load: ${firstLine(error)}`);
    }
    const probe = options.deck ? { states: [], renderer: '' } : await page.evaluate(probeScenes);
    const failed = probe.states.filter((state) => state !== 'ready');
    if (failed.length > 0) {
      const code = failed.includes('error') ? 'scene-error' : 'webgl-unavailable';
      throw new ExportError(
        code,
        `${failed.length} of ${probe.states.length} 3D scene(s) did not draw a live frame (${[...new Set(failed)].join(', ')}); the static plan is not exported as success`,
      );
    }
    let frames: ExportReceipt['frames'] = [];
    if (probe.states.length > 0) {
      step = 'freezing the 3D frames';
      const pinned = await page.evaluate(async () => {
        const api = (
          window as unknown as {
            akRender3d: { freeze(): { width: number; height: number }[] };
          }
        ).akRender3d;
        const pinned = api.freeze();
        await Promise.all(
          [...document.querySelectorAll<HTMLImageElement>('.ak-3d-frame')].map((img) =>
            img.decode(),
          ),
        );
        return pinned;
      });
      if (pinned.length !== probe.states.length) {
        throw new ExportError(
          'capture-failed',
          `froze ${pinned.length} of ${probe.states.length} 3D scene(s)`,
        );
      }
      const signals = await page.evaluate(measureFrameSignal);
      const blank = unsignalledFrames(signals);
      if (signals.length !== pinned.length || blank.length > 0) {
        throw new ExportError(
          'capture-failed',
          `${blank.length || pinned.length - signals.length} frozen 3D frame(s) carry no drawn pixels; a blank frame is not exported as success`,
        );
      }
      frames = pinned.map((size, index) => ({
        ...size,
        ...(signals[index] ?? { colors: 0, lit: 0 }),
      }));
    }
    step = 'settling the diagrams';
    await settleDiagrams(page);
    // A deck slide is fitted to its own frame, and holds nothing of a page's.
    if (!options.deck && needsStillFit(html)) {
      step = 'fitting tables and flows';
      // A sheet of paper is narrower than the window, so it is measured as one.
      if (options.format === 'pdf') {
        await page.setViewportSize({ width: PAPER_WIDTH, height: 900 });
        await page.emulateMedia({ media: 'print' });
      }
      await settleStillFit(page as unknown as FitPage);
    }
    step = 'capturing';
    let written: { bytes: number; tiles: number };
    let deck: ExportReceipt['deck'];
    const slides = { slides: 0, captured: 0 };
    const progress: BandProgress = { bands: 0, captured: 0, startedAt: Date.now() };
    try {
      if (options.deck) {
        const capture = {
          out: options.out,
          remaining,
          check: () => stopIfInterrupted(signals.interrupted),
          progress: slides,
        };
        const deckPage = page as unknown as DeckPage;
        let taken: DeckCaptured;
        if (options.format === 'png') taken = await captureDeckPng(deckPage, capture);
        else {
          const printed = await captureDeckPdf(deckPage, capture);
          writeAtomically(options.out, printed.pdf);
          taken = printed;
        }
        written = { bytes: taken.bytes, tiles: 1 };
        deck = { files: taken.files, slides: taken.slides, stills: taken.stills };
      } else if (options.format === 'png') {
        written = await capturePng(page, {
          out: options.out,
          scale: options.scale ?? 2,
          maxPixels: options.maxCapturePixels ?? MAX_CAPTURE_PIXELS,
          remaining,
          progress,
          interrupted: signals.interrupted,
        });
      } else {
        const bytes = await withDeadline(
          page.pdf({
            printBackground: true,
            format: 'A4',
            margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' },
          }),
          remaining(),
        );
        stopIfInterrupted(signals.interrupted);
        writeAtomically(options.out, bytes);
        written = { bytes: bytes.length, tiles: 1 };
      }
    } catch (error) {
      if (error instanceof ExportError) throw error;
      if (expired || isTimeout(error)) {
        if (options.deck) {
          const done =
            slides.slides === 0
              ? 'no slide was captured'
              : `${slides.captured} of ${slides.slides} slides were captured`;
          throw new ExportError(
            'timeout',
            `${late(step).message}; ${done}: raise --timeout (at most ${MAX_EXPORT_TIMEOUT_MS})`,
          );
        }
        if (options.format !== 'png') throw late(step);
        throw new ExportError(
          'timeout',
          pngTimeoutMessage(late(step).message, progress, started, Date.now()),
        );
      }
      throw new ExportError('capture-failed', firstLine(error));
    }
    return {
      format: options.format,
      out: options.out,
      bytes: written.bytes,
      ms: Date.now() - started,
      browser: { source: choice.source, path: choice.path, version: browser.version() },
      renderer: probe.renderer,
      quality: 'high',
      tiles: written.tiles,
      scenes: probe.states.length,
      frames,
      blockedRequests,
      missingAssets,
      ...(deck === undefined ? {} : { deck }),
    };
  } catch (error) {
    if (error instanceof ExportError) throw error;
    if (expired) throw late(step);
    throw new ExportError('capture-failed', firstLine(error));
  } finally {
    clearTimeout(watchdog);
    await close();
  }
}

/** The document size a full-page screenshot covers, measured as Playwright measures it. */
function fullPageSize(): { width: number; height: number } {
  const body = document.body;
  const root = document.documentElement;
  return {
    width: Math.max(
      body.scrollWidth,
      root.scrollWidth,
      body.offsetWidth,
      root.offsetWidth,
      body.clientWidth,
      root.clientWidth,
    ),
    height: Math.max(
      body.scrollHeight,
      root.scrollHeight,
      body.offsetHeight,
      root.offsetHeight,
      body.clientHeight,
      root.clientHeight,
    ),
  };
}

/** Smallest CSS step whose device size is a whole number of pixels at `scale`. */
export function bandUnit(scale: number): number | undefined {
  for (let unit = 1; unit <= 1000; unit += 1) {
    if (Math.abs(unit * scale - Math.round(unit * scale)) < 1e-9) return unit;
  }
  return undefined;
}

/**
 * Band height in CSS px for a page `cssWidth` wide at `scale`, at most
 * `maxPixels` device pixels per band and aligned to whole device rows.
 */
export function bandHeight(cssWidth: number, scale: number, maxPixels: number): number {
  const unit = bandUnit(scale);
  if (unit === undefined) {
    throw new ExportError(
      'invalid-input',
      `--scale ${scale} cannot split a tall page on whole device pixels; use a scale with at most three decimals, such as 1, 1.5 or 2`,
    );
  }
  const rows = Math.floor(maxPixels / Math.max(1, Math.round(cssWidth * scale)));
  return Math.max(unit, Math.floor(rows / scale / unit) * unit);
}

/** How far a banded capture got, so a timeout can say what budget it needs. */
export interface BandProgress {
  /** Bands the page needs; 0 until measured, 1 for a single capture. */
  bands: number;
  /** Bands stitched so far. */
  captured: number;
  /** When capturing started (ms since the epoch). */
  startedAt: number;
}

/**
 * The message of a PNG capture timeout. When some bands were stitched, it
 * projects the whole export from their pace and names the `--timeout` that
 * would cover it, rounded up with a quarter of headroom; past the limit it
 * names the other remedies only.
 */
export function pngTimeoutMessage(
  base: string,
  progress: BandProgress,
  exportStarted: number,
  now: number,
): string {
  const others = 'lower --scale or use --format pdf';
  if (progress.bands <= 1 || progress.captured === 0) {
    return `${base}; raise --timeout (at most ${MAX_EXPORT_TIMEOUT_MS}), ${others}`;
  }
  const perBand = (now - progress.startedAt) / progress.captured;
  const needed = progress.startedAt - exportStarted + perBand * progress.bands;
  const suggested = Math.ceil((needed * 1.25) / 10_000) * 10_000;
  const done = `the page is captured in ${progress.bands} bands and ${progress.captured} were done`;
  if (suggested > MAX_EXPORT_TIMEOUT_MS) {
    return `${base}; ${done}, so it needs about ${suggested}ms, past the ${MAX_EXPORT_TIMEOUT_MS}ms limit: ${others}`;
  }
  return `${base}; ${done}, so it needs about ${suggested}ms: pass --timeout ${suggested}, or ${others}`;
}

/** The part of a Playwright page a PNG capture needs. */
export type CapturePage = Pick<ExportPage, 'evaluate' | 'screenshot'>;

export interface PngCapture {
  out: string;
  scale: number;
  maxPixels: number;
  remaining: () => number;
  /** Updated as bands are stitched; read by the timeout message. */
  progress?: BandProgress;
  /** File calls of the stitcher; tests pass a writer that fails. */
  io?: StitchIo;
  /** Whether a signal has arrived; checked before anything is written. */
  interrupted?: () => boolean;
}

/** Ends the capture once a signal has arrived, so that nothing more is written. */
function stopIfInterrupted(interrupted: (() => boolean) | undefined): void {
  if (interrupted?.() === true) {
    throw new ExportError('capture-failed', 'the export was interrupted');
  }
}

/**
 * Captures the page as PNG into `out`. A page within `maxPixels` is one
 * full-page screenshot, byte for byte what it always was; a larger one is
 * captured band by band and stitched as a stream through a staged file.
 */
export async function capturePng(
  page: CapturePage,
  capture: PngCapture,
): Promise<{ bytes: number; tiles: number }> {
  const size = await page.evaluate(fullPageSize);
  stopIfInterrupted(capture.interrupted);
  const deviceWidth = Math.round(size.width * capture.scale);
  const deviceHeight = Math.round(size.height * capture.scale);
  const progress = capture.progress ?? { bands: 0, captured: 0, startedAt: Date.now() };
  if (deviceWidth * deviceHeight <= capture.maxPixels) {
    progress.bands = 1;
    const bytes = await page.screenshot({
      type: 'png',
      fullPage: true,
      timeout: capture.remaining(),
    });
    stopIfInterrupted(capture.interrupted);
    writeAtomically(capture.out, bytes);
    return { bytes: bytes.length, tiles: 1 };
  }
  const band = bandHeight(size.width, capture.scale, capture.maxPixels);
  progress.bands = Math.ceil(size.height / band);
  let staged: StagedOutput;
  try {
    staged = stageOutput(capture.out, '.partial');
  } catch (error) {
    throw new ExportError('write-failed', `could not write ${capture.out}: ${firstLine(error)}`);
  }
  const { partial } = staged;
  const shoot = (y: number): Promise<Buffer> => {
    const shot = page.screenshot({
      type: 'png',
      fullPage: true,
      timeout: capture.remaining(),
      clip: { x: 0, y, width: size.width, height: Math.min(band, size.height - y) },
    });
    // It can fail while the band before it is stitched, when nothing awaits it yet:
    // unhandled, that would end the process. The loop still gets the error.
    shot.catch(() => undefined);
    return shot;
  };
  let stitcher: PngStitcher | undefined;
  let tiles = 0;
  // The browser captures the next band while this one is stitched: two bands at most in flight.
  let next: Promise<Buffer> | undefined = shoot(0);
  try {
    for (let y = 0; next !== undefined; y += band) {
      const shot = await next;
      // Its file is already removed; filling it again would bring it back.
      stopIfInterrupted(capture.interrupted);
      next = y + band < size.height ? shoot(y + band) : undefined;
      const tile = readPngTile(shot);
      stitcher ??= new PngStitcher(partial, tile.width, capture.io);
      await stitcher.add(tile);
      tiles += 1;
      progress.captured = tiles;
    }
    if (stitcher === undefined) throw new Error('the page has no height to capture');
    await stitcher.finish();
    const bytes = staged.commit();
    staged.discard();
    return { bytes, tiles };
  } catch (error) {
    stitcher?.abort();
    staged.discard();
    if ((error as NodeJS.ErrnoException).syscall !== undefined) {
      throw new ExportError('write-failed', `could not write ${capture.out}: ${firstLine(error)}`);
    }
    throw error;
  }
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
      ms,
    );
  });
  return Promise.race([work, expiry]).finally(() => clearTimeout(timer));
}

/** How long past its budget an export waits for a reply that is already due. */
const REPLY_GRACE_MS = 2_000;

/**
 * Holds the close of a spent budget back while a call that replies with a browser
 * object (a page, a response, a handle) is due. Playwright binds such a reply in
 * its own message loop: once the close has dropped the object, binding it throws
 * outside any promise, and the call never settles. `stopIfSpent` throws when the
 * budget is gone, so no such call starts or returns after that.
 */
export function replyGate(remaining: () => number, stopIfSpent: () => void) {
  let due: Promise<unknown> = Promise.resolve();
  return {
    async reply<T>(call: () => Promise<T>): Promise<T> {
      stopIfSpent();
      const work = withDeadline(call(), remaining() + REPLY_GRACE_MS);
      due = work.catch(() => undefined);
      const value = await work;
      stopIfSpent();
      return value;
    },
    afterReply(close: () => void): void {
      void due.then(() => close());
    },
  };
}

/** Write through a staged sibling so a reader never sees half a file. */
function writeAtomically(out: string, bytes: Buffer): void {
  try {
    writeWhole(out, bytes, '.partial');
  } catch (error) {
    throw new ExportError('write-failed', `could not write ${out}: ${firstLine(error)}`);
  }
}
/** The part of a Playwright page `settleDiagrams` needs. */
export interface SettlePage {
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
}

/**
 * Settles every diagram on `page` for a static capture. Diagram motion is
 * already still under reduced motion; `window.akRenderDiagram.freeze()` also
 * stops a running preset, ends any viewer selection (a deep link selects on
 * load) and clears a sequence step, so the drawing is captured the same
 * whatever motion the page names or state it was left in. A page without a
 * diagram has no hook, and this does nothing.
 */
export async function settleDiagrams(page: SettlePage): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { akRenderDiagram?: { freeze(): boolean } }).akRenderDiagram?.freeze();
  });
}

export interface DoctorReport {
  candidates: BrowserCandidate[];
  driver: boolean;
  chosen?: BrowserCandidate;
  version?: string;
  webgl2: boolean;
  renderer: string;
  problem?: string;
}

/** Which browser export would use, and whether it can draw WebGL 2. */
export async function exportDoctor(
  explicit?: string,
  timeoutMs = DEFAULT_EXPORT_TIMEOUT_MS,
): Promise<DoctorReport> {
  const candidates = await browserCandidates(explicit);
  const driver = await driverAvailable();
  let chosen: BrowserCandidate;
  try {
    chosen = await pickBrowser(explicit);
  } catch (error) {
    return { candidates, driver, webgl2: false, renderer: '', problem: (error as Error).message };
  }
  if (!driver) {
    return { candidates, driver, chosen, webgl2: false, renderer: '', problem: DRIVER_MISSING };
  }
  try {
    const launched = await launchDiscovered(
      chosen,
      async (path) =>
        (await launchPlaywrightChromium(
          path,
          timeoutMs,
          EXPORT_ARGS,
        )) as unknown as ExportBrowser & {
          version(): string;
        },
    );
    const { browser } = launched;
    chosen = launched.choice ?? chosen;
    try {
      const page = await browser.newPage({});
      const probe = await page.evaluate(probeScenes);
      return {
        candidates,
        driver,
        chosen,
        version: browser.version(),
        webgl2: probe.renderer !== '',
        renderer: probe.renderer,
        ...(probe.renderer === '' ? { problem: 'the browser started but has no WebGL 2' } : {}),
      };
    } finally {
      await browser.close().catch(() => undefined);
    }
  } catch (error) {
    return {
      candidates,
      driver,
      chosen,
      webgl2: false,
      renderer: '',
      problem: String(error).split('\n')[0] ?? 'launch failed',
    };
  }
}
