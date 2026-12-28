# Canvas release matrix

**NO GO for the first stable Design and Graphics release.** This is the
[P0–P3 contract](https://github.com/bestagentkits/ak-render/issues/247)
for #264. The open checks below require evidence beyond a headless browser.
P4 work, including cloud collaboration, is outside this decision.

## Reproduce on the candidate

Start with a clean checkout. The reference environment is Linux x64,
Node 22.24.0, the locked pnpm dependencies, Playwright Chromium 153.0.8010.12
and Poppler's `pdftotext` on PATH for the print test. Use a machine with
WebGL2, including software GL for the simulated context loss.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm canvas:matrix
```

The last command builds the checkout and checks generated Canvas runtime,
font metrics and page editor. It runs [selected unit files and browser
cases](../scripts/canvas-matrix-suites.mjs) with one worker. It uses
local fixtures, opens real files offline and makes no release, upload or
deployment. It never installs the experiment. Keep the printed
`out/canvas-matrix-*/` directory with the candidate, including
`matrix.md`, `matrix.json`, raw `unit.json` and `browser.json`, logs,
the ordinary page and any failure traces. Check the Git SHA, tool versions
and SHA-256 digests before attaching evidence. Paths in runner reports can
identify a local checkout.

| Exit | Decision |
| --- | --- |
| 1 | NO GO. A check failed, a process failed, or a required test is missing, skipped, duplicated, retried or incomplete. Inspect the named suite and log. |
| 2 | NO GO. Automated checks passed but required evidence is pending or the checkout changed. This is expected while the open checks below remain. |
| 0 | Ready for independent release review only after every required row has evidence. |

An interrupted run or absent report cannot authorize a release. The command
starts a new directory each time. It accepts no overrides or imported pass
flags. When real measurements arrive, add their validation and replace the
corresponding blocker in a reviewed change. Keep any failed measurements.

## What the automated rows establish

| Phase | Surface | Evidence and limits |
| --- | --- | --- |
| P0 · #249 #250 | Backend | The [spike](../experiments/canvas-openpencil/results/) accepted a locked edit and changed one ID. The matrix checks that the rejected backend stays outside the published dependencies. AK owns the model and commands. Studio uses SVG. |
| P1 · #248 #253 | Native source | Five [native files](../fixtures/canvas/) retain every field and serialize identically after reopening. Tests cover migrations, deterministic asset packages, atomic refusal of mixed edits, locks and stale revisions. |
| P1 · #251 #252 #254 #256 | [Local Studio](canvas-studio.md) | Keyboard focus and locking, reload after an external change, repeated draft recovery, layout goldens, editable paths, bundled font metrics and simulated Telex/VNI composition. |
| P1 · #255 | [Frame export](canvas-export.md) | Per-layer accounting, public HTML without scripts or requests, and CLI format output with its loss reports. Review the reports before sharing artwork. |
| P2 · #257 #259 | Libraries and [CLI/MCP](canvas-agent.md) | Retained library fonts and pictures. Only the CLI creates grants. They scope edits and provide no sandbox. Locks win. Both interfaces refuse a mixed batch and reject applying a proposal after a new lock, preserving the file. |
| P2 · #258 | [Exchange experiment](../experiments/canvas-openpencil/exchange/README.md) | The pinned report accounts for 476 records in 21 files. 232 remain source only. Twenty edits are visible and one mask stays locked. Prototype reactions were lost upstream. Zero pixel changes on AK reopen measure AK projections only. Public Figma exchange stays closed. |
| P2 · #262 | [Pinned frames](canvas-bridge.md) | Refresh only the page requested. Public decks omit private names and hidden layers. Decks reject widget mappings. |
| P3 · #260 | [Embedded SDK](canvas-sdk.md) | Independent mounts and histories, host undo isolation, permissions, lock refusal, hidden ancestor checks and cleanup after disposal. |
| P3 · #261 | [Standalone HTML](canvas-export.md#editable-html) | Edit, download, reopen and print from disk. A picker test double writes a real file. Pending text stays out of print. Denial, cancellation and aborted writes retain work. The editable copy contains private source. Publish one frame with `--format html`. |
| P3 · #263 | [Stage profile](canvas-profile.md) | Verify matched historical conditions, metrics and PNGs for 100, 1,000, 5,000 and 20,000 layers. Exercise SVG with WebGL disabled and simulate loss of a separate WebGL context. |
| P3 · #264 | Ordinary page | Compare all 32 page fixtures with the [pre-SDK hashes](artifacts/canvas-pages.json) at `87a15be`, both default and `editable: false`. The baseline totals 5,025,311 bytes. Reject editor markers and runtime prefixes. A minimal page also pins the entire reader script and has zero scripts without its theme switch. The check concerns HTML delivered to the reader. |

An intentional change to a reader script, compiler version or fixture can
change the ordinary page hashes. Compare the old and proposed outputs, check
editor exclusion separately and review every changed hash before replacing
the baseline. Never regenerate expected hashes from a failing run alone.

## Open checks

Attach the candidate SHA, reproducible input, browser and OS versions,
hardware, actions, expected and actual results and independent review for
each open item. Record the exact scope supported by those runs.

- **P0** · [ADR 0009](adr/0009-canvas-backend.md) is proposed. Record the
  owner's decision on the backend and format.
- **P1** · Follow the [native input procedure](canvas-text.md#not-verified-here).
  Confirm Telex and VNI with real OS keyboards, selection, style, links,
  undo and reopen. Check focus, tab order and keyboard-only editing.
  Chromium CDP does not exercise the OS input method. Firefox, Safari,
  iOS and Android remain unverified.
- **P2** · Supply ten designer-authored Figma files with provenance and
  permission. Compare per-layer losses, real destination editing and
  clipboard exchange both ways. Ten synthetic files, ten converter samples
  of uncertain origin and one upstream Figma fixture cannot cover this.
- **P3** · Test a real desktop file picker with a new file, denied access,
  cancellation and download fallback. Verify the original stays byte
  identical and the new copy opens offline.
- **P3** · [Repeat the profile](canvas-profile.md#reproduce) on a physical
  GPU and record its renderer, driver, power mode and recovery. At 1,000
  layers require 60 FPS and p95 frame interval at most 16.7 ms. The
  historical Linux SwiftShader run reached 56.69 FPS and 16.8 ms p95.
  It missed the target. It predates #454 and #455 and cannot establish
  current hardware performance.

## Migration and rollback

1. Preserve an untouched native file and any linked libraries, assets and
   local drafts. Follow the [format policy](design-files.md#format-policy).
   Open a copy, use the versioned migrations and refuse unknown newer
   versions. Check IDs, lock scopes, fonts and reports before saving
   separately. Reopen offline and compare the canonical design.
2. Stop distribution immediately on corruption, silent loss, lock bypass,
   out-of-scope edits, private output or any core regression. Retain the
   failed artifacts privately. Revoke outstanding agent grants and freeze
   writes to affected copies.
3. Restore the last known-good tool and its compatible backup together.
   Keep newer files and unsaved work separate. Never downgrade by editing a
   version number or reconstruct a source from a published frame. Revert the
   affected change through review and repeat the matrix on the replacement.
   The [release policy](release-policy.md) and explicit release approval
   still apply.
