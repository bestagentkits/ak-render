import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeckDocument } from '../../src/deck/types.js';
import { exportPage } from '../../src/export/page-export.js';
import { exportVideo } from '../../src/export/video-export.js';

/**
 * A call that replies with a browser object (a page, a response, a handle) must
 * not be left pending across the close: Playwright throws such a late reply from
 * its own message loop, outside any promise, and never settles the call. The
 * browser here is a stand-in that takes as long as each test says.
 */

type Call = 'newPage' | 'goto' | 'waitForFunction';

const browser = vi.hoisted(() => ({
  /** How long each call takes to reply; `Infinity` is a call that never does. */
  takes: {} as Partial<Record<string, number>>,
  /** Whether a call gives up at the timeout it is given, as Playwright does. */
  keepsTimeouts: true,
  asked: [] as string[],
  due: new Set<string>(),
  closedWhileDue: [] as string[],
  closed: 0,
}));

function reply(call: Call, value: unknown, timeout?: number): Promise<unknown> {
  browser.asked.push(call);
  browser.due.add(call);
  const takes = browser.takes[call] ?? 0;
  const limit = browser.keepsTimeouts ? (timeout ?? Number.POSITIVE_INFINITY) : takes;
  const ms = Math.min(takes, limit);
  return new Promise((resolve, reject) => {
    if (!Number.isFinite(ms)) return;
    setTimeout(() => {
      browser.due.delete(call);
      if (takes <= limit) resolve(value);
      else reject(Object.assign(new Error('Timeout exceeded'), { name: 'TimeoutError' }));
    }, ms);
  });
}

const page = {
  on: () => undefined,
  route: async () => undefined,
  addInitScript: async () => undefined,
  goto: (_url: string, options: { timeout: number }) => reply('goto', null, options.timeout),
  waitForFunction: (_fn: unknown, _arg: unknown, options: { timeout: number }) =>
    reply('waitForFunction', null, options.timeout),
  evaluate: async () => ({ states: [], renderer: '' }),
  screenshot: async () => Buffer.alloc(0),
  pdf: async () => Buffer.alloc(0),
};

vi.mock('../../src/audit/browser-discovery.js', async (original) => ({
  ...(await original<object>()),
  findBrowser: async () => ({ source: 'flag', path: 'stand-in', exists: true }),
}));

vi.mock('../../src/audit/ui-audit-browser.js', async (original) => ({
  ...(await original<object>()),
  launchPlaywrightChromium: async () => ({
    version: () => 'stand-in',
    newPage: () => reply('newPage', page),
    close: async () => {
      browser.closed += 1;
      browser.closedWhileDue.push(...browser.due);
    },
  }),
}));

// A video needs ffmpeg and a timed deck before it reaches the browser.
vi.mock('../../src/export/video-media.js', async (original) => ({
  ...(await original<object>()),
  findFfmpeg: async () => ({ path: 'stand-in', version: '0' }),
  requireEncoders: () => undefined,
}));
vi.mock('../../src/deck/video/schedule.js', async (original) => ({
  ...(await original<object>()),
  videoSchedule: () => ({ schedule: { frames: 0, fps: 30, slides: [], notes: [] } }),
}));

const dir = mkdtempSync(join(tmpdir(), 'ak-render-budget-close-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ended = (work: Promise<unknown>) =>
  work.then(
    () => 'exported',
    (error: { code: string; message: string }) => `${error.code}: ${error.message}`,
  );

const run = (timeoutMs: number) =>
  ended(
    exportPage({
      html: '<!doctype html><html></html>',
      format: 'pdf',
      out: join(dir, 'late.pdf'),
      timeoutMs,
    }),
  );

const film = (timeoutMs: number) =>
  ended(
    exportVideo({
      html: '<!doctype html><html></html>',
      deck: { slides: [] } as unknown as DeckDocument,
      format: 'mp4',
      out: join(dir, 'late.mp4'),
      timeoutMs,
    }),
  );

beforeEach(() => {
  browser.takes = {};
  browser.keepsTimeouts = true;
  browser.asked = [];
  browser.due.clear();
  browser.closedWhileDue = [];
  browser.closed = 0;
});

describe('an export that runs out of budget', () => {
  const slow: [Call, string][] = [
    ['newPage', 'loading the page'],
    ['goto', 'loading the page'],
    ['waitForFunction', 'loading fonts'],
  ];
  for (const [call, step] of slow) {
    it(`closes the browser only once ${call} has replied`, async () => {
      browser.takes[call] = 300;
      expect(await run(60)).toBe(`timeout: ${step} did not finish within the 60ms budget`);
      expect(browser.closedWhileDue).toEqual([]);
      expect(browser.closed).toBe(1);
    });
  }

  it('asks for no further object once the budget is gone', async () => {
    // A reply that is late but not lost, as when the machine is busy.
    browser.keepsTimeouts = false;
    browser.takes.goto = 200;
    expect(await run(60)).toBe('timeout: loading the page did not finish within the 60ms budget');
    expect(browser.asked).toEqual(['newPage', 'goto']);
    expect(browser.closedWhileDue).toEqual([]);
  });

  for (const call of ['newPage', 'goto', 'waitForFunction'] as const) {
    it(`still ends when ${call} never replies`, async () => {
      browser.keepsTimeouts = false;
      browser.takes[call] = Number.POSITIVE_INFINITY;
      expect(await run(60)).toMatch(/^timeout: /u);
      expect(browser.closed).toBe(1);
    });
  }
});

describe('a video export that runs out of budget', () => {
  for (const call of ['newPage', 'goto'] as const) {
    it(`closes the browser only once ${call} has replied`, async () => {
      browser.keepsTimeouts = false;
      browser.takes[call] = 300;
      expect(await film(60)).toMatch(/^timeout: the video was not finished within 60ms/u);
      expect(browser.closedWhileDue).toEqual([]);
      expect(browser.closed).toBe(1);
    });
  }
});
