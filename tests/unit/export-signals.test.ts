import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const browser = vi.hoisted(() => ({
  launches: [] as unknown[][],
  closed: 0,
  /** Rejects the screenshot or navigation in flight, as a closing browser does. */
  abandon: undefined as ((error: Error) => void) | undefined,
}));

vi.mock('../../src/audit/ui-audit-browser.js', async (actual) => ({
  ...(await actual<typeof import('../../src/audit/ui-audit-browser.js')>()),
  launchPlaywrightChromium: async (...args: unknown[]) => {
    browser.launches.push(args);
    return {
      version: () => '0',
      close: async () => {
        browser.closed += 1;
        browser.abandon?.(new Error('Target page, context or browser has been closed'));
        browser.abandon = undefined;
      },
      newPage: async () => ({
        on: () => undefined,
        route: async () => undefined,
        goto: () =>
          new Promise((_, reject) => {
            browser.abandon = reject;
          }),
      }),
    };
  },
}));

const { exportPage } = await import('../../src/export/page-export.js');
const { stageOutput } = await import('../../src/write-whole.js');

const dir = mkdtempSync(join(tmpdir(), 'ak-render-export-signals-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

describe('a signal during browser work', () => {
  it.each(SIGNALS)(
    '%s closes the browser, then ends the process by that signal',
    async (signal) => {
      browser.launches.length = 0;
      browser.closed = 0;
      // Only the export's own listeners decide what happens, and nothing is killed.
      const others = process.listeners(signal);
      process.removeAllListeners(signal);
      const killed: unknown[] = [];
      const kill = vi.spyOn(process, 'kill').mockImplementation((pid, sent) => {
        killed.push([pid, sent, browser.closed > 0, process.listenerCount(signal)]);
        return true;
      });
      try {
        const running = exportPage({
          html: '<!doctype html><title>t</title>',
          format: 'png',
          out: join(dir, `${signal}.png`),
          executablePath: process.execPath,
          timeoutMs: 4_000,
        }).catch((error: unknown) => error);
        await vi.waitFor(() => expect(browser.abandon).toBeDefined());
        process.emit(signal, signal);
        const error = await running;
        // Reached only because the kill is stubbed: the message names the signal.
        expect((error as Error).message).toBe(`the export was interrupted by ${signal}`);
        expect(killed).toEqual([[process.pid, signal, true, 0]]);
        // Playwright's own handlers would exit 130 or report a failed export.
        expect(browser.launches[0]?.[3]).toEqual({ handleSignals: false });
        expect(readdirSync(dir)).toEqual([]);
      } finally {
        kill.mockRestore();
        for (const listener of others) process.on(signal, listener);
      }
    },
  );
});

describe('a signal while a file is staged', () => {
  it.each(SIGNALS)(
    '%s removes it and, with no other listener, ends the process',
    async (signal) => {
      const others = process.listeners(signal);
      process.removeAllListeners(signal);
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
      const staged = stageOutput(join(dir, 'staged.bin'), '.partial');
      try {
        process.emit(signal, signal);
        expect(readdirSync(dir)).toEqual([]);
        expect(kill.mock.calls).toEqual([[process.pid, signal]]);
      } finally {
        staged.discard();
        await new Promise((resolve) => setImmediate(resolve));
        kill.mockRestore();
        for (const listener of others) process.on(signal, listener);
      }
    },
  );
});
