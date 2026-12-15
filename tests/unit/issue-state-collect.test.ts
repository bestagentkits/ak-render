import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import { plan } from '../../scripts/issue-state/apply.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import { client, collect } from '../../scripts/issue-state/github.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import { renderClaimCheck } from '../../scripts/issue-state/report.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import { evaluate } from '../../scripts/issue-state/rules.mjs';
import { policy } from './support/issue-state-fixtures.js';

const REPO = 'o/r';
type Routes = Record<string, unknown>;

/**
 * A GitHub REST double behind `fetchImpl`: routes keyed by path plus query
 * (without page/per_page); arrays are paged with a `Link: rel="next"` header.
 * No network.
 */
function fakeFetch(routes: Routes) {
  const calls: string[] = [];
  const fetchImpl = async (url: string) => {
    const u = new URL(url);
    calls.push(`${u.pathname}${u.search}`);
    const page = Number(u.searchParams.get('page') ?? 1);
    const per = Number(u.searchParams.get('per_page') ?? 30);
    const rest = new URLSearchParams(u.searchParams);
    rest.delete('page');
    rest.delete('per_page');
    const key = `${u.pathname}${rest.size ? `?${rest}` : ''}`;
    if (!(key in routes)) return new Response('', { status: 404 });
    const data = routes[key];
    const headers = new Headers();
    let body = data;
    if (Array.isArray(data)) {
      body = data.slice((page - 1) * per, page * per);
      if (page * per < data.length) {
        const next = new URL(url);
        next.searchParams.set('page', String(page + 1));
        headers.set('link', `<${next}>; rel="next"`);
      }
    }
    return new Response(JSON.stringify(body), { status: 200, headers });
  };
  return { fetchImpl, calls };
}

const at = (day: number) => new Date(Date.UTC(2026, 10, day)).toISOString();

function pull(number: number, over: Record<string, unknown> = {}) {
  return {
    number,
    html_url: `https://github.com/${REPO}/pull/${number}`,
    title: `fix: change ${number}`,
    body: '',
    state: 'closed',
    draft: false,
    merged_at: null,
    merge_commit_sha: null,
    base: { ref: 'dev' },
    head: { ref: `fix/x-${number}`, sha: `head${number}`, repo: { full_name: REPO } },
    ...over,
  };
}

const promotion = (number: number, sha: string, day: number) =>
  pull(number, {
    merged_at: at(day),
    merge_commit_sha: `squash${number}`,
    base: { ref: 'main' },
    head: { ref: 'dev', sha, repo: { full_name: REPO } },
  });

function issueRoutes(n: number, labels: string[], linked: number[]): Routes {
  return {
    [`/repos/${REPO}/issues/${n}`]: {
      number: n,
      title: 'fix(render): something',
      html_url: `https://github.com/${REPO}/issues/${n}`,
      state: 'open',
      labels: labels.map((name) => ({ name })),
      assignees: [{ login: 'someone' }],
    },
    [`/repos/${REPO}/issues/${n}/timeline`]: linked.map((number) => ({
      event: 'cross-referenced',
      source: {
        issue: {
          number,
          pull_request: {},
          repository_url: `https://api.github.com/repos/${REPO}`,
        },
      },
    })),
  };
}

const compare = (sha: string, head: string, ahead: boolean) => ({
  [`/repos/${REPO}/compare/${sha}...${head}`]: ahead
    ? { status: 'ahead', behind_by: 0 }
    : { status: 'diverged', behind_by: 4 },
});

async function run(routes: Routes, n: number) {
  const { fetchImpl, calls } = fakeFetch(routes);
  const gh = client({ token: 't', repo: REPO, fetchImpl });
  const { issues } = await collect(gh, policy, { numbers: [n] });
  return { issue: issues[0], calls, compares: calls.filter((c) => c.includes('/compare/')) };
}

