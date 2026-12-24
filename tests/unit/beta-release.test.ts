import { describe, expect, it } from 'vitest';
import {
  bumpLevel,
  latestStable,
  parseCommit,
  planBeta,
  releaseNotes,
  // @ts-expect-error -- plain ESM script without type declarations
} from '../../scripts/beta-release-lib.mjs';

const TAGS = ['v0.1.0', 'v0.1.1-next.1', 'v0.2.0', 'v0.4.0', 'v0.5.0', 'v0.3.0'];
const c = (subject: string, body = '') => ({ sha: 'abcdef1234567', subject, body });

describe('beta release planning', () => {
  it('parses conventional commits, including breaking markers', () => {
    expect(parseCommit('feat(cloud): add staging (#327)')).toEqual({
      type: 'feat',
      scope: 'cloud',
      subject: 'add staging (#327)',
      breaking: false,
    });
    expect(parseCommit('refactor!: drop v1')?.breaking).toBe(true);
    expect(parseCommit('fix: x', 'BREAKING CHANGE: y')?.breaking).toBe(true);
    expect(parseCommit("Merge branch 'main' into dev")).toBeNull();
  });

  it('finds the highest stable tag by SemVer, ignoring prereleases', () => {
    expect(latestStable([...TAGS, 'v0.6.0-beta.3', 'not-a-tag'])).toMatchObject({
      major: 0,
      minor: 5,
      patch: 0,
    });
    expect(latestStable([])).toBeNull();
  });

  it('bumps minor for features and breaking changes in 0.x, patch otherwise', () => {
    const zero = { major: 0, minor: 5, patch: 0 };
    const one = { major: 1, minor: 2, patch: 3 };
    expect(bumpLevel([c('fix: a'), c('docs: b')], zero)).toBe('patch');
    expect(bumpLevel([c('fix: a'), c('feat: b')], zero)).toBe('minor');
    expect(bumpLevel([c('fix!: a')], zero)).toBe('minor');
    expect(bumpLevel([c('fix!: a')], one)).toBe('major');
    expect(bumpLevel([], zero)).toBe('patch');
  });

  it('starts at beta.1 of the bumped version', () => {
    expect(
      planBeta({ packageVersion: '0.5.0', tags: TAGS, commits: [c('feat: a'), c('fix: b')] }),
    ).toEqual({
      version: '0.6.0-beta.1',
      tag: 'v0.6.0-beta.1',
      target: '0.6.0',
      number: 1,
      previousBeta: null,
      stable: 'v0.5.0',
    });
    expect(planBeta({ packageVersion: '0.5.0', tags: TAGS, commits: [c('fix: b')] }).version).toBe(
      '0.5.1-beta.1',
    );
  });

  it('continues the beta number of the same target', () => {
    const plan = planBeta({
      packageVersion: '0.5.0',
      tags: [...TAGS, 'v0.6.0-beta.1', 'v0.6.0-beta.2', 'v0.5.1-beta.9'],
      commits: [c('feat: a')],
    });
    expect(plan.version).toBe('0.6.0-beta.3');
    expect(plan.previousBeta).toBe('v0.6.0-beta.2');
  });

  it('uses a prepared package.json version ahead of every stable tag', () => {
    const plan = planBeta({ packageVersion: '0.7.0', tags: TAGS, commits: [c('fix: a')] });
    expect(plan.version).toBe('0.7.0-beta.1');
  });

  it('never moves the beta line backwards below an existing beta', () => {
    const plan = planBeta({
      packageVersion: '0.5.1',
      tags: [...TAGS, 'v0.6.0-beta.3'],
      commits: [c('fix: a')],
    });
    expect(plan.version).toBe('0.6.0-beta.4');
    // A beta of an already released version does not raise the target.
    expect(
      planBeta({
        packageVersion: '0.5.0',
        tags: [...TAGS, 'v0.5.0-beta.2'],
        commits: [c('fix: a')],
      }).version,
    ).toBe('0.5.1-beta.1');
  });

  it('rejects a non-SemVer package version', () => {
    expect(() => planBeta({ packageVersion: 'latest', tags: TAGS, commits: [] })).toThrow(/SemVer/);
  });

  it('groups release notes by commit type', () => {
    const notes = releaseNotes({
      version: '0.6.0-beta.1',
      since: 'v0.5.0',
      commits: [c('feat(cloud): add x'), c('fix: y'), c('feat!: z'), c('Merge stuff')],
    });
    expect(notes).toContain('npm install @bestagentkits/render@0.6.0-beta.1');
    expect(notes).toContain('Changes since v0.5.0:');
    expect(notes).toMatch(/### Breaking changes\n\n- z \(abcdef1\)/);
    expect(notes).toMatch(/### Features\n\n- \*\*cloud:\*\* add x \(abcdef1\)\n- z \(abcdef1\)/);
    expect(notes).toMatch(/### Bug fixes\n\n- y/);
    expect(notes).toMatch(/### Other changes\n\n- Merge stuff/);
    expect(releaseNotes({ version: '1.0.0-beta.1', since: null, commits: [] })).toContain(
      'No commits since the previous release.',
    );
  });
});
