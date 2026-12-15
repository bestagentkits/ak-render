/**
 * The publication `audit-ui` preset on Browser Run (Browser Rendering).
 *
 * The audit core (`src/audit/ui-audit-browser.ts`) drives a Playwright-shaped
 * `BrowserLike`. This module is that shape over `@cloudflare/puppeteer`, so the
 * Worker runs the exact checks, budget and findings the local CLI runs; only
 * the browser underneath differs. Playwright never enters the Worker bundle.
 *
 * Isolation matches the local audit:
 *
 *   - every request a page makes goes through request interception, where the
 *     core's handler serves the inline page and aborts everything else, so
 *     assets come only from the page itself (the Worker has no `baseDir`);
 *   - `data:` URLs and memory-cache hits never reach the network and cannot be
 *     intercepted, exactly as Playwright's `route` never sees them;
 *   - the session is acquired with guardrails that deny all outbound traffic,
 *     the stand-in for the offline Chromium flags a hosted browser cannot take,
 *     so a resource hint (preconnect, DNS prefetch) cannot reach the network
 *     either.
 *
 * Evidence screenshots need a filesystem, so the remote audit never asks for
 * them and this driver refuses one.
 */

import puppeteer from '@cloudflare/puppeteer';
import type { BrowserLauncher, BrowserLike, RouteLike } from '../../../src/audit/ui-audit-browser.js';
import type { BrowserRun } from './bindings.js';

/** Deny every outbound connection; an invalid policy fails closed upstream. */
export const AUDIT_SESSION_GUARDRAILS = { allowedDomains: [] as string[] } as const;

/** A Browser Run binding with the endpoint puppeteer acquires sessions through. */
export type BrowserRenderingBinding = BrowserRun & Required<Pick<BrowserRun, 'fetch'>>;

/** Whether `binding` can run the publication audit. */
export function canRunPublicationAudit(
  binding: BrowserRun | undefined,
): binding is BrowserRenderingBinding {
  return typeof binding?.fetch === 'function';
}

/** The subset of a puppeteer request the driver uses. */
export interface PuppeteerRequestLike {
  url(): string;
  canBeIntercepted?(): boolean;
  respond(response: { status: number; contentType?: string; body: string | Uint8Array }): Promise<void>;
  abort(errorCode?: string): Promise<void>;
}

/** The subset of a puppeteer page the driver uses. */
export interface PuppeteerPageLike {
  setRequestInterception(enabled: boolean): Promise<void>;
  setJavaScriptEnabled(enabled: boolean): Promise<void>;
  setBypassServiceWorker(bypass: boolean): Promise<void>;
  setViewport(viewport: { width: number; height: number; deviceScaleFactor: number }): Promise<void>;
  emulateMediaType(type?: string): Promise<void>;
  emulateMediaFeatures(features?: { name: string; value: string }[]): Promise<void>;
  emulateTimezone(timezoneId?: string): Promise<void>;
  createCDPSession(): Promise<{ send(method: string, params?: object): Promise<unknown> }>;
  on(event: string, listener: (value: never) => void): unknown;
  goto(url: string, options: { waitUntil: 'load'; timeout: number }): Promise<unknown>;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
}

export interface PuppeteerContextLike {
  newPage(): Promise<PuppeteerPageLike>;
  close(): Promise<void>;
}

export interface PuppeteerBrowserLike {
  createBrowserContext(): Promise<PuppeteerContextLike>;
  close(): Promise<void>;
}

type RouteHandler = (route: RouteLike) => Promise<void>;

/** What the core asks of a context (Playwright's option names). */
interface ContextOptions {
  viewport?: { width: number; height: number };
  javaScriptEnabled?: boolean;
  colorScheme?: string;
  reducedMotion?: string;
  deviceScaleFactor?: number;
  locale?: string;
  timezoneId?: string;
}

function routeOf(request: PuppeteerRequestLike): RouteLike {
  return {
    request: () => ({ url: () => request.url() }),
    fulfill: ({ status, contentType, body }) =>
      request.respond({
        status,
        ...(contentType === undefined ? {} : { contentType }),
        body: typeof body === 'string' ? body : new Uint8Array(body),
      }),
    abort: (code) => request.abort(code ?? 'failed'),
  };
}

