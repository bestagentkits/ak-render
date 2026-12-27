# Embed a Canvas

Use the browser entry point `@bestagentkits/render/canvas-sdk` in a site, AgentKit
or Dewee. Each mount owns one [native design](design-files.md). It works offline
and does not add the editor to ordinary page or deck output.

## Try the postcard

After `pnpm install --frozen-lockfile`, run these commands from this checkout.

```sh
pnpm build
mkdir -p /tmp/canvas-host
cp examples/canvas-sdk/index.html /tmp/canvas-host/
pnpm exec esbuild examples/canvas-sdk/host.mjs --bundle --platform=browser --outfile=/tmp/canvas-host/host.js
```

Open `/tmp/canvas-host/index.html` locally. Select **Headline**, enter a name
with the Vietnamese keyboard and choose **Apply**. Drag the sun or move it with
the arrow keys. Hold Shift to move by ten units. Shift-click adds to or removes
from the selection. The layer list also reaches hidden layers. **Save design**
downloads a native file. **Export SVG** downloads the artboard.
The [example host](../examples/canvas-sdk/host.mjs) owns both downloads.

## Host API

Bundle this ESM entry with your application. Mount into an empty HTML container
with a usable width. Pass the text of a local file, never a path or URL.

```ts
import { mount, negotiate, CanvasError } from '@bestagentkits/render/canvas-sdk';

async function openDesign(container: HTMLElement, source: string) {
  const version = negotiate([1]);
  const canvas = mount(container, {
    versions: [version],
    capabilities: ['edit', 'save', 'export'],
    history: 'host',
    label: 'Postcard editor',
  });
  const off = canvas.subscribe(({ type, state }) => {
    console.log(type, state.selection, state.canUndo);
  });
  try {
    const initial = await canvas.load(source);
    if (!initial.revision) throw new Error('Missing revision');
    canvas.select(['headline']);
    const edited = await canvas.apply(
      [{ type: 'set', id: 'headline', props: { text: 'Đà Lạt' } }],
      initial.revision,
    );
    const editable = canvas.save();
    const preview = canvas.export('board', 'html');
    if (edited.revision) await canvas.undo(edited.revision);
    return { editable, preview };
  } catch (error) {
    if (error instanceof CanvasError) console.error(error.code, error.message);
    throw error;
  } finally {
    off();
    canvas.dispose();
  }
}
```

The example uses postcard IDs. Use your own stable node IDs for another design.
The SDK protocol is independent of the package version and the native file
version. Protocol 1 requires an explicit offer containing 1. `negotiate` and
`mount` reject incompatible versions before changing the container.
The selected version is available as `canvas.version`.

### Access

The host chooses capabilities once at mount. Omit them to allow only viewing
asset-free designs, selection and state observation. Unknown names are refused.
Use `readOnly: true` to suppress editing even when the host includes `edit`.
Grant copy-out separately to viewers who may download a file.

| Capability | Enables |
| --- | --- |
| `edit` | Native commands, free-layer drag and nudge, plain text editing, undo and redo |
| `assets` | Embedded pictures and fonts in a loaded file, and asset commands with `edit` |
| `save` | A copy of the full native source, including hidden layers and embedded assets |
| `export` | A self-contained visual copy of one frame or artboard, including its visible assets |

Enforce the user's access in the host **before** sending the file. These controls
govern calls and controls in a trusted page. They cannot protect bytes already
given to a page from other code in that page. The SDK has no grant creation,
grant loading or agent entry point. Use the [CLI grant workflow](canvas-agent.md)
for agent edits. A command cannot set or remove a lock. Reloading the same
document ID also checks existing locks. No operation refreshes pinned copies in
pages or decks.

The host supplies the document in memory. There are no storage keys, network
requests, file pickers, cross-window messages or document-wide keyboard handlers.
The SDK renders through an isolated SVG image and scopes its controls and
styles to a shadow root. To keep native undo and redo separate from host inputs,
the SDK places a single text field inside a local, script-disabled `about:blank`
frame while a plain text layer is selected for editing. The frame accepts no URL,
document markup or script from the design. It never appears in exported files.
Allow inline styles and `data:` images in the host's content policy. Use embedded
PNG, JPEG or WebP pictures and embeddable TTF or OTF fonts. Convert compressed
fonts that need a native decompressor before loading. Missing bytes, corrupt
pictures and restricted fonts can prevent a design from opening. Check
`state().warnings` for layout and rendering limits.

### State, operations and errors

- `state()` returns a frozen snapshot of the document ID, opaque revision,
  selected IDs, read-only status, undo and redo availability and warnings.
  The initial revision and document ID are null.
- `await load(source)` opens a native design. `await load(source, revision)`
  replaces it and clears local history and selection. Each successful load
  or edit gets a new revision, even across two instances of the same file.
  A stale or absent base gives `REVISION_CONFLICT`. Ask the user which changes
  to keep before replacing their work. Revisions belong to this mount only.
- `select(ids)` takes stable native IDs. Pass an empty array to clear.
  Selecting an ancestor and descendant keeps the ancestor.
- `await apply(commands, revision)` runs at most 100 native `Command` values
  together through the same validation and lock checks as Studio. One changed
  batch is one undo step. A refusal leaves the previous design and history
  intact. The text field edits plain text. Use commands to preserve styled runs.
- `await undo(revision)` and `await redo(revision)` stay in this mount's
  history, up to 100 steps. The default `history: 'local'` adds buttons and
  shortcuts. Set `history: 'host'` to use external buttons and explicit API
  calls. Keyboard events inside a mount stop there. Native text editing and
  composition have their own browser undo stack. Apply or cancel pending text
  before changing selection, saving, exporting or requesting another operation.
- `save()` returns `{ revision, source }`. Reopen that source with `load`.
  `export(frameId, 'svg' | 'html')` returns `{ revision, format, content, report,
  warnings }`. Inspect the [report and warnings](canvas-export.md) before sharing.
  Neither operation writes to disk or uploads anything.
- `subscribe(listener)` returns an unsubscribe function. Events have `type`
  and `state` only. The types are `load`, `selection`, `change`, `undo`, `redo`,
  `save`, `export` and `dispose`. Observers run synchronously after a successful
  operation. Read the snapshot in the observer and schedule further actions
  after the current operation resolves. Overlapping operations return `BUSY`.
- `dispose()` detaches the controls, releases event handlers and clears the
  session. It can be called repeatedly. Pending loads reject with `DISPOSED`.
  Mount a new instance to reuse the container.

## Reproduce the integration checks

```sh
pnpm exec vitest run --maxWorkers=1 tests/unit/canvas-sdk.test.ts tests/unit/package-manifest.test.ts
pnpm exec playwright test --project chromium --workers 1 tests/browser/canvas-sdk.spec.ts
pnpm test:package
```

The browser tests use two independent mounts, real pointer and keyboard input,
Vietnamese composition, damaged and valid local pictures, repeated disposal and
the bundled postcard offline. They save screenshots at 375, 768 and 1440 pixels
in both color schemes. The package test checks the installed subpath import.