describe('issue-state collect', () => {
  // 130 closed PRs into main; the only promotion is the oldest, on page two.
  const noise = Array.from({ length: 129 }, (_, k) =>
    pull(1000 + k, { base: { ref: 'main' }, merged_at: k % 2 ? at(20) : null }),
  );

  it('finds a squash promotion beyond the newest 50 PRs and never proposes shipped -> done', async () => {
    const routes = {
      ...issueRoutes(1, ['shipped'], [5]),
      [`/repos/${REPO}/pulls?state=closed&base=main`]: [...noise, promotion(900, 'promo', 10)],
      [`/repos/${REPO}/pulls/5`]: pull(5, { merged_at: at(5), merge_commit_sha: 'm5' }),
      ...compare('m5', 'main', false),
      ...compare('m5', 'promo', true),
    };
    const { issue, calls } = await run(routes, 1);
    expect(calls.filter((c) => c.includes('base=main'))).toHaveLength(2);
    expect(issue.prs[0]).toMatchObject({ number: 5, onMain: true });
    const writes = plan(evaluate(issue, policy), policy);
    expect(writes.filter((w: { to: string }) => w.to === 'done')).toEqual([]);
  });

  it('reports unknown, not dev-only, when no promotion head proves it', async () => {
    const routes = {
      ...issueRoutes(1, ['shipped'], [5, 6]),
      [`/repos/${REPO}/pulls?state=closed&base=main`]: [promotion(900, 'promo', 10)],
      [`/repos/${REPO}/pulls/5`]: pull(5, { merged_at: at(5), merge_commit_sha: 'm5' }),
      [`/repos/${REPO}/pulls/6`]: pull(6, { merged_at: at(12), merge_commit_sha: 'm6' }),
      ...compare('m5', 'main', false),
      ...compare('m5', 'promo', false),
      ...compare('m6', 'main', false),
      ...compare('m6', 'promo', false),
    };
    const { issue } = await run(routes, 1);
    // Older than the latest promotion: unknown. Merged after it: provably dev only.
    expect(issue.prs.map((p: { onMain: boolean | null }) => p.onMain)).toEqual([null, false]);
    const unknownOnly = { ...issue, prs: [issue.prs[0]] };
    expect(plan(evaluate(unknownOnly, policy), policy)).toEqual([]);
  });

  it('stops comparing once a promotion head contains the merge', async () => {
    const routes = {
      ...issueRoutes(1, ['shipped'], [5]),
      [`/repos/${REPO}/pulls?state=closed&base=main`]: [
        promotion(901, 'older', 8),
        promotion(902, 'newest', 11),
        promotion(903, 'middle', 9),
      ],
      [`/repos/${REPO}/pulls/5`]: pull(5, { merged_at: at(5), merge_commit_sha: 'm5' }),
      ...compare('m5', 'main', false),
      ...compare('m5', 'newest', true),
      ...compare('m5', 'middle', true),
      ...compare('m5', 'older', true),
    };
    const { issue, compares } = await run(routes, 1);
    expect(issue.prs[0].onMain).toBe(true);
    expect(compares.filter((c) => !c.endsWith('...main'))).toEqual([
      `/repos/${REPO}/compare/m5...newest`,
    ]);
  });

  it('skips compares for a PR merged after every promotion', async () => {
    const routes = {
      ...issueRoutes(1, ['done'], [5]),
      [`/repos/${REPO}/pulls?state=closed&base=main`]: [
        promotion(901, 'older', 8),
        promotion(902, 'newest', 11),
        promotion(903, 'middle', 9),
      ],
      [`/repos/${REPO}/pulls/5`]: pull(5, { merged_at: at(12), merge_commit_sha: 'm5' }),
      ...compare('m5', 'main', false),
    };
    const { issue, compares } = await run(routes, 1);
    expect(issue.prs[0].onMain).toBe(false);
    expect(compares).toEqual([`/repos/${REPO}/compare/m5...main`]);
    expect(plan(evaluate(issue, policy), policy)).toEqual([]);
  });

  it('compares only the promotions merged after the PR, however many there are', async () => {
    const many = Array.from({ length: 60 }, (_, k) => promotion(2000 + k, `p${k}`, k + 1));
    const mergedAt = new Date(Date.parse(at(57)) + 3_600_000).toISOString();
    const routes: Routes = {
      ...issueRoutes(1, ['shipped'], [5]),
      [`/repos/${REPO}/pulls?state=closed&base=main`]: many,
      [`/repos/${REPO}/pulls/5`]: pull(5, { merged_at: mergedAt, merge_commit_sha: 'm5' }),
      ...compare('m5', 'main', false),
    };
    for (let k = 0; k < 60; k += 1) Object.assign(routes, compare('m5', `p${k}`, false));
    const { issue, compares } = await run(routes, 1);
    expect(issue.prs[0].onMain).toBeNull();
    expect(compares.filter((c) => !c.endsWith('...main'))).toEqual([
      `/repos/${REPO}/compare/m5...p59`,
      `/repos/${REPO}/compare/m5...p58`,
      `/repos/${REPO}/compare/m5...p57`,
    ]);
  });

  it('links an open PR by its branch name alone and the claim check sees it', async () => {
    const open = (number: number, ref: string) =>
      pull(number, { state: 'open', body: 'No issue reference here.', head: { ref, sha: 'h' } });
    const routes = {
      ...issueRoutes(42, [], []),
      [`/repos/${REPO}/pulls?state=closed&base=main`]: [],
      [`/repos/${REPO}/pulls?state=open`]: [open(7, 'fix/42-x'), open(8, 'fix/420-y')],
    };
    const { issue, calls } = await run(routes, 42);
    expect(issue.prs.map((p: { number: number; link: string }) => [p.number, p.link])).toEqual([
      [7, 'branch'],
    ]);
    expect(calls.filter((c) => c.startsWith(`/repos/${REPO}/pulls/`))).toEqual([]);
    const check = renderClaimCheck(issue, evaluate(issue, policy), policy);
    expect(check.claimed).toBe(true);
    expect(check.text).toContain('#7 (branch');
  });
});
