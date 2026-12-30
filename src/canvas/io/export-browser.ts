/**
 * The offline Chromium a picture or a PDF of a frame is drawn in. It reaches no
 * network and no file, and it is closed on every way out, a cancel included.
 */

import { launchDiscovered } from '../../audit/browser-launch.js';
import { OFFLINE_CHROMIUM_ARGS } from '../../audit/ui-audit-browser.js';
import { ExportError } from '../../export/export-errors.js';
import { pickBrowser } from '../../export/page-export.js';
import type { UsedFace } from './export-frame.js';
import { ExportRefusal } from './export-frame.js';

export interface DrawPage {
  route(url: string, handler: (route: { abort(): Promise<void> }) => Promise<void>): Promise<void>;
  setContent(html: string, options: { waitUntil: 'load'; timeout: number }): Promise<void>;
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  screenshot(options: {
    type: 'png' | 'jpeg';
    quality?: number;
    fullPage: boolean;
    timeout: number;
    clip?: { x: number; y: number; width: number; height: number };
  }): Promise<Buffer>;
  pdf(options: Record<string, unknown>): Promise<Buffer>;
}

interface Browser {
  newPage(options: Record<string, unknown>): Promise<DrawPage>;
  close(): Promise<void>;
}

interface Driver {
  launch(options: Record<string, unknown>): Promise<Browser>;
}

export interface DrawOptions {
  html: string;
  faces: readonly UsedFace[];
  viewport: { width: number; height: number };
  scale: number;
  executablePath?: string | undefined;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  /** What to do about a timeout; `raise --timeout or lower --scale` when left out. */
  remedy?: string;
}

async function driver(): Promise<Driver> {
  for (const specifier of ['playwright-core', 'playwright', '@playwright/test']) {
    try {
      const loaded = (await import(specifier)) as { chromium?: Driver };
      if (loaded.chromium !== undefined) return loaded.chromium;
    } catch {
      // Not installed; try the next package.
    }
  }
  throw new ExportRefusal(
    'DRIVER_UNAVAILABLE',
    'no Playwright driver; install playwright-core (npm i playwright-core). It downloads no browser.',
  );
}

/** The document a picture or a PDF page is taken of: the SVG and nothing else. */
export function captureHtml(svg: string, width: number, height: number): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Design frame</title><style>html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden}svg{display:block}</style></head><body>${svg}</body></html>`;
}

/** Ask for every face the frame is set in; a fallback font is never captured. */
async function loadFaces(page: DrawPage, faces: readonly UsedFace[]): Promise<void> {
  const failed = await page.evaluate(
    async (wanted: UsedFace[]) => {
      const failed: string[] = [];
      for (const { family, weight, italic, text } of wanted) {
        const font = `${italic ? 'italic ' : ''}${weight} 16px "${family.replace(/[\\"]/g, '\\$&')}"`;
        try {
          const found = await document.fonts.load(font, text);
          if (found.length === 0 || found.some((face) => face.status !== 'loaded'))
            failed.push(family);
        } catch {
          failed.push(family);
        }
      }
      return failed;
    },
    [...faces],
  );
  if (failed.length > 0)
    throw new ExportRefusal(
      'FONT_NOT_LOADED',
      `the browser could not load the font ${[...new Set(failed)].map((f) => JSON.stringify(f)).join(', ')}; replace that font file and export again`,
    );
}

const cancelled = () =>
  new ExportRefusal('CANCELLED', 'the export was cancelled; nothing was written');

/**
 * Open the document with its fonts loaded and give it to `draw`. The browser is
 * closed when this returns, when the time is up and when the signal aborts.
 */
export async function withDrawnPage<T>(
  options: DrawOptions,
  draw: (page: DrawPage, remaining: () => number) => Promise<T>,
): Promise<T> {
  const { signal, timeoutMs } = options;
  if (signal?.aborted) throw cancelled();
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  const late = () =>
    new ExportRefusal(
      'TIMEOUT',
      `the export did not finish within ${timeoutMs} ms; ${options.remedy ?? 'raise --timeout or lower --scale'}`,
    );
  let choice: Awaited<ReturnType<typeof pickBrowser>>;
  let chromium: Driver;
  try {
    choice = await pickBrowser(options.executablePath);
    chromium = await driver();
  } catch (error) {
    if (error instanceof ExportError) throw new ExportRefusal('BROWSER_UNAVAILABLE', error.message);
    throw error;
  }
  let browser: Browser;
  try {
    ({ browser } = await launchDiscovered(
      choice,
      (executablePath) =>
        chromium.launch({
          headless: true,
          ...(executablePath === undefined ? {} : { executablePath }),
          // A PDF names the user agent as its creator, which should not tell the machine.
          args: [...OFFLINE_CHROMIUM_ARGS, '--user-agent=ak-render'],
          timeout: remaining(),
          // Signals are the command's to handle, so it can remove what it staged.
          handleSIGINT: false,
          handleSIGTERM: false,
          handleSIGHUP: false,
        }),
      () => !signal?.aborted && Date.now() < deadline,
    ));
  } catch (error) {
    if (signal?.aborted) throw cancelled();
    if (Date.now() >= deadline) throw late();
    throw new ExportRefusal(
      'BROWSER_UNAVAILABLE',
      `${choice.path} did not start: ${(error as Error).message.split('\n')[0]}; name a Chromium with --chromium`,
    );
  }
  // Only the first Playwright close waits for the browser process to exit.
  // A second call can resolve as soon as its transport disconnects.
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= browser.close().catch(() => undefined);
    return closing;
  };
  const watchdog = setTimeout(close, remaining());
  signal?.addEventListener('abort', close);
  try {
    if (signal?.aborted) throw cancelled();
    const page = await browser.newPage({
      viewport: options.viewport,
      deviceScaleFactor: options.scale,
      reducedMotion: 'reduce',
      colorScheme: 'light',
      serviceWorkers: 'block',
      acceptDownloads: false,
      locale: 'en-US',
      timezoneId: 'UTC',
    });
    // The document holds everything it shows.
    await page.route('**/*', (route) => route.abort());
    await page.setContent(options.html, { waitUntil: 'load', timeout: remaining() });
    await loadFaces(page, options.faces);
    const result = await draw(page, remaining);
    if (signal?.aborted) throw cancelled();
    return result;
  } catch (error) {
    if (signal?.aborted) throw cancelled();
    if (Date.now() >= deadline) throw late();
    if (error instanceof ExportRefusal) throw error;
    throw new ExportRefusal(
      'CAPTURE_FAILED',
      `the frame could not be drawn: ${(error as Error).message.split('\n')[0]}`,
    );
  } finally {
    clearTimeout(watchdog);
    signal?.removeEventListener('abort', close);
    await close();
  }
}
