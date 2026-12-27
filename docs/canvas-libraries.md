# Canvas libraries, variants and token modes

Components, tokens and assets can be shared between [design files](design-files.md) through a
library file. A design takes copies at a chosen release and records which, so it opens and draws
with the library file gone. The code is in [`src/canvas/library/`](../src/canvas/library/index.ts)
and [`src/canvas/cli/library.ts`](../src/canvas/cli/library.ts). None of it needs a browser or the
network.

The [local registry experiment](../experiments/canvas-registry/README.md) adds
organization review, community discovery and offline package pins in a source checkout.
A document keeps its existing library records and stays portable.

## Commands

```
ak-render canvas library pack <design> --id <id> --release <n> [--name <text>] [--spdx <id>]
    [--license-name <text>] [--holder <text>] [--url <url>] [--components <ids>] [--out <file>]
ak-render canvas library status <design>
ak-render canvas library preview <design> <library> [--rollback]
ak-render canvas library add|update|rollback <design> <library> [--components <ids>]
    [--discard-local-edits] [--take-tokens] [--keep-fonts] [--out <file>]
ak-render canvas library pin|unpin <design> <id> [--out <file>]
ak-render canvas library mode <design> <mode|none> [--out <file>]
ak-render canvas library variant <design> <instance> <axis=value>... [--out <file>]
ak-render canvas library drop-orphaned <design> <instance> [--out <file>]
ak-render canvas library scan-tokens <folder> [--out <file.json>]
ak-render canvas library apply-tokens <design> <tokens.json> [--replace] [--out <file>]
```

Every command takes `--json`; the ones that write also take `--force` and `--dry-run`. Exit status
is 0 on success, 1 when something was refused or not written, and 2 when the command was asked for
something it does not do.

No command changes a file in place. Without `--out`, a changed design is written beside the input
as `<name>.updated.akdesign`, a library as `<name>.aklib.json` and a scan as `ak-tokens.json` in the
current folder. The files a command reads are never written over, `--force` or not, and an existing
file is replaced only with `--force`, as in [import and export](canvas-export.md). A package is
imported first.

## An example

[`fixtures/canvas/libraries/shop/`](../fixtures/canvas/libraries/shop) holds two releases of a
small library, the designs they are packed from, a design that takes release 1 and overrides one
title, and a release whose components contain each other. From the repository root:

```bash
cd fixtures/canvas/libraries/shop
ak-render canvas library status demo.akdesign                      # works with no library file
ak-render canvas library preview demo.akdesign shop-2.aklib.json   # changes and licence
ak-render canvas library update demo.akdesign shop-2.aklib.json --out /tmp/two.akdesign
ak-render canvas library rollback /tmp/two.akdesign shop-1.aklib.json --out /tmp/one.akdesign
ak-render canvas library preview demo.akdesign shop-cycle.aklib.json   # refused, with the path
```

[The test](../tests/unit/canvas-library-example.test.ts) keeps these files and commands in step.

## Library files

A library is JSON with `"kind": "ak-library"` and `"version": 1`: an `id` of up to 32 letters,
digits, `_`, `.` or `-`, a whole `release` number, components with their layers, and optionally
tokens, assets, `license`, `provenance` and `requires` (tokens the components use and the library
does not hold, by name and type). `pack` writes one from the components of a design, with the
design's own tokens. An asset goes in only when a field that refers to assets names it: a picture
(`asset`, `preview`, also in overrides), or a font family in a text style or a font token. `pack`
lists the assets it took.

Before anything is written, `pack` reads the library back as `add` will. What would be refused ends
the command with the reason and no file. A field this version does not know on a component, token or
asset is such a case, because a command cannot write it into the design that takes the library:
remove it from a copy of the design, or pack with the version that wrote it. An unknown field on the
design itself is not part of any library; it is left out with a warning, and the design keeps it.

A library is read as untrusted input: it is bounded before it is parsed, and then validated by the
rules of a design, so markup and script keys, unknown fields in definitions, values a token cannot
hold and dependency cycles refuse the whole file. A cycle is reported with its path, such as
`component:button -> component:card -> component:button`.

## What a design holds

Taken definitions are ordinary components, hidden on the canvas, with ids `<library>:<id>`. Their
tokens and assets are ordinary tokens and assets. `libraries` records the release, a hash of its
content, the licence and provenance, and a hash of every entry as taken, which is how an edit made
in the design is told from a change made in the library.

Each entry of `libraries` also has `previous`: the `release` and `sha256` held before the last update
or rollback, and what that step did, so that going back can undo it. All the lists are optional.

