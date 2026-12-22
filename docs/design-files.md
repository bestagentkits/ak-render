# Design files (`.akdesign`)

A design file is the canonical, local source of a canvas design: JSON, no markup, styles or
scripts. The code is in [`src/design/`](../src/design/index.ts), runs in browsers and Node, and is
not imported by the page compiler, so ordinary pages carry none of it. It has no package export
yet. Why AK owns this model: [ADR 0009](adr/0009-canvas-backend.md).

## Shape

`{format: "akdesign", version: 1, id, name?, children, nodes, tokens?, assets?}`

- `nodes` is a flat map; containers list their children in paint order. Every node has exactly one
  parent. Types: `artboard` (top level only), `frame`, `group`, `component`, `text`, `shape`,
  `path`, `image`, `instance`, `widget` (a reference into a Page Spec, document or slide deck).
- Coordinates are relative to the parent; rotation and flips are about the box centre.
- Values may name a token (`{"token": "brand"}`). Tokens and component definitions must not form a
  cycle. Prototype `links` may.
- Assets are embedded or referenced by SHA-256. SVG is not an asset type; import it as paths.
- A node type this version does not know is kept as it is and is fully locked. Unsafe keys are
  refused anywhere.

Types: [`types.ts`](../src/design/types.ts). Size limits: [`limits.ts`](../src/design/limits.ts).

## Read and write

```ts
const parsed = parseDesign(text); // bounded, migrated, validated
if (parsed.ok) serializeDesign(parsed.document); // same design, same bytes
```

`designHash(document)` identifies the content and is the revision guard. Older versions upgrade
through `MIGRATIONS`; newer ones are refused.

## Edit

All edits are [commands](../src/design/commands/types.ts), plain JSON, the same for a UI and an
agent. A batch applies whole or not at all.

```ts
const session = createDesignSession(document);
session.apply([{ type: 'set', id: 'title', props: { x: 24 } }], {
  baseHash: session.hash, // REVISION_CONFLICT when stale
  gesture: 'drag-1',      // one gesture is one undo step
});
session.endGesture();
session.undo();
```

Also `preview`, `redo`, `restore(version)` (a new, undoable edit) and
`reset(id, aspect, baseline)`. `applyCommands` is the same path without history.

### Locks

`content`, `style`, `geometry` and `motion` lock separately. A lock on a container covers what is
in it. Locks are judged by effect on the document as it was before the batch, so these are refused
too: moving, rotating or laying out a parent; hiding or fading it; changing a token or component
definition a locked layer uses; unlocking and editing in one batch. Moving a whole top-level
artboard on the canvas is allowed. Pass `allowLockChanges: false` for callers, such as agents, that
may not unlock.

Locks compare stored values. A layout engine that moves layers must write the result through
commands for geometry locks to apply to it. Undo and redo replay accepted edits without checking
locks again.

## Persist

`saveDesign` / `loadDesign` / `listRevisions` store immutable revisions in a
[`LocalBackend`](../src/document/local-history.ts); the second writer from one base revision gets
`REVISION_CONFLICT`. `saveDraft(backend, document, {base, ...})` and `recoverDrafts` keep unsaved
work; `current: false` means the saved design moved on since the draft started.
