## This server: local

Files are read and written on the user's machine, under the directory the
server runs in. Nothing is uploaded.

- `render` takes `out` (an `.html` path) and either `spec` or `file` (a spec
  file). `validate`, `audit-ui`, `audit-motion` and `publish` take `spec` or
  `file` too.
- `repair` with `file` applies the safe fixes to the file in place.
- `export` writes PNG, PDF or (deck) PPTX to `out`; PNG and PDF need a browser
  on this machine. To check how a page looks, export a `png` with `show: true`:
  the picture comes back in the reply (`width: 390` shows a phone).
- The `document` tool (saved revisions, undo) is listed only when the server
  was started with `AK_RENDER_DOCUMENTS_DIR`. `get` before you `patch`, pass
  `baseRevision`, and let the person approve anything that asks `confirm`.
- For anything you will edit, keep the spec in a `.yaml` file: `patch` with
  `file` and `ops`, then `render` with the same `file`. The spec is never sent
  again. `patch` also reads `spec` text and returns the patched spec.
- `publish` takes `out`; `retainSpec: true` also writes the final spec, to
  `specOut` or `<name>.spec.yaml`.
- `themes` also lists the project's and user's preset files.
- `audit-ui` with `preset: "publication"` needs a browser on this machine;
  `quick` needs none.
- Tell the user the file path. If they already have the page open, ask them to
  refresh instead of opening it again.
