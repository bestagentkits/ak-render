import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import * as writeMode from '../../scripts/issue-state/apply.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import { ancestryFromCompare, linkKind } from '../../scripts/issue-state/links.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import { renderClaimCheck, renderReport } from '../../scripts/issue-state/report.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import { allowed, areaOf, evaluate } from '../../scripts/issue-state/rules.mjs';
import { type IssueFixture, issue, merged, policy, pr } from './support/issue-state-fixtures.js';

const { apply, decide, marker, parseMarkers, plan, revert } = writeMode;

interface Finding {
  rule: string;
  severity: string;
  proposal?: { from: string; to: string };
}

const rules = (i: IssueFixture) => (evaluate(i, policy) as Finding[]).map((f) => f.rule);
const cloud = (over: Partial<IssueFixture>) => issue({ title: 'fix(cloud): x', ...over });

describe('issue-state rules', () => {
  it('accepts done with an open PR as normal', () => {
    expect(evaluate(issue({ labels: ['done'], prs: [pr(2)] }), policy)).toEqual([]);
  });

  it('keeps done while the PR is merged into dev but not on main', () => {
    const findings = evaluate(issue({ labels: ['done'], prs: [merged(2, false)] }), policy);
    expect(findings.map((f: Finding) => [f.rule, f.severity, f.proposal])).toEqual([
      ['done-awaiting-promotion', 'info', undefined],
    ]);
  });

  it('proposes shipped once the merge is on main, never closing', () => {
    const [f] = evaluate(issue({ labels: ['done'], prs: [merged(2, true)] }), policy);
    expect(f.rule).toBe('done-merged-to-main');
    expect(f.proposal).toEqual({ from: 'done', to: 'shipped' });
    expect(JSON.stringify(policy)).not.toMatch(/"to":\s*"closed"/);
  });

  it('flags shipped that is only on dev and proposes done', () => {
    const [f] = evaluate(issue({ labels: ['shipped'], prs: [merged(2, false)] }), policy);
    expect(f.rule).toBe('shipped-not-on-main');
    expect(f.severity).toBe('contradiction');
    expect(f.proposal).toEqual({ from: 'shipped', to: 'done' });
  });

  it('separates merged, deployed-unverified and smoke-verified cloud work', () => {
    const base = { labels: ['shipped'], state: 'closed' as const, prs: [merged(2, true)] };
    const deploy = (containsMerge: boolean | null, smoke: string | null) => ({
      build: 'abcdef1234',
      containsMerge,
      smoke,
    });
    expect(rules(cloud({ ...base, deploy: deploy(false, null) }))).toEqual(['merged-not-deployed']);
    expect(rules(cloud({ ...base, deploy: deploy(true, null) }))).toEqual(['deployed-unverified']);
    expect(rules(cloud({ ...base, deploy: deploy(true, 'run-url') }))).toEqual([
      'deployed-smoke-verified',
    ]);
    expect(
      rules(cloud({ ...base, deploy: { build: null, containsMerge: null, smoke: null } })),
    ).toEqual(['deploy-unknown']);
    // Deploy evidence never produces a label proposal.
    for (const smoke of [null, 'run-url']) {
      const all = evaluate(cloud({ ...base, deploy: deploy(true, smoke) }), policy) as Finding[];
      expect(all.every((f) => f.proposal === undefined)).toBe(true);
    }
  });

  it('flags done whose only PR was closed without merging', () => {
    const closed = pr(2, { state: 'closed' });
    expect(rules(issue({ labels: ['done'], prs: [closed] }))).toEqual(['done-pr-closed-unmerged']);
  });

  it('flags a reopened issue still marked finished', () => {
    const i = issue({ labels: ['shipped'], reopened: true, prs: [merged(2, true)] });
    expect(rules(i)).toContain('reopened-with-finished-label');
    expect(rules({ ...i, prs: [merged(2, true), pr(3)] })).not.toContain(
      'reopened-with-finished-label',
    );
  });

  it('treats blocked as a normal state but rejects it next to another state label', () => {
    expect(rules(issue({ labels: ['blocked'] }))).toEqual([]);
    expect(rules(issue({ labels: ['blocked'], assignees: [] }))).toEqual([
      'active-without-assignee',
    ]);
    expect(rules(issue({ labels: ['shipped', 'blocked'] }))).toEqual(['multiple-state-labels']);
  });

  it('judges multiple PRs together', () => {
    const both = [merged(2, true), pr(3)];
    expect(rules(issue({ labels: ['done'], prs: both }))).toEqual([]);
    expect(rules(issue({ labels: ['shipped'], prs: both }))).toEqual(['shipped-pr-still-open']);
    const mixed = [merged(2, true), merged(3, false)];
    expect(rules(issue({ labels: ['done'], prs: mixed }))).toEqual(['done-awaiting-promotion']);
  });

  it('flags done with no linked PR and names partial references', () => {
    expect(rules(issue({ labels: ['done'] }))).toEqual(['done-without-pr']);
    const [f] = evaluate(
      issue({ labels: ['done'], prs: [merged(4, true, { link: 'refs' })] }),
      policy,
    );
    expect(f.message).toContain('#4');
    expect(f.proposal).toBeUndefined();
  });

  it('ignores mentions and not-planned closures, and reports a missing claim', () => {
    expect(rules(issue({ labels: ['done'], prs: [pr(2, { link: 'mention' })] }))).toEqual([
      'done-without-pr',
    ]);
    expect(rules(issue({ state: 'closed', stateReason: 'not_planned', labels: ['done'] }))).toEqual(
      [],
    );
    expect(rules(issue({ prs: [pr(2)] }))).toEqual(['claim-missing']);
    expect(rules(issue({ labels: ['in progress'], prs: [pr(2)] }))).toEqual([
      'in-progress-with-open-pr',
    ]);
    expect(rules(issue({ labels: ['in progress'], prs: [pr(2, { draft: true })] }))).toEqual([]);
  });

  it('flags closure before main and stale active labels', () => {
    const closed = issue({ state: 'closed', stateReason: 'completed', labels: ['done'] });
    expect(rules({ ...closed, prs: [merged(2, false)] })).toContain('closed-before-main');
    const [f] = evaluate(issue({ labels: ['in review'], prs: [merged(2, true)] }), policy);
    expect(f.proposal).toEqual({ from: 'in review', to: 'shipped' });
    expect(allowed(f, policy)).toBe(false);
  });

  it('reports a merge it could not check instead of guessing', () => {
    expect(
      rules(issue({ labels: ['done'], prs: [merged(2, null as unknown as boolean)] })),
    ).toEqual(['merge-target-unknown']);
  });

  it('derives the area from the conventional title or labels', () => {
    expect(areaOf(issue({ title: 'ops(mcp): parity' }), policy)).toBe('cloud');
    expect(areaOf(issue({ title: 'docs: fix' }), policy)).toBe('docs');
    expect(areaOf(issue({ title: 'ops(github): x' }), policy)).toBe('ops');
    expect(areaOf(issue({ title: 'feat(theme): x' }), policy)).toBe('design');
    expect(areaOf(issue({ title: 'feat(render): x' }), policy)).toBe('compiler');
  });
});

