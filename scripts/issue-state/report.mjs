// Markdown rendering of findings, the write plan and the claim check.
import { linkedPrs } from './rules.mjs';

export function counts(findings) {
  const out = { contradiction: 0, warning: 0, info: 0 };
  for (const f of findings) out[f.severity] += 1;
  return out;
}

export function renderReport({ repo, issues, findings, plan, deploy, mode, log }) {
  const c = counts(findings);
  const lines = [
    `## Issue state reconcile (${mode})`,
    '',
    `Repository \`${repo}\`: ${issues.length} issues checked, ${c.contradiction} contradictions, ${c.warning} warnings, ${c.info} notes.`,
  ];
  if (deploy) {
    lines.push(
      `Deployed cloud build: ${deploy.build ? `\`${deploy.build.slice(0, 12)}\`` : 'unknown'}${deploy.smoke ? ` (live smoke run: ${deploy.smoke})` : ' (no passing live smoke run for this build)'}.`,
    );
  }
  const titled = new Map(issues.map((i) => [i.number, i]));
  const headings = { contradiction: 'Contradictions', warning: 'Warnings', info: 'Notes' };
  for (const severity of ['contradiction', 'warning', 'info']) {
    const rows = findings.filter((f) => f.severity === severity);
    if (rows.length === 0) continue;
    lines.push('', `### ${headings[severity]} (${rows.length})`, '');
    lines.push(
      '| Issue | Area | Labels | Rule | Finding | Proposal |',
      '| --- | --- | --- | --- | --- | --- |',
    );
    for (const f of rows) {
      const issue = titled.get(f.issue);
      const labels = issue.labels.join(', ') || '-';
      const proposal = f.proposal ? `\`${f.proposal.from}\` → \`${f.proposal.to}\`` : '-';
      lines.push(
        `| #${f.issue}${issue.state === 'closed' ? ' (closed)' : ''} | ${f.area} | ${labels} | \`${f.rule}\` | ${f.message.replace(/\|/g, '\\|')} | ${proposal} |`,
      );
    }
  }
  lines.push('', '### Write plan', '');
  if (plan.length === 0) lines.push('No transition is both proposed and allowed by the policy.');
  for (const p of plan) lines.push(`- #${p.issue}: \`${p.from}\` → \`${p.to}\` (\`${p.rule}\`)`);
  if (log) {
    lines.push('', '### Applied', '');
    for (const e of log)
      lines.push(
        `- #${e.issue} \`${e.from}\` → \`${e.to}\`: ${e.status}${e.reason ? ` (${e.reason})` : ''}`,
      );
  } else {
    lines.push(
      '',
      'Dry run: nothing on GitHub was changed. Write mode needs `--apply` and a transition the policy allows.',
    );
  }
  return `${lines.join('\n')}\n`;
}

/** What someone about to start work on one issue must see first. */
export function renderClaimCheck(issue, findings, policy) {
  const state = issue.labels.filter((l) => policy.stateLabels.includes(l));
  const prs = linkedPrs(issue);
  const openPrs = issue.prs.filter((pr) => pr.state === 'open');
  const lines = [
    `#${issue.number} ${issue.title}`,
    `state: ${issue.state}; state labels: ${state.join(', ') || 'none'}; assignees: ${issue.assignees.join(', ') || 'none'}`,
    `open PRs referencing it: ${openPrs.map((pr) => `#${pr.number} (${pr.link}, ${pr.draft ? 'draft' : 'ready'})`).join(', ') || 'none'}`,
    `linked PRs: ${prs.map((pr) => `#${pr.number} ${pr.merged ? `merged into ${pr.base}${pr.onMain ? ', on main' : ''}` : pr.state}`).join('; ') || 'none'}`,
  ];
  for (const f of findings) lines.push(`${f.severity}: ${f.message}`);
  const claimed = openPrs.length > 0 || state.some((l) => l !== 'shipped');
  lines.push(claimed ? 'claimed: yes; coordinate on the issue before starting' : 'claimed: no');
  return { text: `${lines.join('\n')}\n`, claimed };
}
