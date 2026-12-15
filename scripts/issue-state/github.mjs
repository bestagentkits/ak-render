// Read-only GitHub REST collection: issues, their timeline cross-references,
// linked pull requests, merge ancestry against the production branch and,
// for cloud issues, the deployed build from the public version endpoint.
// Writes live in apply.mjs; nothing here mutates anything.
import { ancestryFromCompare, linkKind } from './links.mjs';

export function client({ token, repo, fetchImpl = fetch }) {
  const base = 'https://api.github.com';
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'issue-state-reconcile',
    'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  async function request(method, path, body) {
    const url = path.startsWith('http') ? path : `${base}${path}`;
    const res = await fetchImpl(url, {
      method,
      headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 404) return { status: 404, data: null, link: null };
    if (!res.ok) throw new Error(`${method} ${path} -> HTTP ${res.status}`);
    const text = await res.text();
    return {
      status: res.status,
      data: text ? JSON.parse(text) : null,
      link: res.headers.get('link'),
    };
  }
  async function paged(path) {
    const items = [];
    let next = `${path}${path.includes('?') ? '&' : '?'}per_page=100`;
    while (next) {
      const page = await request('GET', next);
      items.push(...(page.data ?? []));
      next = /<([^>]+)>;\s*rel="next"/.exec(page.link ?? '')?.[1] ?? null;
    }
    return items;
  }
  return { repo, request, paged, get: async (path) => (await request('GET', path)).data };
}

/** Issues to reconcile: every open issue plus closed ones updated since `since` (all with `all`). */
export async function listIssues(gh, { since, all, numbers }) {
  if (numbers?.length) {
    const issues = await Promise.all(numbers.map((n) => gh.get(`/repos/${gh.repo}/issues/${n}`)));
    return issues.filter((i) => i && !i.pull_request);
  }
  const open = await gh.paged(`/repos/${gh.repo}/issues?state=open`);
  const filter = all ? '' : `&since=${since}`;
  const closed =
    all || since ? await gh.paged(`/repos/${gh.repo}/issues?state=closed${filter}`) : [];
  return [...open, ...closed].filter((i) => !i.pull_request);
}

