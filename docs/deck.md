# Decks

A deck is the canonical source of a presentation: a document of `kind: deck`,
separate from Page Specs, which it does not change. The decisions behind it are
in [ADR 0008](adr/0008-slides-handoff-and-playback.md).

```yaml
kind: deck
version: 1
meta: { title: Quarterly review, lang: en }
theme: editorial
slides:
  - layout: chart
    notes: Pause on the second quarter.
    objects:
      - { type: text, text: Revenue grew }
      - { type: chart, chart: column, categories: [Q1, Q2], series: [{ name: Revenue, values: [12, 18] }] }
```

`ak-render describe deck` (MCP `describe` with `type: deck`) lists every field,
object type and layout. `schema/deck.v1.json` is generated from
`src/deck/schema.ts`. Composing, editing and auditing a deck is in [agent
workflows](deck-agent.md).

`ak-render export <deck> --format pptx` writes a native PowerPoint file; see
[PowerPoint export](slides-pptx.md) for what it keeps and what was not verified.
`--format pdf` and `png` give one page or picture per visible slide; see
[PDF and PNG export](slides.md#pdf-and-png-export).

## Rules

- **Stage.** 1280 x 720 units, origin top left, one unit = 9525 EMU. Rotation is
  clockwise about the centre.
- **Placement.** A slot gives the box; `frame` fields override it one by one. An
  object without `slot` takes the first empty slot that accepts its type, else
  shares the last one. An object with `x`, `y`, `w` and `h` and no slot is free.
  Hidden objects take no space.
- **Overrides.** The editing operations keep the `slot` of a hand-placed object
  (writing it where it was assigned by order), so its neighbours do not move and
  it can return. Resetting removes `frame`; a free object has no place to return
  to. A patch that writes `frame` itself is taken as written.
- **Order.** `objects` paints back to front. Reading order is slot order, then
  free objects, unless `readingOrder` says otherwise.
- **Steps.** `step: N` appears on the Nth click; `step: 0` or none is visible at
  once. Print, no-JavaScript and export show the complete slide.
- **Identity.** Ids are unique in the deck and follow the Page Spec rules:
  authored ids win, others derive from position, edits write them out first,
  copies get `-copy` suffixes. A patch `copy` of a slide or object gives it and
  everything inside it ids no earlier revision used.
- **Locks.** `content`, `geometry` and `motion` make the editing operations
  refuse the matching change. A content lock also covers the bytes of the assets
  the object shows, and whether it is hidden. A geometry-locked object also keeps its frame and slot when
  its neighbours or the layout change, and stays over or under every object it
  overlaps: `reorderObject`, a patch and a replacement all refuse a change of
  that order, also by removing an object and adding it again elsewhere. Objects
  it does not overlap may move past it. Only an operation on `locks` unlocks; a
  replacement that leaves `locks` out is refused. Restore and undo may override
  locks once confirmed, and name each one in the question and the reply.
- **Text.** Auto-fit shrinks only down to the slot's minimum size and says so;
  text that still does not fit is `deck/text-overflow`, and text the reference
  face would not fit either is `deck/text-likely-cut` (both errors with `strict`).
  Widths come from the bundled faces' advance tables, without kerning, so
  overflow is a close estimate and not a rendering proof. System font stacks map
  to Geist, Fraunces or JetBrains Mono. Block widgets are estimated twice, with
  measured fallback widths for system stacks; see
  [fitting content](./slides.md#fitting-content).
- **Findings.** A layout may not give an object less than 24 stage units in
  width or height (`deck/slot-full`); a size written in `frame` is kept as is. A frame too narrow to draw its text or table is an
  overflow. Visible objects that cover each other are a `deck/overlap` warning,
  unless a shape or picture wholly contains what is painted over it, or one of
  them is a line or arrow.
- **Links.** Span links follow the Page Spec URL policy and take no surrounding
  whitespace or control characters.
- **Groups, sources, sections.** A slide may list groups (two or more of its
  objects, each in at most one), source references (a relative path or `#anchor`,
  never a URL or absolute path) and a section name. Removing a slide with any
  locked object is refused.
- **Schema and validator.** `schema/deck.v1.json` covers shape: fields, types,
  ranges, lengths in code points and text-or-items. Only `validateDeck` checks
  the rest: unique ids; references (assets, reading order); `asset:<id>` for
  pictures; slot names, types and capacity; stage bounds after rotation; table
  row and chart series lengths; one series for pie and doughnut; link policy;
  widget props; theme tokens; embedded file bytes; document size and depth.
- **Motion.** An object may carry `animation` tracks (kind, trigger, timing,
  easing name, keyframes or path points; numbers and enums only) and a slide a
  `transition`. A morph pair that matches nothing is a `deck/unmatched-morph`
  warning. The motion lock covers `step`, `animation` and the slide transition.
  The web deck and the PowerPoint, PDF and PNG exports draw the brand and
  deck-local layouts. The web deck and video exports play `animation` and
  `transition` ([how](./slides.md#motion)). PowerPoint, PDF and PNG report
  these effects as static. Only the [video export](./slides.md#video-export)
  plays `narration`, `captions` and `audio`. The web deck and other exports
  silently ignore them.
- **Narration and design.** Slide `narration` (embedded audio, cues, captions),
  document `captions` and `audio`, the approved `brand` kit and deck-local
  `layouts` are typed and optional. The `brand` palette, faces and first logo
  and the layouts a slide names are [drawn](./slides.md#brand-kits-layouts-and-design-checks);
  brand `references` are stored and never compiled. The audience copy drops
  brand, narration, captions and audio; `audienceDeck(deck, { narration: true })`
  keeps the last three.
- **Media.** Pictures are `asset:<id>` only. `block` objects are Page Spec blocks,
  validated by the page registry.

## Module API (`src/deck/`, exported as `deck`)

| Call | Result |
| --- | --- |
| `validateDeck(input, {strict})` | `{ok, diagnostics, deck?}`; each finding has a path and `details.rule` |
| `resolveDeck(deck)` | Theme palette and fonts, and per slide: absolute frames, steps, reading order, line breaks, table rows, notes. Both adapters consume only this |
| `audienceDeck(deck)` | Copy with only the fields classified as audience-visible: no notes, timing, locks, sources, sections, group names, hidden content or their assets; same ids and positions. Publish or share only this |
| `migrateDeck(input)` | Validated, current-version copy with every id written out |
| `moveSlide`, `duplicateSlide`, `removeSlide` | Slide edits |
| `moveObject`, `updateObject`, `reorderObject`, `duplicateObject`, `removeObject` | Object edits |
| `addTrack`, `updateTrack`, `removeTrack`, `moveTrack`, `choreographSlide` | Animation tracks, their running order and story beats; refused by a motion lock |
| `slideTimeline`, `slideTransition` | The timeline the player and the editor preview run |
| `setSlideLayout` | Change layout |
| `addSlide`, `addObject`, `updateSlide` | Insert content and set slide fields |
| `groupObjects`, `ungroupObjects`, `nudgeObjects`, `alignObjects`, `distributeObjects`, `rotateObjects` | Arrange objects; a group id stands for its members |
| `snapMove`, `resizeFrame`, `snapAngle` | The arithmetic of a drag, in stage units |
| `deckVariants`, `repairDeck`, `reviewDesign` | [Three looks, bounded repairs and design findings](./slides.md#brand-kits-layouts-and-design-checks); `brandTheme` is the theme a branded deck is drawn with |
| `resetObject`, `resetSlide` | Return slotted objects to the layout; free and geometry-locked ones keep their frames |
| `diffDecks(before, after)` | Added, removed, changed and moved slides, groups and objects by id |
| `describeDeck`, `DECK_JSON_SCHEMA`, `LAYOUTS` | Discovery |

Edits are pure and return `{ok, deck, diagnostics, created}`; a refused edit
returns the input deck.

An adapter must use `frame`, `text.fontSize`, `text.lineHeight`, `TEXT_INSET`
and `table.columnWidths`/`rowHeights` as given. `lines` records where the
estimate wrapped; keep text as paragraphs so it stays editable.

Font tables are regenerated with `node scripts/generate-deck-font-metrics.mjs`
(`--check` verifies them).