| Field | What it names |
|---|---|
| `brought` | assets the step put in the design |
| `added` | tokens it put in the design |
| `claimed` | tokens the library did not hold before |
| `dropped` | tokens the library held before and no longer does |
| `own` | tokens that already had the new value |
| `replaced` | tokens of your own it overwrote, with the hash each had |
| `matched` | definitions you had already made like the new release |
| `settled` | definitions that already had another id (`.kept`) |
| `restored` | overrides it brought back from being kept aside |
| `lost` | assets it changed or took out, with the hash each had |
| `unlinked` | links it removed |
| `unplaced` | remembered canvas places it used up |

A record without them rolls back as an ordinary change to the older release, and entries naming what
the design does not have do nothing. A record that is not of this shape, or longer than the design
limits, makes the design invalid, like any other malformed field.

`--components` takes only the named components and those their instances show. The choice is
remembered, and a later `update --components` adds to it.

`ak-render` keeps licence data and says when a library declares none. It does not judge whether a
licence permits a use. A preview shows the licence and holder, and both the old and the new when
they differ.

Components borrowed from another library can be packed again. The packed file then carries a notice
for each source library (id, release, licence, holder and the components), `pack` prints a warning,
and `preview` and `status` show the notices. Borrowed work is never placed under the packer's
licence.

`pack` follows the font tokens the components use through every mode and alias. Two libraries with
the same font file share one copy, and removing one keeps it while the other needs it. A different
file for a face the design already uses is refused with the asset and library named;
`--keep-fonts` keeps the design's. A family the release names and neither it nor the design
supplies is listed as missing.

## Updating, pinning, rolling back

`preview` writes nothing. It lists what is added, changed and removed, the instances affected, the
overrides kept, orphaned and restored, what is missing, what was edited in the design, and why the
release cannot be applied, if it cannot. When the design's chosen mode came from tokens of this
library and the release gives it to none of them, it names the mode and the tokens that fall back to
their `value`. The design's `mode` is cleared only when no token defines it any more, and `rollback`
chooses it again. `update` applies the same plan as one batch of
[commands](design-files.md), so a session undoes it in one step.

It refuses, and writes nothing, when:

- the library is pinned (`unpin` first);
- the release is older (`rollback`), or has the same number and other content (its author has to
  number a new release);
- a definition, token or asset edited in the design would be replaced
  (`--discard-local-edits` replaces it);
- a layer you locked would change;
- the release has a different file for a font the design already uses (`--keep-fonts` keeps yours;
  a font of the design with the very same bytes for that face is simply used);
- an instance already keeps too many orphaned overrides (`drop-orphaned` deletes them);
- a layer or asset of the design's own has an id the library needs.

A definition's place on the canvas and whether it shows there belong to the design and stay. So do
locks you add. Locks the library sets protect its definitions from edits in the design, and do not
stop its next release from changing or unlocking them. A token the design already had under the same name keeps the design's value, listed in the
preview; `--take-tokens` takes the library's.

A release that is valid on its own can be taken whatever the design holds. The design's own tokens
are not changed; what arrives gives way, and the preview lists it:

- a token whose alias would loop through one of the design's tokens, or name one of another type,
  arrives with the value the release itself gives it, in every mode;
- a layer that names a token the design keeps under another type takes the release's plain value.

A link that opens a layer the release no longer has is removed and listed with the layer it is on,
the definition that layer belongs to and the target, as `pack` leaves out a link whose target it does
not take. `rollback` puts it back. A link you delete yourself stays deleted, and a link you set for
the same click or hover stays in place of the removed one.

What can still be refused says which step works, for example `--take-tokens` when a number of your
own is outside what the release's layers accept.

A component, token or asset that a release no longer has is removed only when nothing names it and
it was not edited. Otherwise it stays and is reported as missing, together with whatever it names in
turn. So is a required token the design lacks. A component defined inside another one is treated the
same way: when its outer component is replaced or removed and an instance or a link still opens it,
it stays as a component of its own, hidden on the canvas.

A release may move a layer from one definition to another, or turn a definition into a layer of one.
What stays in the design under an id that arrives takes another (`ui:tag.kept`), and the instances,
links and overrides that named it follow. Going back over that update gives the id back.

`rollback` needs the file of the older release: a design keeps only the release it uses. For the
release the design held just before, the content must match what it held then. Some things cannot be
taken back, because neither the design nor the older release holds them any more, and the preview
lists each:

- A font file the newer release brought stays when the design names its family and had no file for
  that weight.
