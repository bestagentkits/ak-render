/**
 * Start the Chromium that discovery chose. Export, the visual audit and the
 * canvas export share this, so what one of them can drive the others can too.
 */

import { type BrowserCandidate, browserCandidates } from './browser-discovery.js';

/**
 * Launch `found`. An installed browser that will not start (a distribution's
 * snap stub, say) was nobody's choice, so Playwright's own is tried instead. A
 * browser the caller named (flag or environment) is used or reported, never
 * replaced. When both fail, the first failure is the one thrown.
 */
export async function launchDiscovered<T>(
  found: BrowserCandidate | undefined,
  launch: (executablePath: string | undefined) => Promise<T>,
  /** Whether there is still time for a second attempt. */
  mayRetry: () => boolean = () => true,
): Promise<{ browser: T; choice: BrowserCandidate | undefined }> {
  try {
    return { browser: await launch(found?.path), choice: found };
  } catch (error) {
    if (found?.source !== 'installed' || !mayRetry()) throw error;
    const managed = (await browserCandidates()).find(
      (candidate) => candidate.source === 'playwright' && candidate.exists,
    );
    try {
      // With no path, Playwright starts whichever build of its own it has.
      return {
        browser: await launch(managed?.path),
        choice: managed ?? { source: 'playwright', path: 'playwright default', exists: true },
      };
    } catch {
      throw error;
    }
  }
}
