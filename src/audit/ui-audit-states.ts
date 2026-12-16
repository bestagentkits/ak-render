/**
 * QGP state sampling inside a publication audit: list the page's states,
 * choose a bounded deterministic subset, sample it, and turn what it saw into
 * findings that name the state. Runs only when QGP asks for state coverage, so
 * a plain publication audit does exactly what it did before.
 */

import type { QgpStateBudget } from '../quality/qgp-policy.js';
import {
  QGP_STATE_VIEWPORT,
  type QgpStateCandidate,
  selectStates,
  sortStateIds,
} from '../quality/qgp-states.js';
import type { UiFinding, UiStateCoverage } from './ui-audit-report.js';
import { uiFinding } from './ui-audit-report.js';
import { listPageStates, type PageStateSample, samplePageStates } from './ui-audit-states-probe.js';

/** Most candidates of one kind the page listing returns. */
const LIST_LIMIT = 200;

export interface StateSamplingInput {
  budget: QgpStateBudget;
  /** Blocks whose previous evidence still holds. */
  reusable?: ReadonlySet<string>;
  /** States the previous report checked. */
  previouslyChecked?: ReadonlySet<string>;
}

export interface StatePage {
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  emulateMedia(options: Record<string, unknown>): Promise<void>;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
}

type Place = (location: {
  nodeId?: string;
  selector: string;
}) => Pick<UiFinding, 'path' | 'nodeId' | 'blockType'>;

/** Findings for one sample. Motion start and middle frames are warnings: they are transient. */
export function stateFindings(sample: PageStateSample, nodeId: string, place: Place): UiFinding[] {
  if (!sample.checked) return [];
  const at = {
    ...place({ nodeId, selector: '' }),
    viewport: `${QGP_STATE_VIEWPORT.width}x${QGP_STATE_VIEWPORT.height}`,
    scheme: 'light' as const,
    mode: 'screen' as const,
    state: sample.id,
  };
  const transient = /@(start|mid)$/u.test(sample.id);
  const findings: UiFinding[] = [];
  if (sample.overflow !== undefined) {
    findings.push(
      uiFinding('ui/state-overflow', {
        message: `in state ${sample.id} the page is ${sample.overflow.scrollWidth}px wide in a ${sample.overflow.clientWidth}px viewport`,
        ...at,
        ...(transient ? { severity: 'warning' as const } : {}),
        evidence: `state=${sample.id} scrollWidth=${sample.overflow.scrollWidth} clientWidth=${sample.overflow.clientWidth}`,
      }),
    );
  }
  if (sample.hidden !== undefined) {
    findings.push(
      uiFinding('ui/state-hidden', {
        message: `in state ${sample.id}, ${sample.hidden}`,
        ...at,
        evidence: `state=${sample.id} hidden`,
      }),
    );
  }
  if (sample.clipped !== undefined) {
    findings.push(
      uiFinding('ui/state-clipped', {
        message: `in state ${sample.id} the dialog spans ${sample.clipped.left}..${sample.clipped.right}px in a ${sample.clipped.width}px viewport`,
        ...at,
        evidence: `state=${sample.id} left=${sample.clipped.left} right=${sample.clipped.right} viewport=${sample.clipped.width}`,
      }),
    );
  }
  return findings;
}

/**
 * Sample states on an open page that runs the compiled runtime. `remaining`
 * returns the audit's budget left and throws once it is spent.
 */
export async function sampleStates(
  page: StatePage,
  input: StateSamplingInput,
  remaining: () => number,
  place: Place,
): Promise<{ coverage: UiStateCoverage; findings: UiFinding[]; ms: number }> {
  const started = Date.now();
  await page.setViewportSize(QGP_STATE_VIEWPORT);
  await page.emulateMedia({
    media: 'screen',
    colorScheme: 'light',
    reducedMotion: 'no-preference',
  });
  const candidates: QgpStateCandidate[] = await page.evaluate(listPageStates, LIST_LIMIT);
  const choice = selectStates(
    candidates,
    input.budget,
    input.reusable ?? new Set(),
    input.previouslyChecked ?? new Set(),
  );
  const timeMs = Math.max(0, Math.min(input.budget.timeMs, remaining() - 1_000));
  const samples =
    choice.selected.length === 0
      ? []
      : await page.evaluate(samplePageStates, {
          ids: choice.selected.map((state) => state.id),
          timeMs,
        });
  const byId = new Map(choice.selected.map((state) => [state.id, state]));
  const findings = samples.flatMap((sample) =>
    stateFindings(sample, byId.get(sample.id)?.nodeId ?? '', place),
  );
  const untested = [
    ...choice.untested,
    ...samples.flatMap((sample) =>
      sample.checked ? [] : [{ state: sample.id, reason: sample.reason ?? 'unreached' }],
    ),
  ].sort((a, b) => (a.state < b.state ? -1 : a.state > b.state ? 1 : 0));
  return {
    coverage: {
      planned: new Set(candidates.map((state) => state.id)).size,
      checked: sortStateIds(samples.filter((sample) => sample.checked).map((sample) => sample.id)),
      reused: sortStateIds(choice.reused.map((state) => state.id)),
      untested,
    },
    findings,
    ms: Date.now() - started,
  };
}
