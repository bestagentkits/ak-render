/**
 * Bounded state planning for QGP coverage.
 *
 * A page has states a single screenshot never shows: a second tab, an open
 * accordion section or dialog, a motion recipe at its start, middle and end,
 * a live block before and after it settles. The planner lists them, chooses
 * a bounded, deterministic subset to sample, and declares the rest untested
 * with a reason, so missing coverage is visible rather than silent.
 *
 * Choice is never a Cartesian product: each state is sampled once, at the
 * phone viewport in the light scheme, under a state count, a pixel budget and
 * a time cap. When the budget is short, states are ranked by kind (an open
 * dialog or a second tab hides more than a mid-motion frame) and then by a
 * seeded hash, so the same seed always picks the same states.
 *
 * State ids: `tab:<node>#<i>`, `disclosure:<node>#<i>`, `dialog:<node>#<i>`,
 * `motion:<node>@start|mid|end`, `live:<node>@settled`.
 */

import { stableHash } from '../hash.js';
import type { IrDocument } from '../ir.js';
import type { QgpUntestedState } from './qgp-contract.js';
import type { QgpStateBudget } from './qgp-policy.js';

export interface QgpStateCandidate {
  id: string;
  kind: 'tab' | 'disclosure' | 'dialog' | 'motion' | 'live';
  nodeId: string;
}

/** The viewport every state is sampled at, and the pixels one sample costs. */
export const QGP_STATE_VIEWPORT = { width: 375, height: 812 } as const;
export const QGP_STATE_PIXELS = QGP_STATE_VIEWPORT.width * QGP_STATE_VIEWPORT.height;

/** Most untested states a receipt lists by name; the rest are counted. */
export const QGP_UNTESTED_LISTED = 40;

const KIND_RANK: Readonly<Record<string, number>> = {
  dialog: 0,
  tab: 1,
  disclosure: 2,
  'motion@end': 3,
  live: 4,
  'motion@mid': 5,
  'motion@start': 6,
};

function rank(candidate: QgpStateCandidate): number {
  if (candidate.kind !== 'motion') return KIND_RANK[candidate.kind] ?? 9;
  const phase = candidate.id.slice(candidate.id.lastIndexOf('@'));
  return KIND_RANK[`motion${phase}`] ?? 9;
}

const THREE_D = /-3d$/u;

/**
 * The states a compiled spec declares, from its IR, without a browser. A
 * browser run enumerates the page itself (chart data tables are disclosures
 * too), so its list may be longer; this is what a no-browser receipt names.
 */
export function declaredStates(ir: IrDocument | undefined): QgpStateCandidate[] {
  if (ir === undefined) return [];
  const states: QgpStateCandidate[] = [];
  for (const node of ir.nodes) {
    const items = Array.isArray(node.props.items) ? node.props.items.length : 0;
    if (node.type === 'tabs') {
      for (let index = 1; index < items; index += 1) {
        states.push({ id: `tab:${node.id}#${index}`, kind: 'tab', nodeId: node.id });
      }
    } else if (node.type === 'accordion') {
      for (let index = 0; index < items; index += 1) {
        states.push({ id: `disclosure:${node.id}#${index}`, kind: 'disclosure', nodeId: node.id });
      }
    } else if (node.type === 'dialog') {
      states.push({ id: `dialog:${node.id}#0`, kind: 'dialog', nodeId: node.id });
    }
    if (THREE_D.test(node.type)) {
      states.push({ id: `live:${node.id}@settled`, kind: 'live', nodeId: node.id });
    }
    if (node.motion !== undefined) {
      for (const phase of ['start', 'mid', 'end']) {
        states.push({ id: `motion:${node.id}@${phase}`, kind: 'motion', nodeId: node.id });
      }
    }
  }
  return states;
}

export interface QgpStateSelection {
  selected: QgpStateCandidate[];
  reused: QgpStateCandidate[];
  untested: QgpUntestedState[];
}

/**
 * Choose the states to sample. `reusable` holds blocks whose previous evidence
 * still holds: their states are reused, not sampled again.
 */
export function selectStates(
  candidates: readonly QgpStateCandidate[],
  budget: QgpStateBudget,
  reusable: ReadonlySet<string> = new Set(),
  previouslyChecked: ReadonlySet<string> = new Set(),
): QgpStateSelection {
  const unique = [...new Map(candidates.map((candidate) => [candidate.id, candidate])).values()];
  const reused = unique.filter(
    (candidate) => reusable.has(candidate.nodeId) && previouslyChecked.has(candidate.id),
  );
  const reusedIds = new Set(reused.map((candidate) => candidate.id));
  const ordered = unique
    .filter((candidate) => !reusedIds.has(candidate.id))
    .map((candidate) => ({
      candidate,
      rank: rank(candidate),
      key: stableHash(`${budget.seed}:${candidate.id}`),
    }))
    .sort((a, b) => a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((entry) => entry.candidate);
  const byPixels = Math.floor(budget.maxPixels / QGP_STATE_PIXELS);
  const cap = Math.max(0, Math.min(budget.max, byPixels));
  const selected = ordered.slice(0, cap);
  const untested = ordered.slice(cap).map((candidate) => ({
    state: candidate.id,
    reason: budget.max <= byPixels ? 'budget:states' : 'budget:pixels',
  }));
  return { selected, reused, untested };
}

/** Sort states by id so a receipt lists them in one order. */
export function sortStateIds(ids: Iterable<string>): string[] {
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