- A file the update changed or took out, which the older release does not carry, is listed as
  missing. The same file may also return under the id of the library going back, where it had shared
  another library's.
- After a layer moved, an override whose layer is now shown in two places is listed as orphaned, or,
  where one of those places is a component defined inside the definition, as kept on the layer there.

A design records what the last update of each library did, so only that one is taken back this way.
`rollback` says so when the release asked for is older than that record, and when `--take-tokens`
replaces your own tokens, since neither is an exact return. A token of your own that an update
overwrote gets its old value back when the older release holds that very value. Otherwise its
current value stays and the rollback names it: the design keeps only a hash of the old one. Going further back is an ordinary change
to that release: the preview lists what it changes, which
can include a token the release defines that the design did not have then, and font files it cannot
account for stay.

Going back removes a font file of a family the design still names only when the update being taken
back added that file and the other files of the family cover every weight asked for, through token
aliases and in every mode. A file the design held before, or one the record says nothing about,
stays and is listed as missing.

The preview lists the instances a release reaches. Canvas Studio keeps the expansion of each
instance and expands again only the ones whose definitions changed. Layout and drawing of the canvas
are still computed whole, and each command line run starts fresh.

### In Canvas Studio

A design that uses a library lists it under **Shared libraries**. **Preview an update from a file…**
reads a library file you pick and shows the same preview as `preview`. **Accept update** applies it
as one undo step; nothing changes before that, and the file on disk changes only when you save.
**Roll back from a file…** takes an earlier release through the same preview. **Pin this version**
and **Unpin** are one undo step each. A preview that cannot be accepted says in your language what
is in the way, by name, and what to do here. It can offer a box: one to discard edits the release
would replace, **Keep my fonts** where the release brings another file for a font, and
**Use the library’s values for my tokens of the same name**. That last one appears when the release
cannot be applied with your value of a token and can with the library's, and stays while it is
ticked. Where layers or files of your own hold IDs the library needs, **Give them new IDs** renames
only those, with the links, instances and overrides that name them, as one undo step; a locked
layer is unlocked first. Ids are under **Details**. Adding a library stays on the command line. A compressed (WOFF)
font that arrives with an update is used after you save and reload.

## Importing tokens

`scan-tokens` writes a token file that names the source file of each token. Read it, edit it if
needed, then give it to `apply-tokens`, which validates it again. A token the design already has
keeps its value unless `--replace` is given. A token file is never read as a source, so the same
folder can be scanned again with `--force`.

What is read:

- CSS custom properties set on `:root`, `html`, `:host` or `@theme` (alone or with `inline`,
  `static`, `reference` or `default`), and dark values from `.dark`, `[data-theme="dark"]` or
  `prefers-color-scheme: dark`, also when nested inside those (`&.dark`). Properties of any other
  selector or condition are left out; a block that reaches the whole page, such as `body`, `*` or
  `:root` inside a width query, is listed with that reason. Names become lowercase. `/*` inside a string or an unquoted `url()` is not a comment; a
  comment that is never closed is listed.
- Design token JSON: `tokens.json`, `*.tokens.json` and `*.tokens`, with `$value` and `$type`.
- Theme presets: JSON or YAML files that use the built-in [theme token](themes.md) names, whatever
  they are called, including those in `.ak-render/themes/`.

Taken are colours (hex, `rgb()`, `hsl()`, `oklch()` converted to sRGB hex with a note when clipped,
and a bare HSL triplet such as `222 47% 11%` for a name that is not a size), plain numbers, pixel
and `rem` lengths (16 px each, noted), and font families (the first of a stack). Everything else is
listed as left out, with the reason.

JavaScript and TypeScript configuration (a code file whose name mentions Tailwind, theme, token,
Style Dictionary or design system) is listed as unsupported. It is not read, imported or run.

Reads stay inside the named folder. A link that leads out of it is refused and listed, and a linked
folder inside it is not followed. `node_modules`, `.git`, build and vendor folders are skipped. A
file over 1 MiB (64 KiB for a preset) is left out, and at most 500 files, 20,000 entries and 16
levels of folders are looked at. Within one file the last definition of a name wins, as in CSS; when
two files define one name, the first in path order wins. The dropped value is listed either way. No
file the scan read is written over.

Mapping brand kit and deck template assets into a library is not covered yet; it follows once those
formats are defined (#240).

## Compatibility

The fields this adds (`nested`, `orphaned`, `part`, `variant`, token `modes`, `mode` and
`libraries`) are additions to format version 1. A build without them warns that they are unknown and
keeps them, but draws each token's `value` and does not apply nested overrides.
