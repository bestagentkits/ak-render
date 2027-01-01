import type { Page } from '@playwright/test';

/**
 * Runs `work` and reads `probe` from the page each time a screenshot is taken of
 * it: the state of the page the picture is made from. The exporter and the audit
 * drive the same Playwright page class as the test, so their pages are read too.
 */
export async function atEveryShot<T>(
  page: Page,
  probe: () => T,
  work: () => Promise<unknown>,
): Promise<T[]> {
  const shared = Object.getPrototypeOf(page) as Pick<Page, 'screenshot'>;
  const { screenshot } = shared;
  const seen: T[] = [];
  shared.screenshot = async function (this: Page, options) {
    seen.push((await this.evaluate(probe)) as T);
    return screenshot.call(this, options);
  };
  try {
    await work();
  } finally {
    shared.screenshot = screenshot;
  }
  return seen;
}
