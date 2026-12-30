# Slides: the web deck

`ak-render deck.yaml --out deck.html` compiles a deck (`kind: deck`, see
[deck.md](./deck.md)) to one self-contained HTML file. It plays offline, makes no
network request and carries only the audience copy: no speaker notes, timing
targets, hidden slides or hidden objects. `ak-render validate deck.yaml` reports
the same diagnostics without writing a file.

## Player API

The compiled file exposes `window.akDeck` once its script has run. Tools drive the
deck through it instead of through the markup, as PDF and PNG export do. See the
[presenter console](#presenter-view-and-rehearsal) for second-screen playback.

```ts
type State = { slideId: string; index: number; step: number; steps: number; count: number };

window.akDeck: {
  state(): State;
  /** Omit slideId for the current slide. step defaults to 0; 'final' shows every reveal. */
  goTo(slideId?: string, step?: number | 'final'): boolean; // false: unknown id
  next(): boolean;      // next reveal step, then next slide; false at the end
  previous(): boolean;  // the reverse; false at the start
  on(name: 'change', listener: (state: State) => void): () => void; // returns unsubscribe
  freeze(target?: { slideId?: string; step?: number | 'final' }): State | null;
  ready: Promise<State>; // fonts and pictures are decoded
}
```

- `change` fires when the slide or step changes, whatever caused it. It does not
  fire for the state the deck opened on; read `state()` for that.
- `index` and `count` cover the slides in the file, so hidden slides are never
  counted or visited.
- `freeze` is for capture: it shows one slide without controls, animation or
  pointer, `step` defaults to `'final'`, and from then on keyboard, pointer,
  touch and link input are ignored and the saved position is left alone. Only the
  API moves the deck afterwards. Reload to leave it. `null` means unknown id.

Each slide is `section[data-ak-slide="<id>"]`. Its `data-ak-step` is the reveal
step it currently shows (every step for slides other than the current one, and in
the file before the script runs). The current slide has the class `is-current`.

## Motion

A deck plays the `animation` tracks of its objects and the `transition` of its
slides. A deck with neither carries none of this code.

- **Cues** run by `order` (default 0), then `step`, then reading order. `click`
  takes the next click, `with` starts with the cue before it and `after` when
  that one ends; `delayMs` is added. An entrance on an object with `step: N`
  belongs to click N. Cues before the first click play on entering the slide.
  An exit or emphasis takes the reveal's click or a later one. On the same
  click it waits at least until the entrance starts, including any delay.
- **Presets.** Entrance and exit: `fade` (default), `rise`, `slide-left`,
  `slide-right`, `pop`, `wipe` (a left to right reveal, for a chart or diagram
  as a whole; its bars and nodes are not built one by one). Emphasis: `pulse`
  (default), `nudge`, `spin`, `dim`. `keyframes` (offsets from the frame) or
  `path` (positions of the top left corner in stage units, with optional Bézier
  controls) replace the preset. A track ends where its last frame says until the
  slide is left, and a later preset moves about that place.
- **Transitions.** `fade`, `none` or `morph`. Each `map` pair carries an object
  of the previous slide into one or several of this slide (a split). Objects
  without a partner fade out or in. A morph starts from the slide as it was
  left. Going back one slide plays the transition in reverse; a jump further than one slide plays none.
- **Editing.** The inspector of an [editable deck](#editing-a-deck-in-the-file)
  adds, orders and removes tracks, edits timing, easing, path points and groups
  (tracks with the same `group` share timing), sets the transition and what each
  object grows from, gives each object its own click (ahead of the exits and emphases it keeps), and previews and scrubs the
  slide. Undo covers all of it and a motion lock refuses it. Path points are
  typed, not dragged on the canvas.
- **Still views.** Under reduced motion, a theme with `motion-policy` `reduced`
  or `none`, and on screens up to 600px, nothing moves: reveals and exits happen
  at once. Print, overview, no-JavaScript, PDF and PNG show every object at its
  frame, including ones that exit. PowerPoint does too, and its report names the
  lost animation of each object and the slides that had a transition.
- **Presenter view.** The audience window plays the motion. The console's
  previews do not move: they show each object at its frame, without the ones
  that have exited by that step.

## Presenting

Open the file in a browser. Arrows, Page Up and Page Down (which presentation
clickers send), Space, a click or a swipe move through reveal steps and slides.
`O` shows every slide, a number then Enter jumps, `B` blacks the screen, `A`
autoplays, `L` loops, `F` asks for fullscreen, `T` switches light and dark, `?`
lists the keys. Keys are ignored while a text field has focus. The position is
remembered in the browser, with a way to start over. Autoplay waits while the
black screen, the key list, the overview or the jump box is open. A jump or a
link inside the deck moves focus to the chosen slide. After the overview, the
black screen or a mouse click on a toolbar button, Space and Enter advance the
deck again; a button reached with Tab keeps them, and Shift+Space moves back.
Typed digits are dropped after two seconds or any other move. An address ending
in `#<slide id>` or `#s-<slide id>` opens that slide, over the remembered
position. Links inside the deck also work when it is framed with `srcdoc`. On a
narrow screen a newly revealed step is scrolled into view, clear of the toolbar,
and a new slide starts at the top. On a wider screen under 720 px high, the
stage leaves room below for the controls so captions stay visible. A frozen
capture still uses the full frame. If the browser refuses fullscreen, the deck
hides its own chrome and says so.

At 600px and below the toolbar stays on one row: previous, the slide number,
next, overview and "More controls", which opens autoplay, loop, black screen,
light or dark, fullscreen and the key list. Escape or a tap outside closes it
without moving the deck. Each presented slide is one card as tall as the screen
on a backdrop in the theme's colours, scrolling when its words are longer.

## Theme designs

A theme preset changes more than colours. Its `skin` recipe gives the web deck
its own cover, section, title rule, panels, tables and marks (`blueprint` draws a
drawing sheet, `newspaper` a ruled front page, `terminal-mono` a console). Skins
never change a face, size or line break, so fit and overflow findings are the
same under every one. PDF, PNG and video show the skin; PowerPoint export draws
its own neutral decoration and takes only the theme's colours and fonts.

A cover, section or closing slide holding only words may be filled with the
accent. A slide with its own `background` other than `background` or `surface`
keeps that fill undecorated. A text object with `align` keeps the side it names.
To keep the plain layouts, turn the recipe off:

```yaml
theme:
  preset: executive-report
  recipes: { skin: none }
```

## Other views

- **Without script** every visible slide is shown in order with all steps revealed.
- **Print or save as PDF** gives one 13.333 x 7.5 in page per slide.
- **Narrow screens** (600px and below) reflow each slide as a column in its
  reading order. Only decoration is hidden: a shape with neither `text` nor `alt`.
  A shape with `alt` stays, with that text written under it; a line or arrow is
  drawn as a short downward rule or arrow, so it still reads as a relation. A
  line or arrow with no `alt` is kept only when it sits between two shapes that
  are shown.
- **Reduced motion** removes transitions; the content is the same.
- **Widgets** (page blocks on a slide) appear in their static form; 3D shows a
  still picture with its description.

## Presenter view and rehearsal

For an optional phone remote, see [Present with a phone on a private LAN](./deck-phone.md).

```bash
ak-render deck.yaml --presenter --out talk-presenter.html
```

The presenter file is a console for the person speaking. Open it from disk,
offline. It shows the current slide, what comes next (the next reveal step or
slide), speaker notes, the clock, elapsed and remaining time, warnings and a
slide picker.

**The presenter file is private.** It holds the speaker notes, timing targets and
section names of the visible slides, so do not send or publish it. Hidden slides,
hidden objects and sources are not in it. To share the talk, publish without
`--presenter`: that file is unchanged by any of this.

**Two screens.** `W` opens the audience window: the published deck, byte for
byte, plus a listener for the presenter's messages. Move it to the projector and
press `F` in it. Either window can drive the talk (a clicker focused on the
audience window works), and both stay on the same slide and step. The audience
window carries no notes, and is a whole player of its own. A link clicked in it
opens in a new tab that cannot reach back to it (a relative link is resolved
against the presenter file's address; a browser will not open a file from that
window, so a presenter opened from disk says so instead), and `T` there also
changes the theme of the presenter's previews:

| What happens | Result |
| --- | --- |
| The audience window is closed | A warning; `W` opens it again where the talk is |
| The audience window is reloaded | It returns to the current slide and step |
| The presenter is reloaded | Its ink goes and its black screen stays; `W` finds the same window again, still on its screen, and takes its slide, step and black screen. If you take the presenter elsewhere instead, the black screen stays and `B` lifts it |
| The presenter is closed | The audience window drops the presenter's ink and black screen, and keeps playing with the usual keys (reloading it then no longer works) |
| The presenter crashes | Its tab is still open, so its ink and black screen stay until the tab is closed; `B` lifts the black screen, and leaving the slide removes the ink |
| The browser blocks the window | A warning; allow pop-ups and press `W`, or use one screen |

To share a talk, send the published file. The audience window keeps a listener
for the presenter. Its HTML and messages omit the presenter's file address and
folder names. When the presenter runs on a website, the audience window uses
the web address in memory to resolve relative links.

**One screen.** `S` shows only the slides, filling the window, with the same keys
and position; `S` or Escape brings the console back.

**Rehearsal.** `K` starts and pauses the timer, `R` clears it, and `R` again brings
it back until a new run starts. Time is counted per slide against the slide's
`duration`, and the talk against the sum of those when every visible slide has
one (or a talk length you type). Warnings say when a slide or the talk is over time, when
little time is left and when the talk is behind the plan. Nothing about timing is
stored: it lives in the open page (the browser asks before discarding unsaved
timing) until `V` downloads `<title>-rehearsal.json` (`kind:
ak-deck-rehearsal`: talk and elapsed seconds, and each slide's id, title,
seconds and planned seconds; no notes). Only the slide position is remembered in
the browser.

**Pointer and ink.** `L` is a laser pointer and `D` draws, both on the presenter's
current slide and shown on the audience window. Ink is temporary: `C` clears it,
and leaving the slide or closing the presenter removes it. `B` blacks the
audience screen.

Other keys: arrows, Page Up and Page Down, Space and Enter move; Home, End and a
number then Enter jump; `F` asks for fullscreen; a click on the current slide
advances. Page Up and Page Down also move while the talk length is being typed,
and Up and Down scroll long notes that have focus. `--theme`, `--strict` and `--allow-overflow` work as for a published
deck; `--editable` cannot be combined with it. Library callers use
`compilePresenterDeck`.

Fixture and browser checks: `tests/helpers/presenter-deck.ts` and
`tests/browser/deck-presenter.spec.ts`. A real second display, a physical
clicker, a real pop-up blocker and browsers other than Chromium are not covered
by them.

## Editing a deck in the file

```bash
ak-render deck.yaml --editable --out deck-editable.html
```

The file opens from disk, offline, in an editor built on the same
[deck operations](./deck-agent.md) an agent uses: a slide list with thumbnails
(reorder by dragging or with buttons, duplicate, hide, delete), a canvas for
selecting, moving, resizing, turning and typing, an inspector (layout,
background, position, chart and table data, picture replacement, locks, layers)
and speaker notes.
Keys: arrows move the selection (Shift for 10 px, Alt to restack), Enter edits
text, Delete removes, Ctrl or Command with C, X, V, D, G, Z and S copy, cut,
paste, duplicate, group, undo and save. The editor speaks English, or Vietnamese
for a deck with `meta.lang: vi`.

When you leave a required number empty or partly typed, the editor restores
the last value and leaves Undo intact. This applies to positions, chart
values, click steps, motion timing and path points. Clear an optional override
such as text size to use the layout again. The Turn field sets an absolute
angle. Scrubbing the motion preview leaves the undo history intact. After a
refused edit, choosing another object or slide clears the refusal while
preserving any save confirmation.

### Placing by hand

A layout gives each object its box. Moving, resizing or turning one writes a
`frame` override beside its `slot`, in stage units, so it holds at any window
size or zoom, under another theme and after reopening. Neighbours keep their
slots and boxes. A comparison column, process step or roadmap phase is as tall as
its words: handles and locks use that drawn box, the first move or resize writes
all of it, and the other cards of the row stay as they are. A geometry lock is
about the slide, the slot and the drawn box, not about how they are written: a
patch, a whole replacement or a Docs Studio save that changes a row's words or the
theme writes the drawn box of a locked card, so the lock holds and the edit goes
through, and undoing it names no lock. When a neighbour is hidden or removed
from a shared slot, the same rule preserves the drawn box of any
position-locked object in that slot, including a figure.

- **Drag** an object to move it, a square handle to resize it (Shift keeps the
  ratio; the opposite side stays put, also when turned) and the round knob to
  turn it (Shift steps by 15°, a quarter turn catches within 3°). Moves and
  upright resizes snap to the edges and middles of the slide, the layout slots
  and other objects; hold Alt to place freely. Escape abandons a drag.
- **Several objects**: Shift or Ctrl click, sweep the mouse over empty slide,
  or tick them in the layer list (on touch). Align, space out, turn by 15° or
  90° and group them; a group moves and turns as one, and is not resized as one.
- **Layers** lists the slide front first and restacks it. Stacking does not
  change the reading order a screen reader or a phone follows.
- **Reset to layout** drops the override of one object, or of every object of the
  slide. A free object (one that never had a slot, such as a new text box) and a
  geometry-locked one keep their frames. Undo takes back one step.
- **Collisions**: the layout does not reflow around a hand-placed object. The
  canvas marks what overlaps or is turned past the edge, and the inspector says
  which object was placed by hand and offers the reset.

A frame must keep its unturned box on the stage; a change the source cannot hold
is refused. PowerPoint keeps position, size and turn of text, shapes and
pictures, and turns what the layout draws around them with them; it cannot turn a table or chart, and the export draws those upright
and reports it. Phones show a column in reading order, without positions or
turns.

Every change goes through the deck operations, so a lock refuses typing,
moving, deleting and restoring over it. A content lock also prevents hiding
the slide containing the object. Clear the named lock in the inspector before
editing. Restoring a draft keeps the unlocks its author made on that file,
unless a new lock has been set since.

The editor rebuilds every slide from the file alone. A deck with a widget that
needs a file beside the source (a `model-3d` or `point-cloud-3d` block with a
local `src`) is refused by `--editable`, with the reason.

- **Save** writes the file you confirm and says so only after the write
  completed. A refused or interrupted write leaves the deck unsaved.
- **Draft**: changes are also kept in this browser and offered again on the next
  opening. A draft is not the file. If the browser denies storage, the editor
  says so and warns before the page is left.
- **Save as a new deck** and **Export editable deck** write another copy;
  exporting does not mark the open deck as saved. **Download source** writes the
  deck as `.deck.json`.
- **Export published deck** is the deck to present: the same bytes
  `ak-render deck.json` writes, with no notes, hidden slides or objects, locks,
  history or editor. It is refused for content that would be cut off, although
  the editable file is always saved.
- **History** holds named snapshots with compare and restore, as on
  [editable pages](./editable-html.md).

The editable file holds the private source, so share it only with people who may
read notes and hidden slides. Without script, and on paper, it shows the
audience copy only. It has no player: present from a published export.
`ak-render docs studio` serves the same editor over the deck file itself, with
history and exports; see [Docs Studio](./docs-studio.md#slide-decks).

Fixture and browser checks: `tests/browser/deck-editor-fixture.ts` and
`tests/browser/deck-editor.spec.ts`; freeform editing is in
`tests/browser/deck-editor-freeform.spec.ts` and
`tests/unit/deck-freeform.test.ts`.

## PDF and PNG export

```sh
ak-render export talk.yaml --format pdf --out talk.pdf
ak-render export talk.yaml --format pdf --out - > talk.pdf   # stream to stdout
ak-render export talk.yaml --format png --out talk.png   # talk-001.png, talk-002.png, …
```

Both compile the deck and capture the player in a local Chrome, Edge or
Playwright Chromium (never downloaded), so they carry the audience copy only: no
speaker notes, hidden slides or hidden objects, and no controls. Every reveal
step is shown, motion is still and 3D figures are their still pictures. The
command prints a `note:` line for each of these that applies (`omitted` and
`deck.stills` under `--json`).

- **PDF** is one 13.333 x 7.5 in page per visible slide, printed by the deck's
  print stylesheet as text and vectors. Chromium includes structure tags for
  assistive technology. This does not certify PDF/UA conformance. With
  `--out -` the receipt goes to stderr, or is omitted if stderr is joined to
  stdout. It is one print job; the export fails
  when the page count is not the slide count. Print dates are fixed, so the same
  deck and browser give the same bytes.
- **PNG** is one file per visible slide, 1280 x 720 times `--scale` (default 2),
  numbered after `--out`. Slides are captured one at a time into staged files,
  which appear only when every slide is good. Numbered files left by an earlier,
  longer export are named in a note and never removed. A single solid rectangle
  or image covering the stage may produce a one-colour frame. Standard output and pipes
  are refused.
- A font or picture that does not load, a blank or clipped frame, or a deck that
  would not render fails the export and writes nothing. `--timeout` covers the
  whole export. The default for deck PDF is 120000 ms, and for PNG it is 60000 ms.
- A pinned drawing with estimated widths for joined letters reports
  `joined-width-estimated` in the slide's warnings. Check that the letters
  fit as intended, especially on a slide with Arabic text.
- Options: `--scheme`, `--theme` (a built-in preset), `--scale` (PNG),
  `--allow-overflow`, `--chromium`, `--timeout`, `--json`. `--width`, `--strict`
  and `--editable` are refused. The MCP tools and cloud export do not take a
  deck.

### Memory

`pnpm build && node benchmarks/deck-export-memory.mjs` (Linux) samples the
proportional set size of Node and Chromium together while exporting generated
decks with a 1600 x 900 picture on every fourth slide. One run on Chromium 153:

| Slides | PDF peak | PNG peak |
| --- | --- | --- |
| 30 | 693 MiB | 714 MiB |
| 100 | 1027 MiB | 1031 MiB |

100 is the most a deck holds. The growth is the pictures the deck carries: with
the pictures shrunk to 16 x 9 the same decks peaked at 506 to 637 MiB.

## Video export

`ak-render export talk.yaml --format mp4 --out talk.mp4` (or `webm`) writes a
narrated video of the visible slides: 30 frames a second, 1920x1080 (`--scale 1`
for 1280x720, `2` for 2560x1440), with the deck's animations, transitions and
reveal steps. A local browser draws the frames and a local ffmpeg encodes them;
nothing is uploaded and neither is downloaded.

### Audio, timing and captions

A recording is an embedded asset, named by a slide's `narration.audio` or by the
document's `audio.src`. The data is the file as base64 (`base64 -w0 intro.mp3`),
at most 8 MB a file and 24 MB a deck. For this example, use a recording at
least four seconds long and replace each `<base64>` with the corresponding
file's data. The second line appears 2.4 seconds into the trimmed recording.

```yaml
kind: deck
version: 1
meta: {title: Quarterly changes, lang: en}
assets:
  intro: {type: audio/mpeg, data: <base64>}
  bed: {type: audio/mpeg, data: <base64>}
audio: {src: asset:bed, gainDb: -18}   # optional soundtrack, played once
captions: {mode: sidecar}              # off, sidecar (default) or burned-in
slides:
  - layout: title-content
    narration:
      audio: asset:intro
      trimStartMs: 500
      cues: [{cueId: "step:1", atMs: 2400}]
      captions: [{startMs: 0, endMs: 2300, text: Three things changed.}]
    objects:
      - {type: text, slot: title, text: Three things changed.}
      - {type: text, slot: body, step: 1, text: Orders rose. Delivery got faster. Returns fell.}
```

- **Slide length** is the longest of the trimmed narration and the stated time:
  the slide's seconds from `--rehearsal <file>` (saved by the
  [presenter view](#presenter-view-and-rehearsal)), else `duration`. Narration is
  never cut.
- **Clicks.** On a narrated slide every click needs a cue: `cueId` is `step:N`
  (the Nth click) or the id of an animation that a click starts. On a slide
  without narration the clicks are spread evenly over its time, and the receipt
  says so.
- **Times** of cues and captions count from the start of the slide, which is the
  start of the trimmed narration. Each slide starts on a whole frame, so sound
  and picture do not drift over a long talk. A click starts on the nearest frame
  at 30 fps. Leave at least one frame for the opening state and for each click.
  The transition and any animations on entry must finish before the first click.
  Each later animation must finish before the next click or the end of the slide.
- **Refused**, with the JSON path and the fix: a slide with no time, a narrated
  click without a cue, a cue for no click, clicks out of order or past the
  slide, motion or a caption that would be cut off, a trim past the recording,
  a rehearsal of another deck, audio that does not decode, and a video over one
  hour. Nothing is written.
- **Captions** are written to `<name>.vtt` beside the video, or drawn into the
  picture with `--captions burned-in`. A burned caption needs at least one frame.
  WebVTT keeps the millisecond times even for shorter captions.
- **Output files.** Choose separate regular files for the video and captions,
  distinct from the deck and rehearsal file. Links, directories and pipes are
  refused. An unreadable image stops the export. Both files are staged before
  replacing either one, and a failed video rename rolls back the captions.

The video carries the narration, so share it as you would a recording of the
talk. Speaker notes, hidden slides and hidden objects are not in it. 3D figures
are still pictures. Reduced motion does not apply to the file; a theme with
`motion-policy` `reduced` or `none` gives a video without movement.

### ffmpeg, codecs and licenses

| `--format` | Video | Audio |
| --- | --- | --- |
| `mp4` | H.264 (`libx264`) | AAC (`aac`) |
| `webm` | VP9 (`libvpx-vp9`) | Opus (`libopus`) |

ffmpeg is found on `PATH` or named with `--ffmpeg <path>`; `ak-render export
doctor` says which formats it can write. A missing program or encoder ends the
export with `encoder-unavailable` before anything is written.

AK Render ships no codec and downloads none, so it distributes nothing under a
codec license. The ffmpeg you install carries its own: builds with `libx264` are
GPL; `libvpx` and `libopus` are BSD licensed. H.264 and AAC are also covered by
patents in some countries. Whether your use or distribution of an MP4 needs a
license is for you to check; WebM avoids those two codecs.

### Cost, cancelling and reproducibility

A picture that does not change is captured once and repeated to the encoder, one
frame at a time, so memory does not grow with the length. For the
[five-minute sample](artifacts/deck-video-sample.md) on 4 cores: MP4 in under
3 minutes and WebM in under 6, with ffmpeg peaking near 580 and 400 MiB and the
browser near 950 MiB. The default `--timeout` is 30 minutes, at most 2 hours.

Ctrl+C stops ffmpeg and the browser and removes the unfinished files. The same
deck, options, browser and ffmpeg build give the same bytes; another build of
either may not.

## Brand kits, layouts and design checks

### Deck layouts

A deck may declare `layouts`, and a slide names one in `layout` as it names a
built-in one. A layout is data: named slots with a stage box, the object types
it accepts, `column` or `row` flow and a text style. It cannot reuse a built-in
name, hold code or reach outside the stage. Editing operations, the editor,
audits and every export place objects in it.

```yaml
layouts:
  - name: side-title
    slots:
      - { name: title, box: { x: 80, y: 96, w: 340, h: 480 }, accepts: [text], flow: column,
          textStyle: { font: heading, size: 40, minSize: 28, weight: 700 } }
      - { name: body, box: { x: 480, y: 96, w: 720, h: 552 }, accepts: [text, chart, table], flow: column }
```

### Brand kit

A kit is a YAML or JSON file beside its pictures. Its owner approves it.

```yaml
name: Northwind
approved: true
palette:
  light: { text: '#1c2430', muted: '#4c586b', accent: '#7a2e8e', accent-contrast: '#ffffff', background: '#fdfcf8', surface: '#f1ede2', border: '#d8d0c0', info: '#1f5fbf', success: '#1d6b3c', warning: '#8a5a00', danger: '#a52424' }
  dark: { text: '#f4f0fa', muted: '#c4bbd4', accent: '#d9a0ea', accent-contrast: '#14101c', background: '#14101c', surface: '#221c2e', border: '#3a3250', info: '#8ab4f8', success: '#7fd6a0', warning: '#e8c06a', danger: '#f19a9a' }
heading: AK Geist
body: AK Geist
logos: [logo.png]
references: [mood.png]
```

```sh
ak-render design brand talk.yaml brand/kit.yaml --out branded.yaml
```

Pictures are PNG, JPEG, GIF or WebP (SVG is refused; PowerPoint draws no WebP
logo) and are embedded in the deck. Only files inside the kit's folder are
read (at most 2 MB each); a URL, a path or link that leaves the folder, another
file type, an unknown field or a kit without `approved: true` is refused.
Nothing is downloaded.

The palette and faces replace those of the theme, also a theme given with
`--theme`. The first logo is placed on every slide but `blank` ones, over the
slide's objects. `heading` and `body` are family names, several separated by
commas; a name with a stray quote or a control character is refused. Fonts are
named, not imported: a face that is not bundled must be on the presenting
computer. `references` are material for the person or agent composing the deck.
No compile, audit or export opens them; having a model look at them is a
separate step that someone has to ask for.

### Three looks

```sh
ak-render design variants branded.yaml --out looks
```

This writes `stacked.yaml` (as written), `split.yaml` (titles in a side column)
and `spotlight.yaml` (centred titles and, without a brand logo, inverted section
slides). Words, figures, pictures, notes and sources are the same in all three.
Slides with a hand-placed or locked object stay as they are, as does a slide the
new layout would fit worse. A deck of covers, quotes and other layouts that have
no alternative here differs less.

### Design checks and repair

`audit-ui` on a deck adds these warnings to its layout findings. They are
computed from the deck, without a browser. A finding that names objects also
gives their JSON paths (`paths`, such as `slides[1].objects[0]`).

Validation reports unknown fields, layouts, slots and theme presets together
with the shape errors, each with the names that are accepted. Motion, narration
and design are checked once every shape is valid. `describe deck` lists what each
slot takes, including one object per figure, step or phase.

| Rule | Reported when |
| --- | --- |
| `design/contrast` | text is under 4.5:1 (3:1 when large) on the fill under it, in the light or dark palette |
| `design/distance-readability` | text is under 18 stage units, or 14 for captions and footers |
| `design/density` | a slide has over 60 words or 8 list items |
| `design/hierarchy` | a slide has no title, or other text nearly as large |
| `design/logo-overlap` | anything, pictures and shapes included, lies in the logo's place |
| `design/brand-contrast`, `brand-font`, `brand-logo`, `brand-colour` | the kit is weak or unbundled, has no logo, or status colours decorate |
| `design/unsourced` | a chart, table, block or KPI slide has no `sources` |
| `design/pacing` | with timed slides: one is untimed, over 180 s, under 10 s, or its notes need over 170 words a minute |

`sources` is recorded, not verified: check that the figures are in what it
names. The colours inside a logo are not measured. Over a picture, a drawing or
a shape that only partly covers the text, no contrast is claimed and repair
leaves the colour as it is.

```sh
ak-render design repair talk.yaml --out fixed.yaml --json
```

Repair removes a hand-set `fontSize` or `color` that causes a finding and
returns a hand-placed object to its slot, only where that clears the finding or
lessens it: a colour that reads better than the theme's own stays. It changes no
word, figure or picture, leaves locked properties alone, stops after two passes
and lists what remains, with the reason where a lock or such a change was
refused. It also never worsens how any object fits: a change that would cut a
text, table, chart or block worse than before, on the object itself or on a
neighbour, as `validate` or the drawn slide judges it, is refused even where it
would clear another finding.

Repair checks the contrast of all visible text objects on the edited slide in
both palettes, including text that inherits its colour. It refuses changes that
introduce or worsen low contrast, even when the other palette improves. A
smaller font can raise the required ratio from 3:1 to 4.5:1. If a move would
make a previously measurable background uncertain, the object stays in place.
No `design` command writes over the input, the kit or its pictures.

## Fitting content

The stage is 1280 x 720 and scales to the window. Comparison, process and
roadmap cards are as tall as their content, equal in a row, with larger text when
there is room; a card with its own `frame` keeps it. Text shrinks only down to the
layout's minimum size, and a page block is zoomed only down to its normal size.
Figures, cards and steps that share a slot take the same size. That holds after a
resize by hand too: if the figure you made smaller needs smaller text, the figures
left in the layout take that size, though their boxes stay; a `fontSize` of your
own keeps one out of it. On a 1920 x 1080
screen block body and code text is at least 24 px, labels 20 px and the footer
16 px; deck table cells are at least 24 px, header cells at least 20 px, and a
table that does not fit at that size is reported (`deck/table-overflow`): split
its rows over two slides, or give it a wider or larger frame. A `fontSize` you
set below the minimum of its place (at most 24 px) is drawn as written and
warned about (`deck/font-size-below-minimum`). A design frame whose smallest text
is drawn under 13.5 units is warned about (`deck/frame-text-small`), with the box
that would be enough or the text size the design needs; `--strict` refuses it.
Line breaks in text, list items
and table cells are breaks and count towards the height. A chart title wraps in
full while the plot keeps most of its box, and is otherwise cut and reported.
Code on a slide has no copy button. Card, stat and KPI columns follow the number
of items and the width; a value never breaks away from its unit. A diagram with
no drawing names its components and counts every connection row.

Content that cannot fit is an error in `validate` and `render`, naming the
slide and object and how to split it: text (`deck/text-overflow`), tables
(`deck/table-overflow`), blocks (`deck/block-overflow`) and charts
(`deck/chart-overflow`). `--allow-overflow` turns these into warnings and writes
the file anyway.

Column counts, the two sides of a split and the column widths of a block are
decided when the deck compiles, from the width of its slot
(`src/deck/html/layout.ts`), and the stage draws exactly those: a split stays
side by side, a board with too many columns for one row wraps into even rows,
and a change list in a narrow slot puts each path on its own line. On a phone the
slide reflows freely. A combination of nested blocks that no browser check covers
(a container inside a container, for one) is written with a `deck/block-tight`
warning and is never refused.

Text, tables and blocks are measured three times:

| Height | What it counts | Over the frame |
| --- | --- | --- |
| certain | The parts every theme draws, with the narrowest face a stack can lead to | Error: `deck/text-overflow`, `deck/table-overflow` or `deck/block-overflow`; no file without `--allow-overflow` |
| usual | The reference face of the stack | Warning: `deck/text-likely-cut` or `deck/block-likely-cut`, with about how much is over. `--strict` refuses the slide |
| upper | The widest face, with room to spare | Warning: `deck/text-tight` or `deck/block-tight`. `--strict` still passes |

A slide is silent only when the upper height fits. The reference face is the
embedded face itself for a bundled theme font. For a system stack it is Geist
(sans-serif), Fraunces (serif) or JetBrains Mono (monospace), the faces bundled
with AK Render; your screen may draw something a little narrower or wider. A
named font without a width table, and text the reference face has no letters for
(Arabic, Hebrew or Thai, for one), get no usual height: they are reported as
tight at most. For blocks the usual height is the reference face's estimate
scaled, per block type, to what Chromium draws (`src/deck/html/usual-scale.ts`),
so it is a likelihood and can miss in either direction: look at every warned
slide. PowerPoint export reports the same text and table verdicts and records a
likely cut object as a major loss, which `--strict` refuses.

To act on a likely cut, shorten the content, give the object a larger frame or a
full-width slot, or split the slide.

`tests/browser/deck-fit-sweep.spec.ts` checks the certain, silent and likely-cut
results against Chromium on one Linux machine; the system faces of macOS and
Windows were not measured. A block with no
static form (a dialog, a calendar, or a `chart` or `image` block, which have their
own object types) is refused. A
[design frame](canvas-bridge.md#slide-decks) (`canvas-frame`) is fitted whole into its object's box
instead of being zoomed like a page block. A chart name too long for its place is shortened on
the slide, reported, and kept in full in the chart's hidden table. A value
label with no room is left out ([rule](#chart-value-labels)), and the value stays
in that table; on a phone such a chart also lists its values under the drawing.
A line chart sets its highest, lowest and last values further off, tied to their
points, before it leaves one out. A pie in a narrow box names its slices under it.
The words on a filled shape are given a readable colour when the default one is
under 4.5:1; an author's `color` is kept and reported (`ui/text-contrast`), in
the web deck as in PowerPoint. The label of a line, an arrow or an unfilled
shape takes the slide's own ink and stands above the stroke. On any slide
background other than `background`, blocks and tables sit on a panel in the
page's colours, so their own cards and words read as they do on a page. A table
column of figures is right aligned; its `n/a`, dash and empty cells do not count.
A column that starts after one takes a little more room before its words.
On a phone a table too wide for the screen scrolls sideways, keeping words whole.
Stats, people and accordion blocks are set at fixed sizes on a slide: stats keep
two columns with a smaller figure in a narrow slot, and three or more accordion
sections take two columns where the slot is wide enough. Pie and
doughnut charts refuse negative or all-zero values (`deck/chart-values`). A link written `#<slide id>` goes
to that slide; a link to a hidden or unknown slide keeps its words and loses the
link, with a warning.

## Chart series and colours

A deck chart takes up to 8 series of up to 50 categories; a ninth series or a
fifty-first category does not validate. A pie or doughnut has one series, with a
colour per slice. From the ninth slice the colours come round again in the same
order, so the legend order and each share tell slices apart, and the last slice
never takes the colour of the first.

The eight colours come from the theme, separately for light, dark and each slide
background, and are the same in the web deck and PowerPoint. The first is the
accent. Each has at least 3:1 contrast with a `background` or `surface` slide,
and two series are told apart when they are at least 12 apart in Oklab (times
100), at least 8 under simulated protanopia and deuteranopia, and at least 10 in
CIEDE2000. Every built-in theme meets this for all eight on `background` and
`surface` slides.

Some `accent` and `muted` slide backgrounds cannot hold eight colours that far
apart. A pair that falls short is also given a second mark in both outputs: the
later series has a dashed, dotted or dash-dot outline or line, and on lines a
different marker shape. On `accent` and `muted` slides the first two series also
take different marks when they are not 2:1 apart in lightness. Contrast is stated for the solid colour: the web deck
fades the foot of a bar and fills an area translucently. Charts on ordinary pages
keep their own colours.

## Chart value labels

The web deck and PowerPoint follow one rule. A series is labelled at every point
only when every label fits, and otherwise at its highest, its lowest and its
last point, where those fit. An area chart with several series labels the top
edge and the last point of each series. Line and area series with exactly the
same value in one category share a marker and one label there. Values that
only look equal after rounding stay separate. A large number takes the axis's
short form (`1.25T`), and the data keeps full precision.

A label is left out when it would leave the chart, cover another label, a mark,
axis text or a series line, or could be read as another series' value. On line
and area charts that last test asks a label to be clearly nearer its own point
than any other series' point. A label above the upper of two points in one
category, or below the lower, only has to be nearer, so lines that run close
together keep their labels. A value left out stays in the chart's data, and the
export report says how many were left out.

## Visual snapshots

`fixtures/decks/snapshots/` holds contact sheets of the keynote decks (light,
dark, Vietnamese and print) for review by eye. `tests/browser/deck-snapshots.spec.ts`
checks structure (objects stay on the stage, text stays at least 16px for the
footer, 20px for labels and 24px for body text on a 1920 x 1080 screen) and never
compares pixels. Regenerate the sheets after a visual change:

```sh
UPDATE_DECK_SNAPSHOTS=1 pnpm exec playwright test tests/browser/deck-snapshots.spec.ts --workers=1
```
