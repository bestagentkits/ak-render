#!/usr/bin/env node
// Reconcile issue state labels with linked PRs, merge target and, for cloud
// work, the deployed build. Dry run by default: it reads GitHub and the public
// /v1/version endpoint and prints a report. See docs/issue-state.md.
//
// Usage:
//   node scripts/issue-state.mjs [--since-days 30 | --all] [--json out.json]
//   node scripts/issue-state.mjs --issue 99            claim check before starting work
//   node scripts/issue-state.mjs --apply [--log out.json]   allowed transitions only
//   node scripts/issue-state.mjs --revert log.json --apply
//   options: --repo owner/name, --policy path, --fail-on contradiction|warning
// Token: GITHUB_TOKEN or GH_TOKEN.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { apply, plan, revert } from './issue-state/apply.mjs';
import { client, collect, deployEvidence } from './issue-state/github.mjs';
import { renderClaimCheck, renderReport } from './issue-state/report.mjs';
import { areaOf, evaluate } from './issue-state/rules.mjs';

function parseArgs(argv) {
  const opts = {
    sinceDays: 30,
    all: false,
    apply: false,
    policy: '.github/issue-state-policy.json',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      return v;
    };
    if (arg === '--apply') opts.apply = true;
    else if (arg === '--all') opts.all = true;
    else if (arg === '--since-days') opts.sinceDays = Number(value());
    else if (arg === '--issue') opts.issue = Number(value());
    else if (arg === '--json') opts.json = value();
    else if (arg === '--log') opts.log = value();
    else if (arg === '--revert') opts.revert = value();
    else if (arg === '--repo') opts.repo = value();
    else if (arg === '--policy') opts.policy = value();
    else if (arg === '--fail-on') opts.failOn = value();
    else throw new Error(`unknown option ${arg}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const policy = JSON.parse(readFileSync(opts.policy, 'utf8'));
  const repo = opts.repo ?? process.env.GITHUB_REPOSITORY ?? 'bestagentkits/ak-render';
  const gh = client({ token: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN, repo });
  const runUrl = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;

  if (opts.revert) {
    const log = JSON.parse(readFileSync(opts.revert, 'utf8'));
    if (!opts.apply) {
      console.log(
        `Dry run: would revert ${log.filter((e) => e.status === 'applied').length} transitions. Add --apply.`,
      );
      return;
    }
    const out = await revert(gh, log, policy);
    for (const e of out)
      console.log(
        `#${e.issue} ${e.to} -> ${e.from}: ${e.status}${e.reason ? ` (${e.reason})` : ''}`,
      );
    return;
  }

  const since = new Date(Date.now() - opts.sinceDays * 864e5).toISOString();
  const { issues, onBranch } = await collect(gh, policy, {
    since,
    all: opts.all,
    ...(opts.issue ? { numbers: [opts.issue] } : {}),
  });

  let deploy = null;
  const cloud = issues.filter(
    (i) => areaOf(i, policy) === policy.deploy?.area && i.prs.some((pr) => pr.onMain),
  );
  if (cloud.length > 0) {
    deploy = await deployEvidence(gh, policy);
    for (const issue of cloud) {
      const merged = issue.prs.filter((pr) => pr.onMain && pr.mergeSha);
      let containsMerge = null;
      if (deploy?.build) {
        const results = await Promise.all(merged.map((pr) => onBranch(pr.mergeSha, deploy.build)));
        containsMerge = results.includes(null) ? null : results.every(Boolean);
      }
      issue.deploy = { build: deploy?.build ?? null, containsMerge, smoke: deploy?.smoke ?? null };
    }
  }

  const findings = issues.flatMap((issue) => evaluate(issue, policy));
  if (opts.issue) {
    const issue = issues[0];
    if (!issue) throw new Error(`#${opts.issue} is not an issue in ${repo}`);
    const check = renderClaimCheck(issue, findings, policy);
    process.stdout.write(check.text);
    process.exitCode = check.claimed ? 3 : 0;
    return;
  }

  const writes = plan(findings, policy);
  let log;
  if (opts.apply) {
    const snapshot = new Map(issues.map((i) => [i.number, i.labels]));
    // The log is written after every entry and again at the end, so a crash
    // part way still leaves what was applied for --revert.
    const save = (entries) => {
      if (opts.log) writeFileSync(opts.log, `${JSON.stringify(entries, null, 2)}\n`);
    };
    let progress = [];
    try {
      log = await apply(gh, writes, snapshot, policy, {
        ...(runUrl ? { runUrl } : {}),
        onEntry: (entries) => {
          progress = entries;
          save(entries);
        },
      });
    } finally {
      save(log ?? progress);
    }
    if (log.some((e) => e.status === 'failed')) process.exitCode = 1;
  }
  const report = renderReport({
    repo,
    issues,
    findings,
    plan: writes,
    deploy,
    mode: opts.apply ? 'write' : 'dry run',
    log,
  });
  process.stdout.write(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (opts.json) {
    writeFileSync(
      opts.json,
      `${JSON.stringify({ repo, deploy, issues, findings, plan: writes, log: log ?? null }, null, 2)}\n`,
    );
  }
  const fail = { contradiction: ['contradiction'], warning: ['contradiction', 'warning'] }[
    opts.failOn
  ];
  if (fail && findings.some((f) => fail.includes(f.severity))) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`issue-state: ${error.message}`);
  process.exitCode = 2;
});
