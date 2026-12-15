import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderArtifact, renderProfile } from '../../apps/cloud/src/render.js';
import { harness, SPEC } from './support/cloud-worker-harness.js';

// A spec cannot reach the node ceiling past the compiler's own bounds, so the
// check is forced to report a violation here.
vi.mock('../../apps/cloud/src/config.js', async (original) => ({
  ...(await original<typeof import('../../apps/cloud/src/config.js')>()),
  checkNodes: (actual: number) => ({ budget: 'nodes', limit: 0, actual }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Worker stage profile budget', () => {
  it('names budget as the stage an over-budget render stopped in', () => {
    const { env } = harness();
    env.AK_RENDER_PROFILE = '1';
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
    const outcome = renderArtifact({ spec: SPEC }, renderProfile(env, 'req-budget', 'render'));
    expect(outcome).toMatchObject({ ok: false, code: 'BUDGET_EXCEEDED' });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      event: 'ak-render.stage-profile',
      requestId: 'req-budget',
      status: 'failed',
      failedStage: 'budget',
      code: 'BUDGET_EXCEEDED',
    });
  });
});