describe('issue-state links', () => {
  const repo = 'o/r';
  it('reads closing keywords, lists, branch names and partial references', () => {
    expect(linkKind({ body: 'Closes #12' }, 12, repo)).toBe('closes');
    expect(linkKind({ body: 'Closes #11, #12 and #15.' }, 15, repo)).toBe('closes');
    expect(linkKind({ body: 'fixes o/r#12' }, 12, repo)).toBe('closes');
    expect(linkKind({ body: 'fixes other/x#12' }, 12, repo)).toBe('mention');
    expect(linkKind({ body: 'Closes #123' }, 12, repo)).toBe('mention');
    expect(linkKind({ body: 'x', headRef: 'fix/12-thing' }, 12, repo)).toBe('branch');
    expect(linkKind({ body: 'Refs #12 (partial)' }, 12, repo)).toBe('refs');
    expect(linkKind({ body: 'Follow-up: #12 covers it' }, 12, repo)).toBe('mention');
  });

  it('reads ancestry from the compare status', () => {
    expect(ancestryFromCompare({ status: 'identical', behind_by: 0 })).toBe(true);
    expect(ancestryFromCompare({ status: 'ahead', behind_by: 0 })).toBe(true);
    expect(ancestryFromCompare({ status: 'behind', behind_by: 3 })).toBe(false);
    expect(ancestryFromCompare({ status: 'diverged', behind_by: 1 })).toBe(false);
    expect(ancestryFromCompare(null)).toBeNull();
  });
});

