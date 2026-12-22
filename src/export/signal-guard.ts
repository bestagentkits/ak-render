/**
 * Ending a local export on SIGINT, SIGTERM or SIGHUP. Playwright's own signal
 * handlers are switched off for an export: they close the browser under it,
 * which then reads as a failed export, and SIGINT exits before the export has
 * removed its files. Here the browser is closed first, the export cleans up,
 * and the process then ends by the signal it was sent.
 */

import { constants } from 'node:os';
import { ownSignalListeners } from '../write-whole.js';
import { ExportError } from './export-errors.js';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
/** Longest the cleanup after a signal may take before the process exits anyway. */
const CLEANUP_MS = 5_000;

export interface SignalGuard {
  /** Runs `stop` at the first signal, or at once when one has arrived. */
  onSignal: (stop: () => unknown) => void;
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
  const listener = (signal: NodeJS.Signals) => {
    if (received !== undefined) return;
    received = signal;
    // Asked now, first in line: a host's `once` listener is gone once it has run.
    hosted = process.listeners(signal).some((other) => !ownSignalListeners.has(other));
    // `exit` still runs Playwright's kill of the browser.
    deadline = setTimeout(() => process.exit(status()), CLEANUP_MS);
    deadline.unref();
    stop?.();
  };
  ownSignalListeners.add(listener);
  for (const signal of SIGNALS) process.prependListener(signal, listener);
  return {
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
      for (const signal of SIGNALS) process.off(signal, listener);
      ownSignalListeners.delete(listener);
      clearTimeout(deadline);
      if (received === undefined) return;
      if (!hosted && process.listenerCount(received) === 0) {
        try {
          process.kill(process.pid, received);
        } catch {
          process.exit(status()); // A platform that cannot send this signal.
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      throw new ExportError('capture-failed', `the export was interrupted by ${received}`);
    },
  };
}
