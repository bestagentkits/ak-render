/**
 * A scripted stand-in for Playwright's browser, so the publication audit and
 * QGP state sampling run in unit tests with known measurements: each in-page
 * probe is answered by name with what the scenario says the page shows.
 */

import type { BrowserLike } from '../../../src/audit/ui-audit-browser.js';
import type { ProbeResult } from '../../../src/audit/ui-audit-probe.js';
import type {
  PageStateCandidate,
  PageStateSample,
} from '../../../src/audit/ui-audit-states-probe.js';

export interface FakeScenario {
  /** Page width at a viewport width, to fake responsive overflow. */
  scrollWidth?: (viewport: number) => number;
  /** Blocks visible with and without JavaScript. */
  visible?: { js: string[]; noJs: string[] };
  /** Images that failed to load (a missing local asset). */
  brokenImages?: ProbeResult['brokenImages'];
  /** Elements still animating with reduced motion requested. */
  reducedMotion?: ProbeResult['motion'];
  states?: PageStateCandidate[];
  samples?: Record<string, Partial<Omit<PageStateSample, 'id'>>>;
  /** Wall time one state sample takes, to test the time cap. */
  sampleMs?: number;
  /** Throw this from the n-th evaluate call, to fake a crash. */
  crashAt?: number;
  /** Count of each probe call, filled in by the fake. */
  calls?: Record<string, number>;
}

const EMPTY: ProbeResult = {
  scrollWidth: 0,
  clientWidth: 0,
  overflow: [],
  clippedLabels: [],
  wideTables: [],
  contrast: [],
  smallText: [],
  touchTargets: [],
  brokenImages: [],
  motion: [],
  visibleBlocks: [],
};

export function fakeBrowser(scenario: FakeScenario): () => Promise<BrowserLike> {
  const calls = scenario.calls ?? {};
  scenario.calls = calls;
  let evaluations = 0;
  return async () =>
    ({
      close: async () => undefined,
      newContext: async (options: Record<string, unknown>) => {
        const scripts = options.javaScriptEnabled !== false;
        let width = 375;
        let reduced = false;
        return {
          route: async () => undefined,
          close: async () => undefined,
          newPage: async () => ({
            on: () => undefined,
            goto: async () => undefined,
            emulateMedia: async (media: Record<string, unknown>) => {
              reduced = media.reducedMotion === 'reduce';
            },
            setViewportSize: async (size: { width: number }) => {
              width = size.width;
            },
            screenshot: async () => undefined,
            evaluate: async <R, A>(fn: (arg: A) => R, arg: A): Promise<R> => {
              evaluations += 1;
              if (scenario.crashAt === evaluations) throw new Error('Target page crashed');
              const name = fn.name || 'anonymous';
              calls[name] = (calls[name] ?? 0) + 1;
              if (name === 'measurePage') {
                const scrollWidth = scenario.scrollWidth?.(width) ?? width;
                return {
                  ...EMPTY,
                  scrollWidth,
                  clientWidth: width,
                  overflow:
                    scrollWidth > width + 1
                      ? [{ selector: 'div.wide', nodeId: 'wide', left: 0, right: scrollWidth }]
                      : [],
                  motion: reduced ? (scenario.reducedMotion ?? []) : [],
                  brokenImages: scenario.brokenImages ?? [],
                  visibleBlocks: scripts
                    ? (scenario.visible?.js ?? [])
                    : (scenario.visible?.noJs ?? []),
                } as R;
              }
              if (name === 'exerciseControls') return [] as R;
              if (name === 'listPageStates') return (scenario.states ?? []) as R;
              if (name === 'samplePageStates') {
                const { ids, timeMs } = arg as { ids: string[]; timeMs: number };
                let spent = 0;
                return ids.map((id) => {
                  spent += scenario.sampleMs ?? 0;
                  if (spent > timeMs) return { id, checked: false, reason: 'budget:time' };
                  return { id, checked: true, ...(scenario.samples?.[id] ?? {}) };
                }) as R;
              }
              return undefined as R;
            },
          }),
        };
      },
    }) as unknown as BrowserLike;
}
