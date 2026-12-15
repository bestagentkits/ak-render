# Quality Gate Protocol (QGP) adapter

`audit-ui` and `audit-motion` can return a QGP receipt next to their usual
report. The receipt says what was checked, against which artifact and policy,
which states were covered and which were not, and what the verdict is. A
caller (an agent, CI, a publish step) can then gate on one verdict instead of
re-reading findings, and can tell an honest pass from a run that never looked.

QGP is opt-in. Without a `qgp` argument, a `--qgp*` flag or a project policy
file, both audits return exactly the report they returned before.

## Contract status

AgentKit's Quality Gate Protocol is defined as an epic, not as a published
schema. This adapter implements a versioned local draft of it:

| Field | Value |
| --- | --- |
| `protocol` | `qgp/1` |
| `schema` | `ak-render.qgp-receipt/1` ([JSON Schema](../schema/qgp-receipt.v1.json)) |
| `contract` | `draft` |

The draft keeps the epic's objects (subject, evaluator, check plan, finding,
receipt, policy, override) and its rules: activation, enforcement and strategy
are separate settings; execution state (`completed`, `error`, `cancelled`,
`skipped`) is separate from the verdict (`pass`, `fail`, `inconclusive`,
`skipped`); an unknown cost is `null`, never `0`; findings are never averaged
into a score. When AgentKit publishes the protocol, the adapter changes its
`schema` and `contract` values, so a consumer can refuse a draft receipt.

Conformance fixtures live in [`fixtures/qgp/`](../fixtures/qgp/):
`pnpm qgp:generate` rewrites them from the current build and `pnpm qgp:check`
fails when they drift.

## Turning it on

| Surface | How |
| --- | --- |
| CLI | `ak-render audit-ui page.yaml --qgp publication --json`, `ak-render motion audit page.yaml --qgp on` |
| MCP (local and remote) | `qgp` argument on `audit-ui` and `audit-motion`: a mode or profile name, or a policy object |
| Project | an `ak-render.qgp.json` policy file in the working directory (or `--qgp-config <file>`) |
| Library | `auditUi(spec, { qgp: { invocation, project, host, grant } })`, `auditMotionWithQgp(input, { qgp })` |

The shorthand values are `off`, `on`, `observe`, `enforce` and a profile name.

## Profiles

A profile fills defaults; it never overrides a field a layer sets explicitly.

| Profile | Preset | Adds |
| --- | --- | --- |
| `quick` | quick | nothing, no browser |
| `publication` | publication | real-browser checks at 375, 768 and 1440 px, light and dark, no-JS, reduced motion, print |
| `editorial` | publication | the editorial rubric |
| `motion-state` | publication | state coverage (below) |
| `custom` | quick | only what the policy names |

An explicit `preset` or `rubric` argument still wins over the profile.

## Policy layers

