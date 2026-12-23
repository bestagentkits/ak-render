/**
 * Headless Chromium with every request intercepted: files under out/ are served
 * from a fake origin, anything else is aborted and recorded, so a mandatory
 * network dependency shows up as an entry rather than a silent download.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { chromium } from 'playwright-core';

export const ORIGIN = 'https://spike.local';
const TYPES = { js: 'text/javascript', wasm: 'application/wasm' };

export async function open(entry) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium',
    args: ['--enable-precise-memory-info', '--enable-unsafe-swiftshader'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const requests = [];
  const logs = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const name = basename(url.pathname) || 'index.html';
    const own = url.origin === ORIGIN;
    if (own && name === 'index.html')
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8"><body style="margin:0"><script type="module" src="/${entry}"></script>`,
      });
    const file = join('out', name);
    const local = own && existsSync(file);
    requests.push({
      url: own ? url.pathname : url.href,
      served: local,
      bytes: local ? statSync(file).size : 0,
    });
    if (!local) return route.abort();
    const contentType = TYPES[name.split('.').pop()] ?? 'application/octet-stream';
    return route.fulfill({ contentType, body: readFileSync(file) });
  });
  const page = await context.newPage();
  page.on('console', (m) => logs.push(`${m.type()}: ${m.text().slice(0, 300)}`));
  page.on('pageerror', (e) => logs.push(`pageerror: ${String(e).slice(0, 300)}`));
  await page.goto(`${ORIGIN}/index.html`);
  return { browser, page, requests, logs };
}

/** `promise`, or an error after `ms`, so a hung step is reported instead of waited on. */
export const within = (ms, promise) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`hung after ${ms}ms`)), ms)),
  ]);
