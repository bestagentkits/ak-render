import { buildSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { type Capability, policy } from '../../src/canvas/sdk/contract.js';
import { CanvasError, negotiate } from '../../src/canvas/sdk/index.js';

describe('Canvas embed contract', () => {
  it('requires an explicit common protocol before mounting', () => {
    expect(negotiate([3, 2, 1])).toBe(1);
    for (const versions of [[], [2], [1, 1.25], [NaN, 1]]) {
      expect(() => negotiate(versions)).toThrowError(CanvasError);
      expect(() => negotiate(versions)).toThrowError(expect.objectContaining({ code: 'VERSION' }));
    }
  });

  it('defaults to viewing and refuses unsupported configuration', () => {
    const view = policy({ versions: [1] });
    for (const name of ['edit', 'assets', 'save', 'export'] as const)
      expect(() => view.require(name)).toThrowError(expect.objectContaining({ code: 'DENIED' }));
    for (const invalid of [
      { capabilities: ['grant'] },
      { history: 'global' },
      { readOnly: 0 },
      { label: '' },
    ]) {
      expect(() =>
        policy({ versions: [1], ...invalid } as Parameters<typeof policy>[0]),
      ).toThrowError(expect.objectContaining({ code: 'INVALID_OPTIONS' }));
    }
  });

  it('copies named permissions and lets read-only override edit without implying export', () => {
    const capabilities: Capability[] = ['edit', 'save'];
    const view = policy({ versions: [1], readOnly: true, capabilities });
    capabilities.splice(0, 2, 'export');
    expect(view.readOnly).toBe(true);
    expect(() => view.require('edit')).toThrowError(CanvasError);
    expect(() => view.require('export')).toThrowError(CanvasError);
    expect(() => view.require('save')).not.toThrow();
  });

  it('bundles for the browser without the Studio, agent, or document runtime', () => {
    const build = buildSync({
      entryPoints: ['src/canvas/sdk/index.ts'],
      format: 'esm',
      bundle: true,
      platform: 'browser',
      write: false,
      metafile: true,
    });
    expect(Object.values(build.metafile.outputs)[0]?.exports.sort()).toEqual([
      'CanvasError',
      'mount',
      'negotiate',
    ]);
    const inputs = Object.keys(build.metafile.inputs);
    expect(inputs).toContain('src/design/commands/session.ts');
    expect(
      inputs.filter((path) =>
        /(?:\/agent\/|\/studio\/client\/|runtime\.generated|\/cli\.ts)/.test(path),
      ),
    ).toEqual([]);
  });
});
