import { describe, expect, it } from 'vitest';
import { CAPTURE_RETRY_MS, captureWhenPainted } from '../../src/audit/ui-audit-capture.js';

const NOT_READY = new Error(
  'page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot',
);

/** A budget that spends `step` ms per call and throws once `total` is gone. */
function budget(total: number, step = 0): () => number {
  let left = total;
  return () => {
    left -= step;
    if (left <= 0) throw new Error('budget exceeded');
    return left;
  };
}

describe('captureWhenPainted', () => {
  it('retries a capture that found no frame until the page paints', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    await captureWhenPainted(
      async () => {
        calls += 1;
        if (calls < 3) throw NOT_READY;
      },
      budget(10_000),
      async (ms) => {
        sleeps.push(ms);
      },
    );
    expect(calls).toBe(3);
    expect(sleeps).toEqual([CAPTURE_RETRY_MS, CAPTURE_RETRY_MS]);
  });

  it('passes the time left to every capture', async () => {
    const timeouts: number[] = [];
    let calls = 0;
    await captureWhenPainted(
      async (timeout) => {
        timeouts.push(timeout);
        calls += 1;
        if (calls < 2) throw NOT_READY;
      },
      budget(1_000, 10),
      async () => undefined,
    );
    expect(timeouts).toEqual([990, 970]);
  });

  it('rethrows any other capture error at once', async () => {
    let calls = 0;
    const other = new Error('page.screenshot: Target page, context or browser has been closed');
    await expect(
      captureWhenPainted(
        async () => {
          calls += 1;
          throw other;
        },
        budget(10_000),
        async () => undefined,
      ),
    ).rejects.toBe(other);
    expect(calls).toBe(1);
  });

  it('stops retrying when the budget is spent', async () => {
    let calls = 0;
    await expect(
      captureWhenPainted(
        async () => {
          calls += 1;
          throw NOT_READY;
        },
        budget(500, 100),
        async () => undefined,
      ),
    ).rejects.toThrow('budget exceeded');
    // 400, sleep 300, 200, sleep 100, then the budget runs out.
    expect(calls).toBe(2);
  });

  it('never sleeps past the time left', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    await captureWhenPainted(
      async () => {
        calls += 1;
        if (calls < 2) throw NOT_READY;
      },
      budget(40),
      async (ms) => {
        sleeps.push(ms);
      },
    );
    expect(sleeps).toEqual([40]);
  });
});
