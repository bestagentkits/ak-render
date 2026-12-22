import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import { optInScope, scope } from '../../scripts/ci-scope.mjs';

describe('ci-scope', () => {
  it('runs every lane when nothing is known', () => {
    expect(scope([])).toEqual({ browser: true, crossPlatform: true, package: true });
  });

  it('runs every lane for source and unknown paths', () => {
    expect(scope(['src/render/render.ts'])).toEqual({
      browser: true,
      crossPlatform: true,
      package: true,
    });
    expect(scope(['README.md', 'some/new/place.json'])).toEqual({
      browser: true,
      crossPlatform: true,
      package: true,
    });
  });

  it('skips the expensive lanes for docs-only changes', () => {
    expect(
      scope(['README.md', 'docs/motion.md', 'plans/x/plan.md', 'docs/gallery/index.html']),
    ).toEqual({
      browser: false,
      crossPlatform: false,
      package: false,
    });
  });

  it('keeps the browser lane for browser baselines in docs/artifacts', () => {
    expect(scope(['docs/artifacts/benchmark-browser.json']).browser).toBe(true);
  });

  it('runs only the browser lane for browser spec changes', () => {
    expect(scope(['tests/browser/three-scene.spec.ts'])).toEqual({
      browser: true,
      crossPlatform: false,
      package: false,
    });
  });

  it('skips browser and package for unit-test or cloud-only changes', () => {
    expect(scope(['tests/unit/foo.test.ts', 'apps/cloud/src/worker.ts'])).toEqual({
      browser: false,
      crossPlatform: true,
      package: false,
    });
  });

  it('skips browser and package, but not the cross-platform unit runs, for experiments', () => {
    expect(
      scope([
        'experiments/docs-editor/src/adapter.ts',
        'experiments/docs-editor/results/measurements.json',
        'tests/unit/docs-editor-spike.test.ts',
        'docs/adr/0007-offline-editor-feasibility.md',
      ]),
    ).toEqual({ browser: false, crossPlatform: true, package: false });
    expect(scope(['experiments/docs-editor/src/adapter.ts', 'src/render/escape.ts'])).toEqual({
      browser: true,
      crossPlatform: true,
      package: true,
    });
  });

  it('treats a ci.yml change as touching everything', () => {
    expect(scope(['.github/workflows/ci.yml'])).toEqual({
      browser: true,
      crossPlatform: true,
      package: true,
    });
    expect(scope(['.github/workflows/release.yml']).browser).toBe(false);
  });

  it('runs the compile comparison only for compile-path and benchmark changes', () => {
    expect(optInScope(['src/render/motion.ts'])).toEqual({ compilePerf: true, deckMatrix: false });
    expect(optInScope(['src/spec/normalize.ts', 'README.md'])).toEqual({
      compilePerf: true,
      deckMatrix: false,
    });
    expect(optInScope(['src/compose/compose.ts'])).toEqual({
      compilePerf: true,
      deckMatrix: false,
    });
    expect(optInScope(['src/profile/stage-profile.ts'])).toEqual({
      compilePerf: true,
      deckMatrix: false,
    });
    expect(optInScope(['benchmarks/stage-profile/compare.mjs'])).toEqual({
      compilePerf: true,
      deckMatrix: false,
    });
    expect(optInScope(['src/blocks/table/table.ts'])).toEqual({
      compilePerf: true,
      deckMatrix: false,
    });
    expect(optInScope(['src/theme/tokens.ts'])).toEqual({ compilePerf: true, deckMatrix: false });
    expect(optInScope(['src/motion/recipes.ts'])).toEqual({ compilePerf: true, deckMatrix: false });
    expect(optInScope(['src/hash.ts'])).toEqual({ compilePerf: true, deckMatrix: false });
    expect(optInScope(['src/cli.ts', 'docs/x.md'])).toEqual({
      compilePerf: false,
      deckMatrix: false,
    });
    for (const f of [
      'src/mcp/tools.ts',
      'src/mcp-server.ts',
      'src/audit/audit.ts',
      'src/export/export.ts',
      'src/social/card.ts',
    ]) {
      expect(optInScope([f])).toEqual({ compilePerf: false, deckMatrix: false });
    }
    expect(optInScope(['src/cli.ts', 'docs/x.md', 'apps/cloud/src/index.ts'])).toEqual({
      compilePerf: false,
      deckMatrix: false,
    });
    expect(optInScope([])).toEqual({ compilePerf: true, deckMatrix: true });
  });

  it('flags deck matrix changes for deck code, decks and the matrix itself', () => {
    for (const f of [
      'src/deck/validate.ts',
      'src/cli-deck-pptx.ts',
      'fixtures/decks/matrix/matrix-en.yaml',
      'scripts/deck-matrix.mjs',
      'tests/browser/deck-matrix.spec.ts',
    ]) {
      expect(optInScope([f]).deckMatrix).toBe(true);
    }
    expect(optInScope(['src/render/motion.ts', 'docs/deck.md']).deckMatrix).toBe(false);
  });
});
