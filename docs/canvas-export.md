# Canvas import and export

How a [design file](design-files.md) leaves as a portable package, YAML or JSON and comes back.
The code is in [`src/canvas/io/`](../src/canvas/io/index.ts) and
[`src/canvas/cli/`](../src/canvas/cli/export.ts). None of it needs a browser or the network.

SVG, PNG, JPEG, WebP, PDF and HTML export are not available in this version, and neither is
importing an SVG or image file. Asking for one of them says so and writes nothing.

## Commands

```
ak-render canvas export <design.akdesign> [--format package|yaml|json] [--out <file>]
                        [--include-history] [--force] [--dry-run] [--json]
ak-render canvas import <package.akdesign.zip|design.yaml|design.json> [--out <file.akdesign>]
                        [--force] [--dry-run] [--json]
```

- `export` also takes a package, YAML or JSON file as its input. Without `--format`, the ending of
  `--out` decides; without either, it writes a package.
- Without `--out`, the output is named after the input, beside it. When that name is the input
  itself, `export` adds `.export` before the ending and `import` adds `.imported`.
- `--out` must end in `.akdesign.zip` or `.zip` (package), `.yaml` or `.yml`, or `.json` or
  `.akdesign` (both JSON), and agree with `--format`. Anything else is a usage error.
- **The input is never written over**, under any of its names, links included, with or without
  `--force`.
- An existing file is replaced only with `--force`. A link, folder or device is never written to.
  The file is written whole or not at all. A process killed while writing can leave a
  `.ak-render-*.tmp` file beside the output.
- `--dry-run` reads and checks everything, including that the folder can be written to, and leaves
  no file.
- `--json` prints one object: what was written and every warning, or the refusal and its
  diagnostics. Exit status is 0 on success, 1 when a file was refused or not written, and 2 when the
  command was asked for something it does not do.

## Package (`.akdesign.zip`)

A zip file:

```
manifest.json              format "akdesign-package", version 1, the hash and size of every file
design.akdesign            the design, with the bytes of its assets taken out
assets/<sha256>.<ext>      one file per distinct asset
history/0001.akdesign      earlier versions, only when asked for
```

- **The same design gives the same bytes.** Entries are stored uncompressed, sorted by name, with
  one fixed timestamp.
- **It reads back equal except unused assets.** The manifest records which assets had their bytes
  moved to a file, so the design comes back as it was written, less what is left out below.
- **It can be zipped again.** Deflated entries are read. The folder entries and `META-INF` manifest
  that `zip -r`, Python's `zipfile` and `jar` add are skipped, and so are `__MACOSX/` and
  `.DS_Store`. None of them is extracted.
- **It opens offline** when the design holds its asset bytes. An asset the design only references
  has no file, and a widget layer points to a file outside the design; both are warned about.
- **Fields this version does not know** stay in the design file and travel with it.
- **Drafts are never packaged.**

### Assets nothing uses

A picture removed from the page stays in the design file's asset table. Package, YAML and JSON
exports leave such assets out and warn with their count. The design file is not changed. An asset
counts as used when a layer, component override or widget preview names it, when it is a font whose
family a text style or font token names, when it belongs to the default font family, or when a
field this version does not know names it.

### History

Earlier versions hold content that was later removed, the names of who saved them and their notes.
They are left out unless `--include-history` is given. Every export says how many were left out,
and warns when they are in. Each version keeps the assets it uses, so it can be restored; an asset
only an earlier version used is not in a package without history. A version that had unused assets
left out no longer matches its revision hash, so the manifest records a second hash for it. A
revision's message and actor name travel up to 10,000 characters each; a longer one is refused.

The command line has history only when its input is a package that carries it. `writeDesignPackage`
also takes revisions from a revision store. `import` writes the current design and leaves the
package's history where it is, with a warning.

### What a reader refuses

A package is untrusted input. The whole directory is checked before anything is inflated, and each
entry is inflated no further than the size it declares. Refused: a name other than the ones above
and the skipped ones above (so no path traversal or absolute path), two names that differ only in letter case, symbolic links
and other special entries, encrypted, zip64 and multi-disk files, entries that overlap, a file over
a limit below, a checksum or SHA-256 that does not match, a file the manifest does not list or no
design uses, the same bytes in two asset files, an asset file whose ending contradicts its type, a
manifest that repeats a key, and a design that does not validate.

## YAML and JSON

JSON is the design file itself. YAML holds the same value. Both are read with the design file's
checks and diagnostics, and writing either keeps every value and unknown field.

The YAML read is the JSON-like part of it. Refused: anchors and aliases, directives, any explicit
tag other than `!!map`, `!!seq` and `!!str`, keys that are not strings, repeated keys, `.inf` and
`.nan`, and more than one document. Parsing stops at the first error. YAML is written only when
reading it back gives the same design. A large design can pass the token limit for YAML; export it
as JSON.

## Layer reports

`ExportReport` says what an export did to each layer of one frame: `editable`, `converted`,
`rasterized` or `omitted`, the last three with a reason. `checkExportReport` rejects a report that
misses a layer, names one twice or calls a hidden one anything but omitted. Layers inside an
instance are named `<instance id>/<definition id>`. The visual formats that will produce these
reports are not available yet; package, YAML and JSON carry every layer.

## Limits

The writer and the reader apply the same ones ([`limits.ts`](../src/canvas/io/limits.ts)). The
design file's own [limits](design-files.md) apply as well.

| What | Limit |
| --- | --- |
| Package file | 200 MiB |
| All files in a package together, uncompressed | 192 MiB |
| Entries in a package | 4,096 |
| `manifest.json` | 8 MiB and 500,000 values |
| All designs in a package together, current and earlier | 128 MiB of text and 6,000,000 values |
| Distinct assets across those designs, as base64 | 512 MiB |
| One design file, JSON or YAML file | 64 MiB on disk, 48 Mi characters parsed |
| Values in one design | 2,000,000 |
| Lexer tokens in a YAML file | 3,000,000 |
| One asset | 16 MiB |
| Earlier versions in a package | 100 |
| Revision message or actor name | 10,000 characters |

Values are commas and opening brackets outside strings, counted before parsing. The designs of a
package are counted together before the first is parsed, and earlier versions are not kept parsed.

The costliest inputs measured, on a 4-core Linux machine with a 2 GB JavaScript heap: repackaging
three designs of almost 2,000,000 values each, with history, took 49 s and 1.9 GB of memory; 100
versions of 58,000 values each took 37 s and 0.6 GB; a YAML file at the token limit took 14 s and
0.8 GB.
