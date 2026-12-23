# Canvas import and export

How a [design file](design-files.md) leaves as a portable package, YAML or JSON and comes back.
The code is in [`src/canvas/io/`](../src/canvas/io/index.ts) and
[`src/canvas/cli/`](../src/canvas/cli/export.ts). None of it needs a browser or the network.

SVG, PNG, JPEG, WebP, PDF and HTML export are not available in this version; asking for one of them
says so and writes nothing. The `canvas import` command does not read SVG or image files either:
[Canvas Studio](canvas-studio.md) does.

## Commands

```
ak-render canvas export <design.akdesign|package.zip|design.yaml|design.json>
                        [--format package|yaml|json] [--out <file>] [--include-history]
                        [--force] [--dry-run] [--json]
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
  `.ak-render-*.tmp` file beside the output and, on a filesystem without hard links, an empty
  output file.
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
  `.DS_Store`. None of them is extracted. The whole package may sit inside one folder, as a file
  manager's compress action leaves it; every check applies to what is inside. Anything beside that
  folder, or a second level of folders, is refused: zip that one folder, or its contents.
- **It opens offline** when the design holds its asset bytes. An asset the design only references
  has no file, and a widget layer points to a file outside the design; both are warned about.
- **Fields this version does not know** stay in the design file and travel with it.
- **Drafts are never packaged.**

### Assets nothing uses

A design file can hold a picture that no layer uses: one edited outside Studio, or saved by an
older version. [Studio](canvas-studio.md#shapes-paths-and-pictures) removes a picture's bytes when
it deletes or replaces the last use, but leaves one that was already unused when it opened the file.
Package, YAML and JSON exports leave unused assets out and warn with their count. The design file is
not changed.

An asset is kept when any text or key in the design, in a field this version knows or not, equals
its id, or names its font family. Only the asset's own entry does not count. Fonts of the default
family are always kept. So an asset may travel that nothing shows, but one in use is not lost.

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
`.nan`, and more than one document. A closer with nothing to close is refused while the file is
split into tokens, and parsing ends at the first syntax error. YAML is written only when reading it
back gives the same design. YAML has its own limits, and a design that passes them is exported as
JSON instead. In measurements the largest design that fit had about 5,000 layers of 44 values each,
or 12,000 layers of 19 values each. JSON has no such limit, only those of the design file.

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
| Package file | 264 MiB |
| All files in a package together, uncompressed | 256 MiB |
| Entries in a package | 4,096 |
| `manifest.json` | 8 MiB and 500,000 values |
| All designs in a package together, current and earlier | 10,000,000 values |
| One design in a package | 1,200,000 values |
| Distinct assets across those designs, as base64 | 128 MiB |
| One design file, JSON or YAML file | 64 MiB on disk, 48 Mi characters parsed |
| Values in one design | 2,000,000 |
| Lexer tokens and lines inside them in a YAML file | 1,500,000 |
| `[` and `{` in a YAML file | 400,000 |
| Double-quoted text in a YAML file, quotes included | 8,000,000 characters |
| One asset | 16 MiB |
| Earlier versions in a package | 100 |
| Revision message or actor name | 10,000 characters |

Values are commas and opening brackets outside strings, counted before parsing. The designs of a
package are counted together before the first is parsed. Nothing parsed from an earlier version is
kept, so memory goes with the largest design and with the bytes of the package and its assets, and
the total of values is bounded for time. The writer checks each earlier version as the reader will,
and stops as soon as the package is too large. A design too large for a package still exports as
JSON when it fits a JSON file; past that, make it smaller or split it. Versions too large to travel
with a design can be left out.

Measured on a shared, busy 4-core Linux machine with a 2 GB JavaScript heap, as peak resident memory
of the whole process, which also holds file bytes outside that heap. The layers are text, shapes,
images and 24-point paths, 44 values each, and share one small picture. Times vary with the load.

| Designs in the package | Write | `import` | `export --include-history` of it |
| --- | --- | --- | --- |
| 10,000 layers and 20 earlier versions (212 MiB) | 30 s, 0.8 GB | 24 s, 0.5 GB | 43 s, 0.9 GB |
| 2,000 layers and 100 earlier versions (204 MiB) | 32 s, 0.6 GB | 18 s, 0.4 GB | 48 s, 0.8 GB |
| 900,000 values with 22 MiB of assets and 7 earlier versions (158 MiB) | 114 s, 1.7 GB | 66 s, 1.6 GB | 170 s, 1.7 GB |
| 1,150,000 values and 7 earlier versions, 96 MiB of distinct assets (253 MiB) | 130 s, 2.2 GB | 76 s, 1.8 GB | 183 s, 2.4 GB |

The last row is the largest memory measured. Also measured: a history whose assets carry large
unknown fields (251 MiB) exported again at 2.0 GB, and reading the costliest YAML file tried within
the limits took about 2.0 GB. These are the worst shapes tried, not a proven ceiling.