/** In-memory GitHub double: issues with labels and comments. */
function fakeGitHub(labels: Record<number, string[]>, failOn?: string) {
  const comments: Record<number, { id: number; body: string }[]> = {};
  let nextId = 1;
  const calls: string[] = [];
  const gh = {
    repo: 'o/r',
    async get(path: string) {
      const c = /comments\/(\d+)$/.exec(path);
      if (c)
        return (
          Object.values(comments)
            .flat()
            .find((x) => x.id === Number(c[1])) ?? null
        );
      const n = Number(/issues\/(\d+)$/.exec(path)?.[1]);
      return { number: n, labels: (labels[n] ?? []).map((name) => ({ name })) };
    },
    async paged(path: string) {
      return comments[Number(/issues\/(\d+)\/comments/.exec(path)?.[1])] ?? [];
    },
    async request(method: string, path: string, body?: { labels?: string[]; body?: string }) {
      calls.push(`${method} ${decodeURIComponent(path)}`);
      if (failOn && `${method} ${path}`.endsWith(failOn))
        throw new Error(`${method} ${path} -> HTTP 502`);
      const n = Number(/issues\/(\d+)/.exec(path)?.[1]);
      if (method === 'DELETE') {
        const name = decodeURIComponent(path.split('/').pop() ?? '');
        labels[n] = (labels[n] ?? []).filter((l) => l !== name);
      } else if (method === 'POST' && path.endsWith('/labels')) {
        labels[n] = [...(labels[n] ?? []), ...(body?.labels ?? [])];
      } else if (method === 'POST') {
        const c = { id: nextId++, body: body?.body ?? '' };
        comments[n] = [...(comments[n] ?? []), c];
        return { data: c };
      } else if (method === 'PATCH') {
        const c = Object.values(comments)
          .flat()
          .find((x) => path.endsWith(`/${x.id}`));
        if (c) c.body = body?.body ?? c.body;
      }
      return { data: null };
    },
  };
  return { gh, labels, comments, calls };
}

