// Pure rule engine for issue/PR state reconciliation. No network, no clock:
// it reads one normalized snapshot per issue plus the policy and returns
// findings. Every proposal is advisory; apply.mjs decides whether the policy
// allows it. Nothing here ever proposes closing an issue or claims a deploy.

export const SEVERITY = /** @type {const} */ (['contradiction', 'warning', 'info']);

const ACTIVE = new Set(['in progress', 'in review', 'blocked']);

/** The area (compiler, cloud, design, docs, ops) an issue belongs to, from the policy. */
export function areaOf(issue, policy) {
  const match = /^(\w+)(?:\(([^)]+)\))?!?:/.exec(issue.title ?? '');
  const type = match?.[1]?.toLowerCase() ?? '';
  const scopes = (match?.[2] ?? '')
    .toLowerCase()
    .split(/[,/ ]+/)
    .filter(Boolean);
  for (const area of policy.areas) {
    if (area.labels?.some((label) => issue.labels.includes(label))) return area.name;
    if (area.scopes?.some((scope) => scopes.includes(scope))) return area.name;
    if (area.types?.includes(type)) return area.name;
  }
  return policy.defaultArea;
}

/** Pull requests that claim to resolve the issue (closing keyword or branch name). */
export function linkedPrs(issue) {
  return issue.prs.filter((pr) => pr.link === 'closes' || pr.link === 'branch');
}

function summarize(issue, policy) {
  const stateLabels = issue.labels.filter((label) => policy.stateLabels.includes(label));
  const prs = linkedPrs(issue);
  const open = prs.filter((pr) => pr.state === 'open');
  const merged = prs.filter((pr) => pr.merged);
  return {
    stateLabels,
    state: stateLabels.length === 1 ? stateLabels[0] : stateLabels.length === 0 ? 'none' : null,
    prs,
    open,
    openReady: open.filter((pr) => !pr.draft),
    merged,
    closedUnmerged: prs.filter((pr) => pr.state === 'closed' && !pr.merged),
    onMain: merged.filter((pr) => pr.onMain === true),
    devOnly: merged.filter((pr) => pr.onMain === false),
    unknown: merged.filter((pr) => pr.onMain === null || pr.onMain === undefined),
  };
}

const ref = (pr) => `#${pr.number}`;
const refs = (prs) => prs.map(ref).join(', ');
const urls = (prs) => prs.map((pr) => pr.url).filter(Boolean);

/**
 * Evaluate one issue. Returns findings sorted by severity, each with
 * { issue, rule, severity, message, evidence, proposal? } where proposal is
 * { from, to } over state labels ('none' means no state label).
 */
