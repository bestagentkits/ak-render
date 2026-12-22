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
- Without `--out`, the output is named after the input, beside it.
- An existing file is replaced only with `--force`. A link, folder or device is never written to.
  The file is written whole or not at all.
- `--dry-run` reads and checks everything, and writes nothing.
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
- **It reads back exactly.** The manifest records which assets had their bytes moved to a file, so
  the design comes back as it was written. A package zipped again with deflate is read too.
- **It opens offline** when the design holds its asset bytes. An asset the design only references
  has no file, and a widget layer points to a file outside the design; both are warned about.
- **Fields this version does not know** stay in the design file and travel with it.
- **Drafts are never packaged.**

### History

Earlier versions hold content that was later removed, the names of who saved them and their notes.
They are left out unless `--include-history` is given, and the output warns when they are in. Each
version keeps its own assets, so it can be restored as it was; an asset only an earlier version
used is not in a package without history.

The command line has history only when its input is a package that carries it. `writeDesignPackage`
also takes revisions from a revision store. `import` writes the current design and leaves the
package's history where it is, with a warning.

### What a reader refuses

A package is untrusted input. The whole directory is checked before anything is inflated, and each
entry is inflated no further than the size it declares. Refused: a name other than the ones above
(so no path traversal or absolute path), two names that differ only in letter case, symbolic links
and other special entries, encrypted, zip64 and multi-disk files, entries that overlap, a file over
a limit below, a checksum or SHA-256 that does not match, a file the manifest does not list or no
design uses, and a design that does not validate.

## YAML and JSON

JSON is the design file itself. YAML holds the same value. Both are read with the design file's
checks and diagnostics, and writing either keeps every value and unknown field.

The YAML read is the JSON-like part of it: aliases, custom tags, keys that are not strings, repeated
keys, `.inf` and `.nan`, and more than one document are refused. YAML is written only when reading
it back gives the same design. A design near the node limit can pass the value limit for YAML;
export it as JSON.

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
| `manifest.json` | 1 MiB |
| One design file, JSON or YAML file | 64 MiB |
| One asset | 16 MiB |
| Earlier versions in a package | 100 |
| Values in a YAML file (lines, commas, brackets and list markers) | 600,000 |

Reading a YAML file at these limits can take tens of seconds and over 1 GB of memory. JSON and
packages are much cheaper.
