/**
 * Chromium's answer to a capture before a freshly opened page has a frame to
 * copy. It happens on a busy machine and clears once the page paints.
 */
export const CAPTURE_NOT_READY = /Unable to capture screenshot/u;

/** How long to wait before asking again after a capture found no frame. */
export const CAPTURE_RETRY_MS = 100;

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Runs `capture` with the time left, retrying only a capture that found no
 * frame yet. Any other error is rethrown at once. `remaining` bounds the
 * retries: it returns the milliseconds left and throws once the audit budget
 * is spent, which ends the loop with that error.
 */
export async function captureWhenPainted(
  capture: (timeout: number) => Promise<unknown>,
  remaining: () => number,
  sleep: (ms: number) => Promise<void> = wait,
): Promise<void> {
  for (;;) {
    try {
      await capture(remaining());
      return;
    } catch (error) {
      if (!CAPTURE_NOT_READY.test(String(error))) throw error;
      await sleep(Math.min(CAPTURE_RETRY_MS, remaining()));
    }
  }
}
