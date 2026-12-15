# Issue state reconciliation

`AGENTS.md` owns what the state labels mean: one of `in progress`, `blocked`,
`in review`, `done` (a PR is open) and `shipped` (merged to `main`). This
document does not redefine them. It describes the reporter that checks issues
against that rule and the evidence it reads.

- Script: [`scripts/issue-state.mjs`](../scripts/issue-state.mjs), rule engine in
  [`scripts/issue-state/rules.mjs`](../scripts/issue-state/rules.mjs).
- Policy: [`.github/issue-state-policy.json`](../.github/issue-state-policy.json)
  (state labels, branches, areas, deploy endpoint, allowed transitions).
- Workflow: [`.github/workflows/issue-state.yml`](../.github/workflows/issue-state.yml)
  (daily dry run, manual dispatch).

## What it reads

| Evidence | Source |
| --- | --- |
| Issue state, labels, assignees, reopen history | REST issue and timeline |
| Linked PRs | Timeline cross-references, plus every open PR whose head branch is `<type>/<issue>-<slug>` even when it never mentions the issue (open PRs are listed once per run). A PR counts as linked when its title or body uses a closing keyword for the issue (`Closes #12`, also in lists such as `Closes #11, #12 and #13`) or its branch is `<type>/<issue>-<slug>`. `Refs #12` / `Part of #12` is a partial reference and never counts as finishing the issue. |
| Merge target | The PR base. PRs merge into `dev`; a merge is on `main` when the compare endpoint shows its merge commit is an ancestor of `main` (the API form of `git merge-base --is-ancestor`), or of the head of a merged `dev` → `main` promotion PR (all pages, newest first, stopping at the first match). A merge that no promotion head contains is `unknown` when it is older than the latest promotion or a compare failed, and dev-only only when it merged after the latest promotion, so `shipped` → `done` is proposed only when the commit provably has not reached `main`. |
| Deployed cloud build | The public, unauthenticated `GET https://render.agentkit.best/v1/version` (`build`). No token is sent there. |
| Smoke evidence | A successful `cloud-deploy.yml` run on that exact build SHA whose `Live smoke test` step passed. |

## Transition matrix

`shipped` means on `main` for every area. Deploy state is a separate, read-only
signal reported next to the label; it never changes a label and never closes an
issue.

| Area (from the title scope or labels) | `done` is valid when | `shipped` is valid when | Additional status reported |
| --- | --- | --- | --- |
| compiler (default) | a linked PR is open, or merged into `dev` and not yet on `main` | every linked PR is merged and on `main` | none |
| cloud (`cloud`, `mcp`, `remote`, `worker` scopes) | same | same | `merged-not-deployed`, `deployed-unverified`, `deployed-smoke-verified` |
| design (`design`, `theme`, `gallery`, `visual` scopes) | same | same | none |
| docs (`docs:` type or `documentation` label) | same | same | none |
| ops (`ops`, `ci`, `build`, `release` types) | same | same | none |

**Verified deployed** (cloud only): the deployed build from `/v1/version`
contains the merge commit, and a `cloud-deploy.yml` run on that build passed its
live smoke step. The reporter states this as evidence with links; it is not a
production sign-off, and nothing here claims one.

An open issue labelled `done` with an open PR is normal. A merge into `dev` keeps
`done` until the promotion reaches `main`. Closing an issue is always a human
decision; the reporter only notes when one looks ready (`shipped-still-open`)
or was closed early (`closed-before-main`).

## Rules

Severity `contradiction` breaks the label rule outright, `warning` is likely
stale, `info` is a status note. Rules with a proposal can be applied only when
the policy lists that transition.

| Rule | Severity | Proposal |
| --- | --- | --- |
| `multiple-state-labels` | contradiction | none: a human picks |
| `done-without-pr`, `done-pr-closed-unmerged` | contradiction | none |
| `shipped-not-on-main` | contradiction | `shipped` → `done` |
| `reopened-with-finished-label` | contradiction | none |
| `done-merged-to-main` | warning | `done` → `shipped` |
| `in-progress-with-open-pr` | warning | `in progress` → `done` |
| `stale-active-label` | warning | to `done` or `shipped` (not allowed by default) |
| `claim-missing` | warning | `none` → `done` (not allowed by default) |
| `shipped-pr-still-open`, `active-without-assignee`, `closed-before-main` | warning | none |
| `done-awaiting-promotion`, `shipped-still-open`, `shipped-without-merged-pr`, `merge-target-unknown`, deploy notes | info | none |

## Running it

```bash
node scripts/issue-state.mjs                 # open issues + closed in the last 30 days, dry run
node scripts/issue-state.mjs --all --json r.json
node scripts/issue-state.mjs --issue 99      # claim check; exit 3 when already claimed
```

It needs `GITHUB_TOKEN` (or `GH_TOKEN`) with read access. Run the claim check
before taking an issue: it lists the current state labels, assignees and every
open PR that references the issue.

## Write mode

Write mode needs both `--apply` and a transition listed in the policy's
`allowedTransitions`. In the workflow it runs only from a manual dispatch with
`apply` checked, in a separate job that is the only one granted `issues: write`.

- At most one transition per issue and `maxMutationsPerRun` per run.
- Compare-and-set: the live state labels must still equal the snapshot, so a
  concurrent change by another agent wins and the transition is skipped.
- Each transition swaps one state label (the new label is added before the old
  one is removed, so the issue never loses its state label) and posts one
  comment with the evidence links and a hidden marker; a second run finds the
  marker and does nothing.
- A failing write is logged as `failed` with the steps that landed, its label
  change is rolled back, and the run continues with the next entry; the run
  then exits 1.
- If an earlier transition on the issue was reverted or undone by hand, it is
  not applied again (no label churn).
- `--log log.json` records what changed, rewritten after every entry and once
  more when the run ends, even on a crash; `node scripts/issue-state.mjs --revert
  log.json --apply` restores the previous labels when nobody has changed them
  since and marks the comment as reverted. The workflow uploads the log as an
  artifact.
- It never closes or reopens an issue, and never writes a deploy claim.
