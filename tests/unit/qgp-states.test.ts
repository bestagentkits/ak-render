import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import { QGP_FOUNDATION } from '../../src/quality/qgp-policy.js';
import {
  declaredStates,
  QGP_STATE_PIXELS,
  type QgpStateCandidate,
  selectStates,
} from '../../src/quality/qgp-states.js';

const fixture = (path: string) =>
  readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8');
const budget = { enabled: true, ...QGP_FOUNDATION.states };

describe('QGP state planning', () => {
  it('declares tabs, accordion sections, dialogs, motion phases and live blocks from the IR', () => {
    const ids = declaredStates(compile(fixture('pages/motion-recipes.yaml')).ir).map(
      (state) => state.id,
    );
    expect(ids).toEqual(
      expect.arrayContaining([
        'tab:plan-tabs#1',
        'tab:plan-tabs#2',
        'disclosure:faq#0',
        'dialog:confirm-dialog#0',
        'motion:reveal-card@start',
        'motion:reveal-card@mid',
        'motion:reveal-card@end',
      ]),
    );
    expect(ids).not.toContain('tab:plan-tabs#0');
    expect(
      declaredStates(compile(fixture('3d/network-3d-basic.yaml')).ir).map((state) => state.id),
    ).toContain('live:mesh@settled');
    expect(declaredStates(undefined)).toEqual([]);
  });

  it('never samples a Cartesian product: one sample per state, ranked, then seeded', () => {
    const candidates: QgpStateCandidate[] = [
      { id: 'motion:a@start', kind: 'motion', nodeId: 'a' },
      { id: 'motion:a@end', kind: 'motion', nodeId: 'a' },
      { id: 'tab:t#1', kind: 'tab', nodeId: 't' },
      { id: 'dialog:d#0', kind: 'dialog', nodeId: 'd' },
      { id: 'tab:t#1', kind: 'tab', nodeId: 't' },
    ];
    const choice = selectStates(candidates, { ...budget, max: 3 });
    expect(choice.selected.map((state) => state.id)).toEqual([
      'dialog:d#0',
      'tab:t#1',
      'motion:a@end',
    ]);
    expect(choice.untested).toEqual([{ state: 'motion:a@start', reason: 'budget:states' }]);
  });

  it('caps by pixels as well as count, and reuses unchanged blocks it checked before', () => {
    const candidates: QgpStateCandidate[] = [
      { id: 'tab:t#1', kind: 'tab', nodeId: 't' },
      { id: 'tab:u#1', kind: 'tab', nodeId: 'u' },
    ];
    const pixels = selectStates(candidates, { ...budget, maxPixels: QGP_STATE_PIXELS });
    expect(pixels.selected).toHaveLength(1);
    expect(pixels.untested[0]?.reason).toBe('budget:pixels');
    const reused = selectStates(candidates, budget, new Set(['t']), new Set(['tab:t#1']));
    expect(reused.reused.map((state) => state.id)).toEqual(['tab:t#1']);
    expect(reused.selected.map((state) => state.id)).toEqual(['tab:u#1']);
    // A block that changed is sampled again even if its state was checked before.
    const changed = selectStates(candidates, budget, new Set(), new Set(['tab:t#1']));
    expect(changed.reused).toEqual([]);
  });
});