Layers resolve in this order, later layers winning: `foundation` (this
build's defaults), `host` (the trusted caller), `project`
(`ak-render.qgp.json`), `invocation` (this call).

- A field a layer sets explicitly beats any profile, so `activation: off` or a
  rule set to `off` survives a profile change.
- The host may `lock` fields. A lower layer that sets a locked field is refused
  with a policy error.
- Locking `enforcement` or `failOn` locks the gate: a lower layer may then
  tighten it but never weaken it. Turning QGP off, `observe`, a lower `failOn`,
  a rule lowered or turned off (or reset with `null` to a lower severity), a new
  `allow` entry, `states.enabled: false`, or a profile that drops the browser
  preset or the rubric is refused with a policy error, from the project layer as
  well as the invocation.
- On MCP (local and remote) the project layer is a floor: the tool call's
  `qgp` may only tighten it, by the same test. A call that tries to weaken it is
  refused as a bad argument naming the field. The caller of a tool is not a
  trusted actor, so it gets no silent override either.
- In `rules`, `null` removes an earlier layer's setting and `off` turns the rule
  off. A policy severity can raise or lower a finding, but an advisory finding
  never becomes an error.
- An unknown field or rule id is an error, never ignored.
- `allow` accepts a finding on purpose. Each entry needs a `reason`, and may
  narrow to a `rule`, `path`, `nodeId` or `state` (a state id or a prefix such
  as `motion:`). An allowed finding is reported as `intentional`, not dropped.

```json
{
  "profile": "custom",
  "enforcement": "enforce",
  "failOn": "warning",
  "allow": [
    { "rule": "ui/wide-table", "nodeId": "wide", "reason": "reference table, read on desktop" },
    { "rule": "qgp/untested", "state": "live:", "reason": "3D scenes have their own export test" }
  ]
}
```

## Verdicts and enforcement

| Verdict | When |
| --- | --- |
| `pass` | the run completed, nothing blocks, and every planned check and state ran (or is allowed untested) |
| `fail` | a finding at or above `failOn` that is not allowed |
| `inconclusive` | the run stopped, a check the profile needs did not run, or a state is untested and not allowed |
| `skipped` | QGP was on but the audit did not run |

`enforcement: observe` (the default) reports the verdict and never changes the
exit code beyond the usual `--fail-on` gate. That gate reads a reused report
only when its seal verifies (see [Incremental runs](#incremental-runs)), so a
hand-written `--qgp-previous` cannot change it. Under `enforce`, the CLI exit code
is the QGP decision: 1 for anything except `pass`. `--fail-on` maps to the
policy's `failOn` unless a layer sets one.

An override turns a `fail` into a passing decision without editing the
receipt: `--qgp-override-by <actor> --qgp-override-reason <text>` on the CLI, or
`qgpOverride` in the library. It records the actor, the reason, the receipt it
covers and an optional expiry. MCP tools never accept an override: the caller
of a tool is not a trusted actor.

## Receipts

A receipt carries the subject (artifact digest, spec digest, compiler version,
theme), the evaluator (rules digest, preset, rubric, where it ran, network
`blocked` or `none`), the policy digest, the environment, coverage, execution,
verdict, a verdict per domain (`ui`, `editorial`, `motion`, `vision`), finding
counts with the blocking and intentional findings, dependency digests, and a
`sha256` digest over all of it.

`verifyQgpReceipt(receipt, { html, policyDigest, findings })` refuses a receipt
whose digest does not match its body, whose artifact changed since the audit,
whose policy differs, whose browser evidence has expired (publication receipts
live 24 hours; quick receipts carry no time and do not expire), that contradicts
itself (a `pass` without complete coverage, a blocking count that does not match
its list or verdict, a failing domain under a non-failing verdict), or whose
findings digest does not match the report's `findings`.

What the digest does **not** do: it is an unkeyed SHA-256, so it detects an
accidental or inconsistent edit, not a forgery. Anyone who can write the report
can change it and recompute every digest. Authenticity needs a host key: give
`receiptKey` (library) or set `AK_RENDER_QGP_KEY` (CLI, at least 32 characters,
never printed), and the envelope carries `seal`, an HMAC-SHA256 of the receipt
digest under that key. Only a holder of the key can produce a valid seal; the
seal says nothing to someone who does not hold it. The environment records honestly what is not pinned:
the clock is `unpinned`; timezone `UTC`, locale `en-US` and embedded fonts are.

The envelope also reports `costs` (`preprocessingMs`, `browserMs`, `statesMs`,
`visionMs`, `visionCost`, `repairMs`), with `null` for anything not measured.

## State coverage

With `motion-state`, or `states: { enabled: true }`, the publication audit of a
Page Spec also opens the states a page hides on load, at 375 px in light:

| State id | What is sampled |
| --- | --- |
| `tab:<id>#<n>` | each tab after the first, then the first is restored |
| `disclosure:<id>#<n>` | an opened `details` or `aria-expanded` control |
| `dialog:<id>#<n>` | an opened dialog |
| `motion:<id>@start\|mid\|end` | the block's animations paused and seeked to that instant |
| `live:<id>@settled` | a 3D scene once `data-ak-3d-state` leaves `static`/`loading` |

Each sampled state is checked for sideways overflow (`ui/state-overflow`;
a warning at `@start`/`@mid`, where motion may travel), content that should be
visible and is not (`ui/state-hidden`) and a dialog drawn outside the viewport
(`ui/state-clipped`). Findings carry the `state` id.

Sampling is bounded by `states.max` (default 64 states), `states.maxPixels`
(default 64 phone viewports) and `states.timeMs` (default 15 s). When the budget
is short, states are ranked (dialogs and tabs first) and the rest are chosen by
`states.seed`, so the same seed picks the same states. A state that was not
sampled is listed under `coverage.states.untested` with its reason
(`budget:states`, `budget:pixels`, `budget:time`, `needs-browser`,
`scripts-disabled`, `not-settled`, `scroll-timeline`, ...), and an untested state
makes the verdict `inconclusive` unless the policy allows it
(`{ "rule": "qgp/untested", "state": "live:", "reason": "..." }`).

Motion is sampled at chosen instants, not frame by frame. HTML input runs
without scripts and has no Page Spec to list its states from, so with state
coverage on its receipt names the gap (`scripts-disabled`) and the verdict is at
best `inconclusive`, never `pass`. `audit-motion` does the same for HTML and for
a spec that does not compile.

## Incremental runs

`--qgp-previous <report.json>` (library: `previous`) passes the last report.
Before reusing anything the adapter checks it:

- the receipt verifies as above, including its findings digest against the
  report's findings;
- re-deriving the receipt from those findings under the **current** policy gives
  the same receipt, so a stored verdict is never taken on trust;
- the envelope's `seal` verifies under the host key (`AK_RENDER_QGP_KEY` on the
  CLI, `receiptKey` in the library). Without a key nothing is reused, under
  `observe` as under `enforce`: an unsealed report proves nothing about who
  wrote it, and under `observe` the `--fail-on` exit code would otherwise come
  from it;
- the report's `counts` and `complete`, which the seal does not cover, match
  the findings and execution the receipt binds. A reused report takes both from
  those, never from the stored report.

A report that fails any check is not reused (`incremental.reason` says why) and
everything runs again. That includes a file that is not a report at all (no
`qgp.receipt` object, or no `findings` list): it never makes the audit fail. It then compares dependency digests: a global digest (compiler, theme,
meta, state, datasets, policy) and one digest per block.

- Nothing changed: the previous report is reused (`incremental.basis: reused`),
  except under `strategy: direct`, which always re-runs.
- Some blocks changed: page-level browser checks re-run, and only the states of
  changed blocks are sampled again; the rest are listed as `reused`.
- The theme, compiler or policy changed: everything re-runs (`full`).

`audit-motion` always re-reads the spec and does not take a previous report.

## Without a browser

The remote MCP server without Browser Run, and any `quick` run, cannot do
browser checks. A profile that needs them still runs the quick checks and
returns `inconclusive` with the missing check named, never `pass`.
`audit-motion` is static: its score stays advisory and is not the verdict, and a
profile that needs the browser points at `audit-ui`.

## Vision (library only)

A host may plug in a vision evaluator through `qgp.vision` with a manifest
(`qgp-vision/1`: id, version, input kinds, region cap, abort support,
calibration threshold, paid). It runs only when the policy asks for vision,
the strategy is `adaptive`, the host grant allows it and the tenant consented.
An evaluator whose manifest does not declare `supportsAbort: true` is skipped
and never called, because a timeout could not stop its (possibly paid) request.
It sees only block-scoped regions around visual findings, is aborted by its
timeout, and adds advisory `vision/suspect` findings: they are counted in the
`vision` domain but never block, whatever `failOn` says. No CLI flag or MCP argument can turn it on.

## Migration and rollback

Nothing changes until you opt in. To roll back, drop the `qgp` argument or
`--qgp*` flags, set `"activation": "off"` in `ak-render.qgp.json`, or delete
that file. Benchmarks against the plain audit are in
[`docs/artifacts/qgp-baseline.md`](artifacts/qgp-baseline.md) (quick) and
[`docs/artifacts/qgp-baseline-browser.md`](artifacts/qgp-baseline-browser.md)
(publication against `motion-state`).
