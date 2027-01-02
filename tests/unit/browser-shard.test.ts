import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import { filterFor, plan, specFiles } from '../../scripts/browser-shard.mjs';

const flat = (shards: { files: string[] }[]) => shards.flatMap((shard) => shard.files).sort();

describe('browser-shard', () => {
  it('puts every spec file in exactly one shard', () => {
    const files: string[] = specFiles();
    expect(files.length).toBeGreaterThan(100);
    for (const total of [1, 2, 6]) expect(flat(plan(files, {}, total))).toEqual(files);
  });

  it('collects every name Playwright runs by default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ak-shard-'));
    const names = ['a.spec.ts', 'b.test.ts', 'c.spec.tsx', 'd.spec.mjs'];
    for (const name of [...names, 'helper.ts', 'spec.json']) writeFileSync(join(dir, name), '');
    expect(specFiles(dir)).toEqual(names);
    rmSync(dir, { recursive: true, force: true });
  });

  it('balances by recorded time, with a default for a new file', () => {
    const shards = plan(['a', 'b', 'c', 'new'], { a: 100, b: 60, c: 30 }, 2);
    expect(shards.map((shard: { files: string[] }) => shard.files)).toEqual([
      ['a'],
      ['b', 'c', 'new'],
    ]);
  });

  it('builds a filter that matches that file only', () => {
    const filter = new RegExp(filterFor('deck-fit.spec.ts'));
    expect(filter.test('/repo/tests/browser/deck-fit.spec.ts')).toBe(true);
    expect(filter.test('/repo/tests/browser/a-deck-fit.spec.ts')).toBe(false);
    expect(filter.test('/repo/tests/browser/deck-fit-spec.ts')).toBe(false);
  });
});
