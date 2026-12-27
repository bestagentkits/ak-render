# Review an artboard task

This optional, local P4 workflow lets two agents propose changes to different artboards in one
`.akdesign` file. The file stays authoritative. Each task branch stores an immutable batch of
commands under one [CLI grant](canvas-agent.md), with its own base revision and provenance.
A person reviews the exact result on the current file before deciding to merge. No service,
scheduler, network access, Cloud upload, Studio session or MCP extension is required.

## Who runs what

A person runs `canvas grant`. A trusted host such as Dewee can schedule workers, pass them the
assigned inputs and submit their JSON through `task propose`. Keep review, merge, rollback,
cancellation and the shell with the human operator. The host must authenticate the agent,
bind the file, identity and grant to the job, and pass arguments directly without evaluating
worker output as a shell command. Give a worker only the fields it needs. Validate every answer
before starting another step. No worker output can confirm a write through the proposal JSON.

**These grants do not sandbox a process.** The two labels identify work for the operator.
They cannot prove who ran a command. A process with the operator's file and shell access could
grant itself access, run approval commands or edit the file directly. Other existing grants keep
their own permissions. Task grants cannot be used for ordinary `preview`, `variants` or `apply`.
The local MCP tool and hosted services cannot create grants or drive task approvals.

## Example

Work on a copy of [two-offers.akdesign](../fixtures/canvas/tasks/two-offers.akdesign).
For the following shell example use an installed CLI or a local build. The helper `jq` reads
JSON fields. The test below needs no shell helpers.

```bash
set -eu
file="$(mktemp -d)/cards.akdesign"
cp fixtures/canvas/tasks/two-offers.akdesign "$file"
a=$(ak-render canvas grant "$file" --ids board-a --allow content --agent writer-a --task headline-a)
b=$(ak-render canvas grant "$file" --ids board-b --allow content --agent writer-b --task headline-b)
ga=$(printf '%s' "$a" | jq -er .grant.id)
gb=$(printf '%s' "$b" | jq -er .grant.id)
base=$(printf '%s' "$a" | jq -er .grant.task.baseRevision)
test "$base" = "$(printf '%s' "$b" | jq -er .grant.task.baseRevision)"
ak-render canvas task propose "$file" --grant "$ga" --agent writer-a --task headline-a --revision "$base" \
  --args '{"ops":[{"type":"set","id":"title-a","props":{"text":"New A"}}]}'
ak-render canvas task propose "$file" --grant "$gb" --agent writer-b --task headline-b --revision "$base" \
  --args '{"ops":[{"type":"set","id":"title-b","props":{"text":"New B"}}]}'
ak-render canvas task status "$file" --grant "$gb"
review=$(ak-render canvas task review "$file" --grant "$ga")
printf '%s' "$review" | jq .
```

Read the complete `ops`, `changes` (before and after), `dependencies`, related effects
(`also`, `hidden`), `head` and `task.resultRevision`. Related effect lists have the same
bounds as agent previews. For example, to accept only A and decline B, run the following
commands after that decision.

```bash
digest=$(printf '%s' "$review" | jq -er .review)
ak-render canvas task cancel "$file" --grant "$gb" --yes
receipt=$(ak-render canvas task merge "$file" --grant "$ga" --review "$digest" --yes)
printf '%s' "$receipt" | jq .
```

To undo that merge, while its result is still current, run the next command separately.

```bash
merged=$(printf '%s' "$receipt" | jq -er .head)
ak-render canvas task rollback "$file" --grant "$ga" --revision "$merged" --yes
```

## Rules and failure handling

- Grant exactly one top-level artboard with `--ids`, both `--agent` and `--task`, and preferably
  the smallest `--allow` set. Each label starts with an ASCII letter or digit, followed by up to
  63 ASCII letters, digits, dots, underscores or dashes. Each new grant ID starts a distinct
  branch. Omit `--shared` and `--once`. A task is already single-use. `--dry-run` only checks
  the grant request.
- Submit one batch of 1–100 `set` operations at the grant's original revision through
  `--args` or `--args-file`. Set fields of existing layers, including permitted instance
  overrides. Structural edits, shared definitions, changing component targets, widget
  references or locks are outside this workflow. The usual class, lock, override, covering
  and indirect effect checks apply to the forward and undo commands. Locks always win.
  The command batch, stored edits with their inverse and dependency fingerprints, and
  complete review must each fit 48 KiB. Split larger jobs before granting them.
- An edit of either artboard can depend on another layer. The fixture's path runs from
  `badge-a` or `badge-b` through `badge`, `inner-chip` and `chip` to `accent` and its alias
  `brand`. If a person changes `brand` after the proposals, both reviews or merges return
  `DOC_CONFLICT` with `token:brand` in `conflicts`. The read set includes the whole assigned
  board, every reachable component subtree, tokens in old and proposed fields, aliases in
  **all** modes, active mode, root order, assets and libraries. Navigation targets are not
  dependencies. A read never grants write access. Cancel and request new assignments
  based on the human edit.
- A different artboard's unrelated edit permits a new review. The original base stays
  visible. A stale approval cannot merge. Review again on the new head and decide explicitly.
  Review and merge rerun the checks. Writes share the local Studio file lock and guarded
  save path. Revisions identify content. There is no automatic merge or network coordination.
- The grant ID identifies the single proposal. Submitting it again identically while pending
  returns `replay: true`. Substituting other edits is refused. Confirmed merge, rollback and
  cancellation retries never write twice. Cancellation and rollback close the branch.
  Rollback checks the merged revision, runs inverse commands and requires the exact head
  the reviewer saw before the merge. Later edits, including new locks, prevent rollback.
- `task status` and `canvas grants` show provenance, timestamps, phases and revisions.
  The phases progress from `open` to `proposed`, `reviewed` and `merged`, with terminal
  `cancelled` or `rolled-back` outcomes. An interrupted `merging` or `rolling-back` write
  can recover a matching receipt. An ambiguous result blocks writes. Inspect the file
  before revoking or starting a new assignment. A review digest binds approval to the
  grant, proposal, current revision and result. It is not an identity credential.
- Commands and inverse data can contain private content. Local records remain under
  `~/.local/state/ak-render/canvas-agent/tasks/` until a person uses
  `ak-render canvas revoke <file> --grant <id>`. This removes the task, including its
  history and rollback authority. It leaves the design untouched. Keep any required
  receipts privately before revocation. Avoid logging file contents or review responses.
- The CLI returns JSON for success (exit 0) and refusals (exit 1). Invalid usage exits 2.
  A conflict requires a human decision. Never turn a failed review into an automatic retry
  with the latest revision.

## Reproduce the checks

```bash
pnpm exec vitest run --maxWorkers 1 tests/unit/canvas-agent-tasks.test.ts
```

The test uses a temporary home and copies of the checked-in fixture. It submits both agents'
commands, changes the shared token between review and approval, checks both refusals, then
approves only a fresh A proposal and restores the exact human-edited design. Other cases
cover disjoint changes, nested overrides, inactive modes, a newly referenced token, revocation,
stale approvals, concurrent retries and interrupted saves.