function interceptable(request: PuppeteerRequestLike): boolean {
  if (typeof request.canBeIntercepted === 'function') return request.canBeIntercepted();
  return !request.url().startsWith('data:');
}

async function preparePage(
  page: PuppeteerPageLike,
  options: ContextOptions,
  routes: RouteHandler[],
): Promise<void> {
  const viewport = options.viewport ?? { width: 375, height: 812 };
  await page.setViewport({ ...viewport, deviceScaleFactor: options.deviceScaleFactor ?? 1 });
  await page.setJavaScriptEnabled(options.javaScriptEnabled !== false);
  await page.setBypassServiceWorker(true);
  await page.emulateMediaFeatures([
    { name: 'prefers-color-scheme', value: options.colorScheme ?? 'light' },
    { name: 'prefers-reduced-motion', value: options.reducedMotion ?? 'no-preference' },
  ]);
  if (options.timezoneId !== undefined) await page.emulateTimezone(options.timezoneId);
  if (options.locale !== undefined) {
    const session = await page.createCDPSession();
    await session.send('Emulation.setLocaleOverride', { locale: options.locale });
  }
  await page.setRequestInterception(true);
  page.on('request', (request: PuppeteerRequestLike) => {
    if (!interceptable(request)) return;
    const route = routeOf(request);
    // Every intercepted request must be answered or it hangs; with no handler
    // registered there is nothing to serve, so it is refused.
    const handler = routes[0];
    void (handler === undefined ? route.abort('blockedbyclient') : handler(route)).catch(
      () => undefined,
    );
  });
}

/** A puppeteer browser in the shape the audit core drives. */
export function adaptPuppeteerBrowser(browser: PuppeteerBrowserLike): BrowserLike {
  return {
    close: () => browser.close(),
    newContext: async (raw) => {
      const options = raw as ContextOptions;
      const context = await browser.createBrowserContext();
      const routes: RouteHandler[] = [];
      return {
        // The core routes every URL ('**/*') through one handler.
        route: async (_url, handler) => {
          routes.push(handler);
        },
        close: () => context.close(),
        newPage: async () => {
          const page = await context.newPage();
          await preparePage(page, options, routes);
          return {
            on: (event: string, listener: (value: never) => void) => {
              page.on(event, listener);
            },
            goto: (url, goto) => page.goto(url, { waitUntil: 'load', timeout: goto.timeout }),
            emulateMedia: async (media) => {
              await page.emulateMediaType(String(media.media ?? 'screen'));
              await page.emulateMediaFeatures([
                { name: 'prefers-color-scheme', value: String(media.colorScheme ?? 'light') },
                {
                  name: 'prefers-reduced-motion',
                  value: String(media.reducedMotion ?? 'no-preference'),
                },
              ]);
            },
            setViewportSize: (size) =>
              page.setViewport({ ...size, deviceScaleFactor: options.deviceScaleFactor ?? 1 }),
            evaluate: (fn, arg) => page.evaluate(fn, arg),
            screenshot: async () => {
              throw new Error('evidence screenshots need the local CLI');
            },
          };
        },
      };
    },
  };
}

type PuppeteerLaunch = (
  binding: BrowserRenderingBinding,
  options: { guardrails: typeof AUDIT_SESSION_GUARDRAILS },
) => Promise<unknown>;

/**
 * A launcher for `auditUi({ launch })` that acquires one Browser Run session
 * per audit, with every outbound connection denied. `launch` is injectable so
 * a test can stand a local browser in for the platform.
 */
export function browserRenderingLauncher(
  binding: BrowserRenderingBinding,
  launch: PuppeteerLaunch = puppeteer.launch as unknown as PuppeteerLaunch,
): BrowserLauncher {
  return async () =>
    adaptPuppeteerBrowser(
      (await launch(binding, { guardrails: AUDIT_SESSION_GUARDRAILS })) as PuppeteerBrowserLike,
    );
}
