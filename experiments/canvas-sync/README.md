# Review Canvas changes as a source diff

An opt-in, repository-only P4 experiment for [#268](https://github.com/bestagentkits/ak-render/issues/268).
It reads an edited snapshot and its [private import map](../canvas-import/README.md).
A reviewer can inspect a bounded literal diff, stage a copy, attach build and test
evidence, or restore a fresh copy of the original files. The source project stays
untouched. There is no deployment, git write, file replacement, dependency
discovery, project build or execution of imported code.

## Reproduce the train example

Start in a checkout with Node 22.24.0, pnpm 9.15.0 and Chromium 153 available.

```sh
pnpm install --frozen-lockfile
pnpm build
(cd experiments/canvas-import && pnpm install --frozen-lockfile --ignore-scripts)
cd experiments/canvas-sync
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
work=$(mktemp -d)
node cli.mjs fixture "$work/input"
node cli.mjs scope "$work/input"
```

Check the seven requested layer fields. Copy the printed scope digest into
`scope`. The scope binds the exact native files, ordered targets and original
import revision. A change requires fresh review.

```sh
scope=REPLACE_WITH_SCOPE
node cli.mjs plan "$work/input" --scope "$scope"
```

Read the [example diff](results/plan.json). Each row identifies the source or
stylesheet, all mapped consumers, field, original one-based line and column,
old and new literal, and UTF-16 offsets before and after. Five replacements
change the heading, a single station label prop, the route gap, heading color
and a background shared by all three stops. Coverage lists active fields at
each sampled CSS interval. Compare the two files and check their surroundings
before accepting the plan. Copy the approved review digest into `review`.

```sh
review=REPLACE_WITH_REVIEW
node cli.mjs stage "$work/input" --scope "$scope" --review "$review" --out "$work/candidate"
pnpm --silent verify-fixture "$review"
```

Staging always reports `pending-evidence`. The verifier builds and runs only the
two pinned versions of [Route](fixture/Route.tsx) with their exact stylesheets.
Use the fresh evidence directory it prints. Review both the screenshots and
the reported results, then attach the three required records.

```sh
evidence=REPLACE_WITH_DIRECTORY
node cli.mjs verify "$work/input" --scope "$scope" --review "$review" --candidate "$work/candidate" --evidence "$evidence"
node cli.mjs rollback "$work/input" --scope "$scope" --review "$review" --candidate "$work/candidate" --out "$work/restored"
cmp "$work/input/source.tsx" "$work/restored/source.tsx"
cmp "$work/input/styles.css" "$work/restored/styles.css"
```

The inverse runs in reverse offset order and checks byte identity before
writing. Source drift, changed candidate bytes or metadata, and existing
output directories stop the operation. Keep the originals and discard any
interrupted output directory. A complete candidate has `review.json`.

## Prepare an authorized local snapshot

Supply a private input directory with the following files.

| File | Meaning |
| --- | --- |
| `source.tsx` or `source.html` | Exact UTF-8 source used for the original import |
| `styles.css` | Exact reviewed stylesheet |
| `origin.json` | Original version 1 report from the static import CLI |
| `base.akdesign` | Native import before editing, optionally with additional locks |
| `edited.akdesign` | Same document with only the requested changes |
| `targets.json` | Array of explicit targets such as `[{"key":"bay/label","field":"text"}]` |

For image snapshots pass the original `--asset ALIAS PATH` options on every
command. Only user-supplied local assets and the fixed directory entries are
read. No path is inferred from markup. The import limits still apply. The
CLI additionally limits each native file to 16 MiB, metadata to 4 MiB, targets
to 16 KiB and each evidence file to 256 KiB.

- Select 1–24 exact key and field pairs. The combined old and new literals
  can occupy up to 4,096 UTF-16 units. Slots use the stable instance path.
  The implementation regenerates the entire origin before using any range.
  Renames, stale offsets, conflicting edits and unsupported changes stop it.
- `text` accepts plain letters, numbers, spaces and limited punctuation up
  to 200 UTF-16 units. Only exact literals in HTML, JSX and directly mapped
  component props are eligible. Dynamic expressions and encoded text stay
  read-only. The first instance seeds the default in a fresh import. To
  change that prop, explicitly approve `"includeDefault": true` on its
  target and inspect the reported definition ID. Existing overrides remain
  distinct. Re-import the reviewed source to start the next edit cycle.
- Existing CSS declarations can change `color`, `background-color` (six-digit
  hex), `font-size`, `font-weight`, `gap`, `padding` and `border-radius`.
  Lengths use integers up to 128 px and type starts at 8 px. Weights use
  hundreds from 100 to 900. Every consumer of a changed literal must be in
  scope with the same value. The native definition holds shared component
  styling. Include each instance when editing that definition.
- Each min/max width interval between 240 and 4096 CSS pixels is checked,
  plus the original width, up to 12 samples. Both versions are imported at
  each sample and compared to a native command preview. Locks on the target,
  instance, definition or ancestors win. Lock changes and unrelated native
  edits are refused. Regions omitted by the importer prevent a rewrite,
  except for reported module statements and setup code. Extra JSX trees and
  ambiguous component prop reads are rejected.
- This experiment assumes the stylesheet is private to the mapped module.
  Other pages, scripts manipulating classes, runtime-only state and indirect
  dependencies cannot be inferred from a local snapshot. Decline changes
  with unknown consumers. Review all relevant sizes, state and accessibility
  in the actual project through its trusted workflow.

## Evidence and limits

For other projects, obtain real build, behavior and visual results externally.
Provide `build.json`, `behavior.json` and `visual.json`. Each carries its
`kind`, the approved `review`, both staged hashes in `candidate`, `passed: true`,
a nonempty list of named `checks` and nonempty observation objects in
`results`. See the [recorded run](results/evidence.json). Missing, negative
or stale records fail. The digests bind evidence to content and detect drift.
They cannot establish authorship, grant access or independently prove that a
third party ran a test. `evidence-attached` leaves acceptance to the reviewer.

On Linux x64, Chromium 153.0.8010.12 ran the React 19.2.4 fixture offline at
375, 759, 760, 768 and 1440 CSS pixels. Both TypeScript builds passed. In each
version, click and keyboard input advanced the fare, triggered a discount at
three tickets, enforced the cap and reset with Escape. All 50 state observations
passed. The 190 comparisons of rendered boxes against the native layout differed
by at most 0.0656 CSS pixels, within the 1 px gate. Controls outside the imported
artboard are covered by behavior tests. This one fixture cannot establish general
application equivalence. No change enters the published CLI, Studio or SDK.
