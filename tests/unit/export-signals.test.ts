import { closeSync, mkdtempSync, readdirSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { CapturePage } from '../../src/export/page-export.js';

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

const { capturePng, exportPage } = await import('../../src/export/page-export.js');
const { stageOutput } = await import('../../src/write-whole.js');
const { guardSignals } = await import('../../src/export/signal-guard.js');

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

describe('a host program that listens once', () => {
  it.each(SIGNALS)('%s is left to the host, which is not killed', async (signal) => {
    const others = process.listeners(signal);
    process.removeAllListeners(signal);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const heard: string[] = [];
    process.once(signal, () => heard.push(signal));
    try {
      const running = exportPage({
        html: '<!doctype html><title>t</title>',
        format: 'png',
        out: join(dir, 'hosted.png'),
        executablePath: process.execPath,
        timeoutMs: 4_000,
      }).catch((error: unknown) => error);
      await vi.waitFor(() => expect(browser.abandon).toBeDefined());
      process.emit(signal, signal);
      const error = await running;
      expect((error as Error).message).toBe(`the export was interrupted by ${signal}`);
      expect(heard).toEqual([signal]);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      process.removeAllListeners(signal);
      kill.mockRestore();
      for (const listener of others) process.on(signal, listener);
    }
  });

  it("a staged file's own listener is not taken for a host's", async () => {
    const others = process.listeners('SIGTERM');
    process.removeAllListeners('SIGTERM');
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    let staged: ReturnType<typeof stageOutput> | undefined;
    try {
      const running = exportPage({
        html: '<!doctype html><title>t</title>',
        format: 'png',
        out: join(dir, 'own.png'),
        executablePath: process.execPath,
        timeoutMs: 4_000,
      }).catch((error: unknown) => error);
      await vi.waitFor(() => expect(browser.abandon).toBeDefined());
      staged = stageOutput(join(dir, 'staged.bin'), '.partial');
      process.emit('SIGTERM', 'SIGTERM');
      await running;
      expect(kill.mock.calls).toEqual([[process.pid, 'SIGTERM']]);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      staged?.discard();
      await new Promise((resolve) => setImmediate(resolve));
      kill.mockRestore();
      for (const listener of others) process.on('SIGTERM', listener);
    }
  });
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

describe('a staged file in a host program that listens once', () => {
  it.each(SIGNALS)('%s removes it and leaves the signal to the host', async (signal) => {
    const others = process.listeners(signal);
    process.removeAllListeners(signal);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const heard: string[] = [];
    process.once(signal, () => heard.push(signal));
    const staged = stageOutput(join(dir, 'hosted.bin'), '.partial');
    try {
      process.emit(signal, signal);
      expect(readdirSync(dir)).toEqual([]);
      expect(heard).toEqual([signal]);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      staged.discard();
      await new Promise((resolve) => setImmediate(resolve));
      process.removeAllListeners(signal);
      kill.mockRestore();
      for (const listener of others) process.on(signal, listener);
    }
  });
});

describe('many exports and staged files at once', () => {
  it('share one listener for each signal', async () => {
    const before = SIGNALS.map((signal) => process.listenerCount(signal));
    const guards = Array.from({ length: 12 }, () => guardSignals());
    const staged = Array.from({ length: 12 }, (_, i) =>
      stageOutput(join(dir, `${i}.bin`), '.partial'),
    );
    const during = SIGNALS.map((signal) => process.listenerCount(signal));
    for (const file of staged) file.discard();
    for (const guard of guards) await guard.end();
    await new Promise((resolve) => setImmediate(resolve));
    expect(during).toEqual(before.map((count) => count + 1));
    expect(SIGNALS.map((signal) => process.listenerCount(signal))).toEqual(before);
  });
});

describe('cleanup that outlasts its deadline', () => {
  async function outlast(hostListens: boolean) {
    const others = process.listeners('SIGTERM');
    process.removeAllListeners('SIGTERM');
    const host = () => undefined;
    if (hostListens) process.on('SIGTERM', host);
    const partials: string[] = [];
    const exits: { status: unknown; left: string[] }[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(((status: unknown) => {
      exits.push({ status, left: readdirSync(dir) });
    }) as typeof process.exit);
    const guard = guardSignals();
    guard.onSignal(() => new Promise(() => undefined));
    const staged = stageOutput(join(dir, 'slow.bin'), '.partial');
    partials.push(staged.partial);
    try {
      process.emit('SIGTERM', 'SIGTERM');
      // Written again by work that was in flight when the signal came.
      writeFileSync(staged.partial, 'late');
      vi.advanceTimersByTime(5_000);
      return { exits, left: readdirSync(dir), partials };
    } finally {
      vi.useRealTimers();
      staged.discard();
      process.removeAllListeners('SIGTERM');
      await guard.end().catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));
      vi.restoreAllMocks();
      for (const listener of others) process.on('SIGTERM', listener);
    }
  }

  it('removes the staged files before it exits', async () => {
    const { exits } = await outlast(false);
    expect(exits).toEqual([{ status: 143, left: [] }]);
  });

  it('removes them and does not exit a host that listens', async () => {
    const { exits, left } = await outlast(true);
    expect(exits).toEqual([]);
    expect(left).toEqual([]);
  });
});

describe('a band that resolves after the signal', () => {
  it.each([0, 300])('at row %i: nothing more is written for it', async (row) => {
    const others = process.listeners('SIGTERM');
    process.removeAllListeners('SIGTERM');
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const guard = guardSignals();
    let signalled = false;
    let lateWrites = 0;
    const tile = bandPng(40, 30);
    try {
      const error = await capturePng(
        {
          evaluate: (async () => ({ width: 40, height: 1200 })) as CapturePage['evaluate'],
          async screenshot(options) {
            if (options.clip?.y === row) {
              // Once the bands before it are stitched.
              await new Promise((resolve) => setTimeout(resolve, 100));
              signalled = true;
              process.emit('SIGTERM', 'SIGTERM');
            }
            return tile;
          },
        },
        {
          out: join(dir, 'late.png'),
          scale: 1,
          maxPixels: 40 * 300,
          remaining: () => 10_000,
          interrupted: guard.interrupted,
          io: {
            write: (fd, data, offset = 0, length = data.length, position) => {
              if (signalled) lateWrites += 1;
              return writeSync(fd, data, offset, length, position ?? null);
            },
            close: closeSync,
          },
        },
      ).catch((caught: unknown) => caught);
      expect((error as Error).message).toBe('the export was interrupted');
      expect(lateWrites).toBe(0);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      await guard.end().catch(() => undefined);
      vi.restoreAllMocks();
      for (const listener of others) process.on('SIGTERM', listener);
    }
  });
});

/** A blank RGBA PNG. */
function bandPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 4 + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
