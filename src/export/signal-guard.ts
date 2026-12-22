/**
 * Ending a local export on SIGINT, SIGTERM or SIGHUP. Playwright's own signal
 * handlers are switched off for an export: they close the browser under it,
 * which then reads as a failed export, and SIGINT exits before the export has
 * removed its files. Here the browser is closed first, the export cleans up,
 * and the process then ends by the signal it was sent.
 */

import { constants } from 'node:os';
import { endBySignal, removeStaged, subscribeSignals } from '../write-whole.js';
import { ExportError } from './export-errors.js';

/** Longest the cleanup after a signal may take before the process exits anyway. */
const CLEANUP_MS = 5_000;

export interface SignalGuard {
  /** Runs `stop` at the first signal, or at once when one has arrived. */
  onSignal: (stop: () => unknown) => void;
  /** Whether a signal has arrived: no more output is to be produced. */
  interrupted: () => boolean;
  /**
   * Stops listening. After a signal this ends the process by it; when another
   * listener of the host program keeps the process alive, it throws instead.
   */
  end: () => Promise<void>;
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

export function guardSignals(): SignalGuard {
  let received: NodeJS.Signals | undefined;
  let stop: (() => unknown) | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let ended = false;
  let hosted = false;
  const status = () => 128 + (constants.signals[received ?? 'SIGTERM'] ?? 0);
  const unsubscribe = subscribeSignals((signal, byHost) => {
    if (received !== undefined) return;
    received = signal;
    hosted = byHost;
    deadline = setTimeout(() => {
      removeStaged();
      // A host that listens ends itself when it chooses. `exit` still runs
      // Playwright's kill of the browser.
      if (!hosted) process.exit(status());
    }, CLEANUP_MS);
    deadline.unref();
    stop?.();
  });
  return {
    interrupted: () => received !== undefined,
    onSignal(next) {
      stop = next;
      if (received !== undefined) stop();
    },
    async end() {
      if (ended) return;
      ended = true;
      // A signal that arrived during synchronous work is delivered by a later
      // turn of the event loop; the listeners stay until then.
      await turn();
      await turn();
      unsubscribe();
      clearTimeout(deadline);
      if (received === undefined) return;
      if (endBySignal(received, hosted)) {
        // A signal the process sends itself lands within this wait.
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      throw new ExportError('capture-failed', `the export was interrupted by ${received}`);
    },
  };
}
