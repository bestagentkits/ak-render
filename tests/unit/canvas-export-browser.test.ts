import { expect, it, vi } from 'vitest';
import { withDrawnPage } from '../../src/canvas/io/export-browser.js';

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock('playwright-core', () => ({ chromium: { launch } }));
vi.mock('../../src/export/page-export.js', () => ({
  pickBrowser: async () => ({ path: 'test-browser' }),
}));

it('waits for the process close started by abort, even when the page already disconnected', async () => {
  const controller = new AbortController();
  let exited!: () => void;
  const processExit = new Promise<void>((resolve) => {
    exited = resolve;
  });
  // Playwright waits for process exit on its first close. Another call can
  // resolve as soon as the page disconnects, before the process has exited.
  const close = vi.fn().mockResolvedValue(undefined).mockReturnValueOnce(processExit);
  launch.mockResolvedValue({
    close,
    newPage: async () => ({
      route: async () => {},
      setContent: async () => {},
      evaluate: async () => [],
    }),
  });
  let disconnected!: () => void;
  const pageGone = new Promise<void>((resolve) => {
    disconnected = resolve;
  });
  const result = withDrawnPage(
    {
      html: '',
      faces: [],
      viewport: { width: 20, height: 20 },
      scale: 1,
      timeoutMs: 10000,
      signal: controller.signal,
    },
    async () => {
      controller.abort();
      disconnected();
      throw new Error('Page closed');
    },
  );
  let settled = false;
  const outcome = result.catch((error: unknown) => {
    settled = true;
    return error;
  });
  await Promise.race([pageGone, outcome]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    expect(close).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
  } finally {
    exited();
  }
  expect(await outcome).toMatchObject({ code: 'CANCELLED' });
});
