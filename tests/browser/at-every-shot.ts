import type { Page } from '@playwright/test';

/**
 * Runs `work` and reads `probe` from the page each time a screenshot is taken of
 * it: the state of the page the picture is made from. The exporter and the audit
 * drive the same Playwright page class as the test, so their pages are read too.
 */
export const atEveryShot = <T>(
  page: Page,
  probe: () => T,
  work: () => Promise<unknown>,
): Promise<T[]> => atEvery('screenshot', page, probe, work);

/** The same for each time the page is printed to a PDF. */
export const atEveryPrint = <T>(
  page: Page,
  probe: () => T,
  work: () => Promise<unknown>,
): Promise<T[]> => atEvery('pdf', page, probe, work);

async function atEvery<T>(
  capture: 'screenshot' | 'pdf',
  page: Page,
  probe: () => T,
  work: () => Promise<unknown>,
): Promise<T[]> {
  type Capture = (this: Page, options?: unknown) => Promise<Buffer>;
  const shared = Object.getPrototypeOf(page) as Record<typeof capture, Capture>;
  const taken = shared[capture];
  const seen: T[] = [];
  shared[capture] = async function (this: Page, options) {
    seen.push((await this.evaluate(probe)) as T);
    return taken.call(this, options);
  };
  try {
    await work();
  } finally {
    shared[capture] = taken;
  }
  return seen;
}
