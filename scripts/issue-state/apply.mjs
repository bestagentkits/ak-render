// Opt-in write mode. Only label transitions the policy allows, at most one
// per issue, compare-and-set against the snapshot (a concurrent change wins),
// one evidence comment per transition (a hidden marker keeps it unique), and
// a log that --revert replays backwards. It never closes, reopens or edits
// anything else.
import { allowed } from './rules.mjs';

const MARKER = /<!-- issue-state-reconcile (\{.*?\}) -->/;

export function marker(entry, reverted = false) {
  const data = { rule: entry.rule, from: entry.from, to: entry.to, reverted };
  return `<!-- issue-state-reconcile ${JSON.stringify(data)} -->`;
}

export function parseMarkers(comments) {
  const out = [];
  for (const c of comments) {
    const m = MARKER.exec(c.body ?? '');
    if (!m) continue;
    try {
      out.push({ id: c.id, ...JSON.parse(m[1]) });
    } catch {
      // A hand-edited marker is ignored, never trusted.
    }
  }
  return out;
}

const stateOf = (labels, policy) => {
  const found = labels.filter((l) => policy.stateLabels.includes(l)).sort();
  return found.length === 0 ? ['none'] : found;
};

/** Allowed proposals, one per issue, capped by the policy. */
export function plan(findings, policy) {
  const seen = new Set();
  const out = [];
  for (const f of findings) {
    if (!allowed(f, policy) || seen.has(f.issue)) continue;
    seen.add(f.issue);
    out.push({
      issue: f.issue,
      rule: f.rule,
      from: f.proposal.from,
      to: f.proposal.to,
      evidence: f.evidence,
    });
  }
  return out.slice(0, policy.maxMutationsPerRun ?? 10);
}

/**
 * Decide whether one planned transition may run now.
 * snapshotLabels: labels when the report was built; liveLabels: labels now.
 */
export function decide(entry, snapshotLabels, liveLabels, markers, policy) {
  const live = stateOf(liveLabels, policy);
  if (live.length === 1 && live[0] === entry.to)
    return { action: 'skip', reason: 'already in the target state' };
  if (live.join('|') !== stateOf(snapshotLabels, policy).join('|')) {
    return {
      action: 'skip',
      reason: `state changed since the snapshot (now ${live.join(', ')}); another actor wins`,
    };
  }
  if (live.length !== 1 || live[0] !== entry.from)
    return { action: 'skip', reason: 'not in the expected source state' };
  const churn = markers.find(
    (m) =>
      m.reverted ||
      (m.from === entry.to && m.to === entry.from) ||
      (m.from === entry.from && m.to === entry.to),
  );
  if (churn)
    return {
      action: 'skip',
      reason: 'an earlier reconcile of this issue was reverted or undone; leaving it to a human',
    };
  return { action: 'apply' };
}

function comment(entry, runUrl) {
  const evidence = entry.evidence.length
    ? entry.evidence.map((u) => `- ${u}`).join('\n')
    : '- (none)';
  return [
    marker(entry),
    `State label reconciled: \`${entry.from}\` → \`${entry.to}\` (rule \`${entry.rule}\`, policy \`.github/issue-state-policy.json\`).`,
    '',
    'Evidence:',
    evidence,
    '',
    `To undo, restore \`${entry.from}\` by hand or run \`node scripts/issue-state.mjs --revert <log> --apply\` with this run's log.`,
    'This tool never closes issues and never asserts a production deploy.',
    runUrl ? `\nRun: ${runUrl}` : '',
  ].join('\n');
}

async function setState(gh, number, remove, add) {
  const path = `/repos/${gh.repo}/issues/${number}/labels`;
  if (remove !== 'none') await gh.request('DELETE', `${path}/${encodeURIComponent(remove)}`);
  if (add !== 'none') await gh.request('POST', path, { labels: [add] });
}

export async function apply(gh, entries, snapshot, policy, { runUrl } = {}) {
  const log = [];
  for (const entry of entries) {
    const live = await gh.get(`/repos/${gh.repo}/issues/${entry.issue}`);
    const comments = await gh.paged(`/repos/${gh.repo}/issues/${entry.issue}/comments`);
    const before = snapshot.get(entry.issue) ?? [];
    const verdict = decide(
      entry,
      before,
      live.labels.map((l) => l.name),
      parseMarkers(comments),
      policy,
    );
    if (verdict.action !== 'apply') {
      log.push({ ...entry, status: 'skipped', reason: verdict.reason });
      continue;
    }
    await setState(gh, entry.issue, entry.from, entry.to);
    const posted = await gh.request('POST', `/repos/${gh.repo}/issues/${entry.issue}/comments`, {
      body: comment(entry, runUrl),
    });
    log.push({ ...entry, status: 'applied', commentId: posted.data?.id ?? null });
  }
  return log;
}

/** Undo applied entries of a log, compare-and-set on the label they set. */
export async function revert(gh, log, policy) {
  const out = [];
  for (const entry of log.filter((e) => e.status === 'applied')) {
    const live = await gh.get(`/repos/${gh.repo}/issues/${entry.issue}`);
    const state = stateOf(
      live.labels.map((l) => l.name),
      policy,
    );
    if (state.length !== 1 || state[0] !== entry.to) {
      out.push({
        ...entry,
        status: 'revert-skipped',
        reason: `state is now ${state.join(', ')}; left as is`,
      });
      continue;
    }
    await setState(gh, entry.issue, entry.to, entry.from);
    if (entry.commentId) {
      const c = await gh.get(`/repos/${gh.repo}/issues/comments/${entry.commentId}`);
      if (c) {
        const body = c.body.replace(MARKER, marker(entry, true));
        await gh.request('PATCH', `/repos/${gh.repo}/issues/comments/${entry.commentId}`, {
          body: `${body}\n\nReverted: \`${entry.to}\` → \`${entry.from}\`.`,
        });
      }
    }
    out.push({ ...entry, status: 'reverted' });
  }
  return out;
}