describe('issue-state write mode', () => {
  const finding = (n: number) =>
    evaluate(issue({ number: n, labels: ['done'], prs: [merged(2, true)] }), policy);

  it('plans only allowed transitions, one per issue, capped', () => {
    const many = Array.from({ length: 15 }, (_, k) => finding(k + 1)).flat();
    expect(plan(many, { ...policy, maxMutationsPerRun: 3 })).toHaveLength(3);
    expect(plan(evaluate(issue({ labels: ['done'] }), policy), policy)).toEqual([]);
  });

  it('applies once, records evidence, and is idempotent on a second run', async () => {
    const { gh, labels, comments } = fakeGitHub({ 1: ['bug', 'done'] });
    const entries = plan(finding(1), policy);
    const snapshot = new Map([[1, ['bug', 'done']]]);
    const first = await apply(gh, entries, snapshot, policy);
    expect(first[0].status).toBe('applied');
    expect(labels[1]).toEqual(['bug', 'shipped']);
    expect(comments[1]?.[0]?.body).toContain('https://github.com/o/r/pull/2');
    expect(comments[1]?.[0]?.body).toContain('never closes issues');
    const second = await apply(gh, entries, snapshot, policy);
    expect(second[0].status).toBe('skipped');
    expect(comments[1]).toHaveLength(1);
  });

  it('lets a concurrent change win (two agents racing)', async () => {
    const { gh, labels, comments } = fakeGitHub({ 1: ['in progress'] });
    const log = await apply(gh, plan(finding(1), policy), new Map([[1, ['done']]]), policy);
    expect(log[0]).toMatchObject({ status: 'skipped' });
    expect(log[0].reason).toMatch(/another actor/);
    expect(labels[1]).toEqual(['in progress']);
    expect(comments[1]).toBeUndefined();
  });

  it('reverts its own change and then refuses to churn it again', async () => {
    const { gh, labels, comments } = fakeGitHub({ 1: ['done'] });
    const entries = plan(finding(1), policy);
    const log = await apply(gh, entries, new Map([[1, ['done']]]), policy);
    const undone = await revert(gh, log, policy);
    expect(undone[0].status).toBe('reverted');
    expect(labels[1]).toEqual(['done']);
    expect(parseMarkers(comments[1] ?? [])[0]).toMatchObject({ reverted: true });
    const again = await apply(gh, entries, new Map([[1, ['done']]]), policy);
    expect(again[0].status).toBe('skipped');
    expect(again[0].reason).toMatch(/reverted/);
    expect(labels[1]).toEqual(['done']);
  });

  it('skips a revert when someone changed the label since', async () => {
    const { gh, labels } = fakeGitHub({ 1: ['done'] });
    const log = await apply(gh, plan(finding(1), policy), new Map([[1, ['done']]]), policy);
    labels[1] = ['blocked'];
    expect((await revert(gh, log, policy))[0].status).toBe('revert-skipped');
    expect(labels[1]).toEqual(['blocked']);
  });

  it('keeps one state label and a revertable log when a later entry fails', async () => {
    const { gh, labels, calls } = fakeGitHub(
      { 1: ['done'], 2: ['bug', 'done'] },
      'POST /repos/o/r/issues/2/comments',
    );
    const entries = plan([...finding(1), ...finding(2)], policy);
    const written: unknown[][] = [];
    const snapshot = new Map([
      [1, ['done']],
      [2, ['bug', 'done']],
    ]);
    const log = await apply(gh, entries, snapshot, policy, {
      onEntry: (l: unknown[]) => written.push(JSON.parse(JSON.stringify(l))),
    });
    // Persisted after every entry: the first is on disk before the second runs.
    expect(written[0]).toMatchObject([{ issue: 1, status: 'applied' }]);
    expect(log[1]).toMatchObject({ issue: 2, status: 'failed', labelsChanged: false });
    expect(log[1].reason).toMatch(/502/);
    expect(log[1].steps).toEqual([
      'added shipped',
      'removed done',
      'rollback: added done',
      'rollback: removed shipped',
    ]);
    // Add before remove: the new label lands first.
    expect(calls.filter((c) => c.includes('issues/1/labels'))).toEqual([
      'POST /repos/o/r/issues/1/labels',
      'DELETE /repos/o/r/issues/1/labels/done',
    ]);
    const state = (n: number) => (labels[n] ?? []).filter((l) => policy.stateLabels.includes(l));
    expect(state(2)).toEqual(['done']);
    const undone = await revert(gh, written.at(-1), policy);
    expect(undone.map((e: { issue: number; status: string }) => [e.issue, e.status])).toEqual([
      [1, 'reverted'],
    ]);
    expect(state(1)).toEqual(['done']);
  });

  it('decides from live labels, not the snapshot alone', () => {
    const entry = { rule: 'done-merged-to-main', from: 'done', to: 'shipped', evidence: [] };
    expect(decide(entry, ['done'], ['done'], [], policy).action).toBe('apply');
    expect(decide(entry, ['done'], ['shipped'], [], policy).reason).toMatch(/already/);
    expect(decide(entry, ['done'], ['done', 'blocked'], [], policy).action).toBe('skip');
    expect(parseMarkers([{ id: 9, body: marker(entry) }])).toEqual([
      { id: 9, rule: 'done-merged-to-main', from: 'done', to: 'shipped', reverted: false },
    ]);
  });
});

describe('issue-state report', () => {
  it('renders a dry-run report and a claim check that surfaces open PRs', () => {
    const i = issue({ labels: ['done'], prs: [pr(2), pr(3, { link: 'mention' })] });
    const findings = evaluate(i, policy);
    const md = renderReport({
      repo: 'o/r',
      issues: [i],
      findings,
      plan: [],
      deploy: null,
      mode: 'dry run',
    });
    expect(md).toContain('nothing on GitHub was changed');
    const check = renderClaimCheck(i, findings, policy);
    expect(check.claimed).toBe(true);
    expect(check.text).toContain('#2 (closes, ready)');
    expect(check.text).toContain('#3 (mention, ready)');
    expect(renderClaimCheck(issue(), [], policy).claimed).toBe(false);
  });
});