export function evaluate(issue, policy) {
  const s = summarize(issue, policy);
  const area = areaOf(issue, policy);
  const out = [];
  const add = (rule, severity, message, evidence = [], proposal) =>
    out.push({
      issue: issue.number,
      area,
      rule,
      severity,
      message,
      evidence,
      ...(proposal ? { proposal } : {}),
    });
  const main = policy.productionBranch;
  const dev = policy.integrationBranch;

  if (s.state === null) {
    add(
      'multiple-state-labels',
      'contradiction',
      `has ${s.stateLabels.length} state labels (${s.stateLabels.join(', ')}); keep exactly one`,
    );
    return out;
  }
  if (issue.state === 'closed' && issue.stateReason === 'not_planned') return out;

  const finishedOnMain =
    s.merged.length > 0 && s.open.length === 0 && s.devOnly.length === 0 && s.unknown.length === 0;
  const finishedOnDev = s.merged.length > 0 && s.open.length === 0 && s.devOnly.length > 0;

  for (const pr of s.unknown) {
    add(
      'merge-target-unknown',
      'info',
      `merged PR ${ref(pr)} into \`${pr.base}\` could not be checked against \`${main}\``,
      urls([pr]),
    );
  }

  switch (s.state) {
    case 'done':
      if (s.prs.length === 0) {
        const partial = issue.prs.filter((pr) => pr.link === 'refs');
        const note = partial.length
          ? `; only partial references (${refs(partial)}), so work remains`
          : '';
        add(
          'done-without-pr',
          'contradiction',
          `\`done\` means a PR is open, but no PR closes this issue (closing keyword or branch name)${note}`,
          urls(partial),
        );
      } else if (s.open.length === 0 && s.merged.length === 0) {
        add(
          'done-pr-closed-unmerged',
          'contradiction',
          `every linked PR (${refs(s.closedUnmerged)}) was closed without merging; move back to \`in progress\` or \`blocked\``,
          urls(s.closedUnmerged),
        );
      } else if (finishedOnMain) {
        add(
          'done-merged-to-main',
          'warning',
          `linked PR ${refs(s.onMain)} is on \`${main}\`; \`shipped\` applies`,
          urls(s.onMain),
          { from: 'done', to: 'shipped' },
        );
      } else if (finishedOnDev) {
        add(
          'done-awaiting-promotion',
          'info',
          `PR ${refs(s.devOnly)} merged into \`${dev}\`, not yet on \`${main}\`; \`done\` stays correct`,
          urls(s.devOnly),
        );
      }
      break;
    case 'shipped':
      if (s.open.length > 0) {
        add(
          'shipped-pr-still-open',
          'warning',
          `labelled \`shipped\` while linked PR ${refs(s.open)} is still open`,
          urls(s.open),
        );
      }
      if (s.devOnly.length > 0 && s.onMain.length === 0) {
        add(
          'shipped-not-on-main',
          'contradiction',
          `\`shipped\` means on \`${main}\`, but PR ${refs(s.devOnly)} is only on \`${s.devOnly[0].base}\``,
          urls(s.devOnly),
          { from: 'shipped', to: 'done' },
        );
      } else if (s.merged.length === 0) {
        add(
          'shipped-without-merged-pr',
          issue.state === 'open' ? 'warning' : 'info',
          'labelled `shipped` but no merged PR links this issue; evidence is missing',
        );
      }
      break;
    case 'in progress':
      if (s.openReady.length > 0) {
        add(
          'in-progress-with-open-pr',
          'warning',
          `PR ${refs(s.openReady)} is open and ready; \`done\` applies once a PR is open`,
          urls(s.openReady),
          { from: 'in progress', to: 'done' },
        );
      }
      break;
    case 'none':
      if (issue.state === 'open' && s.open.length > 0) {
        add(
          'claim-missing',
          'warning',
          `open PR ${refs(s.open)} works on this issue but it carries no state label`,
          urls(s.open),
          { from: 'none', to: 'done' },
        );
      }
      break;
    default:
      break;
  }

  if (ACTIVE.has(s.state) && s.open.length === 0 && (finishedOnMain || finishedOnDev)) {
    const to = finishedOnMain ? 'shipped' : 'done';
    const prs = finishedOnMain ? s.onMain : s.devOnly;
    add(
      'stale-active-label',
      'warning',
      `labelled \`${s.state}\` but PR ${refs(prs)} already merged (${finishedOnMain ? `on \`${main}\`` : `into \`${dev}\` only`})`,
      urls(prs),
      { from: s.state, to },
    );
  }
  if (ACTIVE.has(s.state) && issue.state === 'open' && issue.assignees.length === 0) {
    add(
      'active-without-assignee',
      'warning',
      `labelled \`${s.state}\` with no assignee; claims need an owner`,
    );
  }
  if (
    issue.state === 'open' &&
    issue.reopened &&
    (s.state === 'done' || s.state === 'shipped') &&
    s.open.length === 0
  ) {
    add(
      'reopened-with-finished-label',
      'contradiction',
      `reopened but still labelled \`${s.state}\` with no open PR; pick the label for the work that remains`,
    );
  }
  if (
    issue.state === 'closed' &&
    s.merged.length > 0 &&
    s.onMain.length === 0 &&
    s.devOnly.length > 0
  ) {
    add(
      'closed-before-main',
      'warning',
      `closed while PR ${refs(s.devOnly)} is only on \`${dev}\`; it is not shipped until it reaches \`${main}\``,
      urls(s.devOnly),
    );
  }
  if (issue.state === 'open' && s.state === 'shipped' && finishedOnMain) {
    add(
      'shipped-still-open',
      'info',
      'on `main` and labelled `shipped`; closing is a human decision, this tool never closes issues',
      urls(s.onMain),
    );
  }

  if (area === policy.deploy?.area && s.state !== 'none' && s.onMain.length > 0 && issue.deploy) {
    deployFindings(issue, s, add);
  }
  return out.sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity));
}

function deployFindings(issue, s, add) {
  const { build, containsMerge, smoke } = issue.deploy;
  const evidence = urls(s.onMain);
  if (!build) {
    add(
      'deploy-unknown',
      'info',
      'merged to `main`; the deployed build reports no SHA, so deploy state is unknown',
      evidence,
    );
  } else if (containsMerge === false) {
    add(
      'merged-not-deployed',
      'info',
      `merged to \`main\` but deployed build ${build.slice(0, 7)} does not contain it`,
      evidence,
    );
  } else if (containsMerge === null) {
    add(
      'deploy-unknown',
      'info',
      `could not compare the merge with deployed build ${build.slice(0, 7)}`,
      evidence,
    );
  } else if (!smoke) {
    add(
      'deployed-unverified',
      'info',
      `deployed build ${build.slice(0, 7)} contains the merge, but no passing live smoke run exists for that build`,
      evidence,
    );
  } else {
    add(
      'deployed-smoke-verified',
      'info',
      `deployed build ${build.slice(0, 7)} contains the merge and passed the live smoke run`,
      [...evidence, smoke],
    );
  }
}

/** Evaluate every issue; returns a flat finding list. */
export function evaluateAll(issues, policy) {
  return issues.flatMap((issue) => evaluate(issue, policy));
}

/** Whether the policy allows a proposal's transition for that rule. */
export function allowed(finding, policy) {
  if (!finding.proposal) return false;
  const { from, to } = finding.proposal;
  return policy.allowedTransitions.some(
    (t) => t.from === from && t.to === to && (t.rules ?? [finding.rule]).includes(finding.rule),
  );
}