export async function collect(gh, policy, options) {
  const raw = await listIssues(gh, options);
  const prCache = new Map();
  const ancestry = new Map();
  const getPr = (n) => {
    if (!prCache.has(n)) prCache.set(n, gh.get(`/repos/${gh.repo}/pulls/${n}`));
    return prCache.get(n);
  };
  const onBranch = (sha, branch) => {
    const key = `${sha}...${branch}`;
    if (!ancestry.has(key)) {
      ancestry.set(
        key,
        gh.get(`/repos/${gh.repo}/compare/${key}`).then(ancestryFromCompare, () => null),
      );
    }
    return ancestry.get(key);
  };
  const promotions = await promotionHeads(gh, policy);
  // A commit that no promotion head contains reached main only if it could not
  // have been promoted yet; anything older than the latest promotion is unknown.
  // A promotion merged before the PR cannot contain its merge commit, so only
  // the newer heads are compared, and a PR newer than every promotion needs none.
  const viaPromotion = async (sha, mergedAt) => {
    const merged = mergedAt ? Date.parse(mergedAt) : Number.NaN;
    const latest = promotions[0]?.mergedAt;
    if (!Number.isNaN(merged) && latest && merged > Date.parse(latest)) return false;
    let unknown = false;
    for (const head of promotions) {
      if (!Number.isNaN(merged) && head.mergedAt && Date.parse(head.mergedAt) < merged) break;
      const hit = await onBranch(sha, head.sha);
      if (hit === true) return true;
      if (hit === null) unknown = true;
    }
    if (unknown || (latest && mergedAt && merged <= Date.parse(latest))) return null;
    return false;
  };
  // Open PRs are read once per run so a PR on a `<type>/<issue>-<slug>` branch
  // that never mentions the issue (no timeline event) is still linked.
  const openPrs = await gh.paged(`/repos/${gh.repo}/pulls?state=open`);
  for (const pr of openPrs) prCache.set(pr.number, Promise.resolve(pr));
  const issues = [];
  for (const item of raw) {
    const timeline = await gh.paged(`/repos/${gh.repo}/issues/${item.number}/timeline`);
    const numbers = new Set();
    for (const ev of timeline) {
      const src = ev.event === 'cross-referenced' ? ev.source?.issue : null;
      if (src?.pull_request && src.repository_url?.endsWith(`/repos/${gh.repo}`))
        numbers.add(src.number);
    }
    const branch = new RegExp(`^[\\w.-]+/${item.number}-`);
    for (const pr of openPrs) if (branch.test(pr.head?.ref ?? '')) numbers.add(pr.number);
    const prs = [];
    for (const n of [...numbers].sort((a, b) => a - b)) {
      const pr = await getPr(n);
      if (!pr) continue;
      const merged = Boolean(pr.merged_at);
      let onMain = null;
      if (merged && pr.merge_commit_sha) {
        onMain =
          pr.base.ref === policy.productionBranch
            ? true
            : await onBranch(pr.merge_commit_sha, policy.productionBranch);
        if (onMain === false) onMain = await viaPromotion(pr.merge_commit_sha, pr.merged_at);
      }
      prs.push({
        number: pr.number,
        url: pr.html_url,
        state: pr.state,
        draft: Boolean(pr.draft),
        merged,
        base: pr.base.ref,
        mergeSha: pr.merge_commit_sha ?? null,
        onMain,
        link: linkKind(
          { title: pr.title, body: pr.body, headRef: pr.head.ref },
          item.number,
          gh.repo,
        ),
      });
    }
    issues.push({
      number: item.number,
      title: item.title,
      url: item.html_url,
      state: item.state,
      stateReason: item.state_reason ?? null,
      labels: item.labels.map((l) => (typeof l === 'string' ? l : l.name)),
      assignees: (item.assignees ?? []).map((a) => a.login),
      reopened: timeline.some((ev) => ev.event === 'reopened'),
      prs,
    });
  }
  return { issues, onBranch };
}

/**
 * Merged integration -> production promotion PRs, newest first, from every
 * page. A squash promotion leaves dev commits off main's ancestry; a commit in
 * the head of a merged promotion PR still reached main.
 */
async function promotionHeads(gh, policy) {
  const prs = await gh.paged(
    `/repos/${gh.repo}/pulls?state=closed&base=${policy.productionBranch}`,
  );
  return prs
    .filter(
      (pr) =>
        pr.merged_at &&
        pr.head?.ref === policy.integrationBranch &&
        pr.head.repo?.full_name === gh.repo,
    )
    .map((pr) => ({ sha: pr.head.sha, mergedAt: pr.merged_at }))
    .sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt));
}

/**
 * Deployed build and smoke evidence for the cloud area. Only the public,
 * unauthenticated version endpoint is read; the token is never sent there.
 */
export async function deployEvidence(gh, policy, fetchImpl = fetch) {
  const cfg = policy.deploy;
  if (!cfg?.versionUrl) return null;
  let build = null;
  try {
    const res = await fetchImpl(cfg.versionUrl, { headers: { accept: 'application/json' } });
    if (res.ok) build = (await res.json()).build ?? null;
  } catch {
    build = null;
  }
  let smoke = null;
  if (build && cfg.smokeWorkflow) {
    const runs = await gh
      .get(
        `/repos/${gh.repo}/actions/workflows/${cfg.smokeWorkflow}/runs?head_sha=${build}&status=success&per_page=20`,
      )
      .catch(() => null);
    for (const run of runs?.workflow_runs ?? []) {
      const jobs = await gh.get(`/repos/${gh.repo}/actions/runs/${run.id}/jobs`).catch(() => null);
      const passed = (jobs?.jobs ?? []).some((job) =>
        (job.steps ?? []).some(
          (step) => step.name === cfg.smokeStep && step.conclusion === 'success',
        ),
      );
      if (passed) {
        smoke = run.html_url;
        break;
      }
    }
  }
  return { build, smoke };
}
