# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Release mechanics and the compatibility contract live in
[docs/release-policy.md](./docs/release-policy.md).

## [Unreleased]

### Added

- `digest-list` takes `variant`: `briefs` (a strip), `highlights` (numbered
  links) or `ranked` (ordered by each item's `value`, with bars that compare the
  items of that list only). `editorial-layout` takes `rail`, a summary column
  read before the lead, and a `stats` item takes `href`. (#545)
- The `news-digest` intent of `compose` takes `highlights`, placed in the
  front-page rail, and `issue.note`; `investment-report` takes `highlights`.
  (#545)
- A `story` holds up to four blocks in `blocks` (chart, stats, KPI cards, data
  table, benchmark comparison, quote, image, callout or text) and up to four
  `signals`, each with its source and a `reported` or `inferred` basis. (#545)
- `chart` takes `highlight`, a series or category to pick out; a name that
  matches neither is a warning. A single series takes the accent while the rest
  turn muted; where the legend colour is the only key (pie, donut, several
  series) the marks keep their colours and the others fade. (#545)
- The `news-digest` intent of `compose` takes `figures`, `compare`, `quote` and
  `signals` on a story and turns them into stats, a highlighted bar chart, a
  quote and story signals. (#545)
- `story`, `card` and `card-grid` items take `why`, `caveat` and `status`, and
  `references` items take `kind`. The page shows them as labelled lines, text
  flags and source chips, in the page language. They are what the author
  states; nothing is inferred. A deck outline composed from the page carries
  the status, why, caveat and signal lines of its stories and cards. (#545)
- The `news-digest` intent of `compose` takes a lasting story `id`, `why`,
  `caveat`, `status` and `sources[].kind`, and `investment-report` takes
  `sources[].kind`. An id that repeats, is reserved (the compiler's own ids and
  the `ref-` and `ak-` prefixes) or would take another heading's anchor is
  refused at its path. Inputs that use none of these expand as before. (#545)
- `compose` takes `content.locale` for both intents and writes its own headings
  and labels in Vietnamese for `vi`. (#534)
- Quick audit reports `ui/broken-anchor`, a warning for an in-page link whose
  target does not exist. (#533)
- The `ak-render` skill, as installed for the CLI and as served by the MCP
  servers, covers the page language and in-page links.
- Each theme preset now has its own deck design: cover, section, title, panel
  and table treatments follow the preset's `skin` recipe in the web deck, PDF,
  PNG and video. `theme.recipes.skin: none` keeps the plain layouts, and
  PowerPoint export is unchanged. (#523)
- `describe deck` says what each slot takes and what one object of a
  `kpi.metrics`, `process.steps` or `roadmap.phases` row stands for, and deck
  audit findings carry the JSON `paths` of the objects they name. (#523)
- Docs Studio's empty state has **New document** and **Import a page**
  buttons. (#524)
- Local MCP `export` writes a spec or deck to PNG, PDF or (deck) PPTX, and
  `show: true` returns the PNG as image content so an agent can look at its
  page. `repair` (in place), `audit-ui`, `audit-motion` and `publish` take
  `file` like `validate` and `render`. `export` writes to exactly the `out`
  path given, attaches a slide asked for twice once, and refuses `slides`
  without `show`. (#527)
- Skills over MCP serve chart and slide-deck references, and the MCP skill
  covers decks and the `document` tool. (#527)

### Changed

- Every built-in preset now draws callouts, code panels and diagram fallbacks in
  its own way. `editorial` and `product-studio` align section headings with the
  content below, and `terminal-mono` keeps its scanlines on the title only.
  (#525)
- MCP `catalog` answers with the compact text the CLI prints (about a third of
  the size); `format: "json"` returns the previous listing. (#527)

### Fixed

- The aside of an `editorial-layout` fills its column from 1100px up; its blocks
  no longer shrink to the width of their content. Pages with an
  `editorial-layout` change bytes. (#546)
- A long figure in a `stats` block stays on one line and shrinks to its cell
  instead of breaking inside the number or being clipped, and keeps the theme
  size wherever it fits, also where digit groups are spaced apart and where the
  list sits in a rail or an aligned stack. A long word with no place to break in
  a stats label, a stats value, a `quote` attribution or a `newspaper` callout
  or alert no longer makes the page scroll sideways. Only pages holding text
  that long, and `newspaper` pages, change bytes. A currency or percent sign
  written apart from its number, as in `12 500 000,00 €` or `62 %`, stays on
  the number's line. (#547)
- A headline link of a plain `digest-list` takes a tap over the first 44px of
  its item on screens up to 768px, and no word moves; the text past that can
  still be selected. An item shorter than that, such as a bare headline, grows
  to it, so a list of bare headlines stands taller on phones; on paper it does
  not. Only pages with such a link change bytes. (#548)
- Timeline dates on `paper-ink` and `data-console` slides read clearly over the
  patterned stage: they take the accent mixed toward the text colour. Only deck
  output in those two themes changes bytes. (#549)
- The descenders of a `publication-header` name no longer run into the tagline
  or blurb under it: the name keeps room below that grows with its size. Only
  pages with a masthead change bytes. (#552)
- An export that runs out of budget while the browser is still answering now
  reports `timeout` instead of failing with an uncaught Playwright error and
  never ending. It waits for that answer, up to two seconds past the budget,
  before it closes the browser; this covers PNG, PDF and video export. (#553)
- A side column of `main-aside` or `rail-layout` that is taller than the window
  no longer hides a focused link: one with links or controls is capped to the
  window and scrolls by itself, and stands at full height in print and in PNG
  export. A short column sticks as before. Only pages with one of these two
  blocks change bytes. (#554)
- A PNG export of a whole page no longer cuts off code, roadmaps, tables,
  kanban boards, diagram flows or a long contents list. Before a PNG or local
  PDF export, and before `audit-ui` evidence, each table, board and flow is
  measured, and one that fits is captured as it reads. A table that does not
  gives up its minimum width, then wraps at spaces with figures and dates held
  whole, then sits tighter, then takes smaller type, never under 12px, and only
  then stacks each row into a card of labelled values, titled by its first cell,
  with the values two across where they fit. A figure or date that would be set
  on two lines is held whole from the start. A status pill in a measured table
  is never set smaller than it reads unfitted, or than at a tighter step. A board wraps its columns, and a flow that does not fit in a
  row, or whose edge labels would lie over its nodes, runs top to bottom. Also
  in the picture, long code lines wrap, including in a block with `motion`, a
  roadmap takes the width it has (in a side column, one with three or more
  periods is listed by period), the strip of a narrow `rail-layout` stacks and
  the contents list stands at full height. The layout rules for a measured
  table or board come with the exporter, not with the page. A table nothing
  measured, printed from a browser or exported to PDF by the cloud service,
  wraps, and in a narrow column or with many columns shares the width evenly.
  Pages with code, a table, a roadmap, a contents list or a `sidebar-layout`,
  `main-aside` or `rail-layout` change bytes. (#555)
- A cell of a plain `table` keeps a figure with spaced digit groups, such as
  `1 250 000`, and an ISO date such as `2026-01-31` on one line, read or
  exported. Pages with such a cell change bytes. (#555)
- On paper, long code lines and tables stay in their columns, and the blocks of
  a side column or a rail follow one another at the full width of the sheet,
  none laid over another where a page ends, with a figure or callout there kept
  on one page. Pages with a `sidebar-layout`, `main-aside` or `rail-layout`
  change bytes. (#555)
- A chart in a column of a layout (the rail of `rail-layout`, the side of
  `main-aside` or `sidebar-layout`, the rail, secondary or aside of
  `editorial-layout`, or a `grid` or `bento` of several columns) also carries a
  slim drawing, used under 267px, so its lettering is 9px or larger where it
  was as small as 5px. In the strip of a narrow `rail-layout` such a chart is at least
  18rem wide, or 85% of a narrower strip. The strip scrolls by itself: the page
  no longer scrolls sideways with it. Only pages with such a chart or a
  `rail-layout` change bytes.
- A chart 560px to 685px wide on a page, as in `main-aside` at 768px or on a
  printed sheet, has lettering of 9px or larger. From 620px, as on a sheet, a
  chart with axes, rows or cells draws across its canvas with larger labels and
  the figures that fit, where that keeps its names apart and says no less than
  the narrow drawing; elsewhere it uses the narrow drawing. A treemap there
  draws its narrow layout across the full width, so its small parts are named
  too. Where a page shows
  a narrow drawing in a canvas wider than it, it now starts in line with the
  title instead of standing centred (a ring stays centred). The
  `minimal` chart recipe of `data-console` and `executive-report` no longer sets
  labels smaller than the other themes. A value label of a line, area or scatter
  chart, on a sheet or in a narrow or slim drawing, is shown only where it
  stands plainly nearest its own point, by its middle and by the edge of its
  box; a sheet may set it under the point, or beside a scatter dot. Points on
  one spot that say one thing share one figure. The point and the table still
  give a value left out.
  Names written in Japanese, Chinese, Korean or full-width letters get the room
  those take, so they are not drawn over one another, and a long one is
  shortened to the room there is. On a wide screen a funnel shows as many of
  them as its name column holds, and starts its longest bar a little further
  along. Pages with a chart change bytes.
- On paper a section title, with the rule over it, and a roadmap period name
  stay on the sheet of what follows them. The columns of a `newspaper` front
  page follow one another on a portrait sheet. A diagram shown as a list starts
  on the sheet of its title. A tab panel title printed with its panels stays on
  the sheet of its panel. Only pages with a section title, a roadmap, a
  diagram, tabs or a broadsheet front page change bytes.
- On paper a `story` headline stays with its kicker, its source line and the
  start of its text, so a sheet no longer ends in a headline whose source or
  text is on the next one. On paper a story is set as a column of boxes instead
  of a grid, in the same places. Only pages with a story change bytes. (#557)
- On paper a chart is held whole, so its title is never left at the foot of a
  sheet with the drawing on the next, and no sheet ends in an empty part of a
  chart. This can move more to the next sheet, so on a page with a chart an
  accordion item's title stays with what follows it. Pages with a chart change
  bytes.
- On paper the footer line of a page stands closer and takes the end of the
  last block with it instead of a sheet to itself, also where the page ends in
  a section. A section that a link on the page points at keeps its box, so the
  link still works in the PDF; the footer can then stand on a sheet of its own.
  What reads as one thing in that block, such as a card, a callout,
  a call to action, a figure with its caption, a calendar, a list item or a
  code or terminal panel of under twenty lines, is not cut for it, and a header
  stays with what it opens. Long code, lists and tables run over as before.
  Every page changes bytes; decks do not for this.
- On paper a night band stays inside the sheet, so a link to its section works
  in the PDF.
- On paper a table keeps its header with its first row and does not cut a row,
  and a sortable data table that runs on shows its column names again at the top
  of each sheet instead of an empty band. A figure card of `stats` or `kpi` is
  not cut in two, and a `stats` list of up to twelve figures is held whole. A
  longer one runs over, and its last row keeps to the columns of the rows above
  it; on a deck slide, which never runs over, it keeps the columns it has on
  screen. Pages with a table, `stats` or `kpi` change bytes.
- A live preview patches the first table, code panel, hero, long figure or long
  attribution of a page, and a chart moved into a column, into the frame in place
  instead of reloading it. A live frame carries those sheets, and the copy button
  of code panels, from the start.
- A hero with a very long word in its eyebrow or description no longer scrolls a
  phone page sideways or loses the end of the word. A short phrase in a stats
  value, such as "light + dark", now wraps only at its spaces: where a narrow
  cell would split a word, the figure is set slightly smaller. The values of
  such a list, worded ones included, are set at one size. Pages with a hero, or
  with a stats value that has such a word, change bytes. (#556)
- A `timeline-3d` block no longer makes its page scroll sideways on a 320px
  screen (#543).
- Pages with `lang: vi` no longer show English compiler labels in data tables,
  progress, code review and reference blocks, the diagram viewer and motion
  controls, 3D blocks, or the deck player, presenter and phone remote. The
  Vietnamese "Next" button now reads "Tiếp theo", and a wide point-cloud table
  no longer scrolls the page sideways on a narrow phone. (#538)
- A deck outline composed from a Page Spec keeps the slots of layout blocks and
  reads the page's `meta.locale`. (#539)
- The editorial audit reads story titles inside sections. (#540)
- `validate` and `repair` no longer suggest renaming a list or map to a field
  that cannot hold it, such as `sources` to `source` on a story. (#537)
- An in-page link to a section `id` (`#stories`, as a masthead section link)
  now reaches that section instead of going nowhere. (#533)
- An in-page link to a story or titled card `id` now reaches its headline
  instead of going nowhere. Pages with no such link are unchanged. (#545)
- `validate`, `repair` and `compose` warn when the text reads as Vietnamese but
  the page language is not, so chrome is no longer silently English. (#534)
- Publication pages: a front-page lead far shorter than the column beside it
  takes the next stories under it, counting the rail, and a composed page keeps
  the composer's placement; a lone section story is aligned with its heading, a drop cap no
  longer splits an opening label, a masthead name no longer starts a line with
  its dash, and a broadsheet callout keeps a readable line length and a steady
  left edge. (#535)
- In Canvas Studio, a picture that was still being read when a design failed to
  load no longer clears the message about another file that was not added.
  (#532)
- A black screen set in the audience window just as the presenter connects
  stays up, instead of being undone while the presenter shows it as on. (#532)
- `validate` and `repair` report a `canvas-frame` whose `widgets` entry has a
  numeric `layer` or `block` instead of crashing with a `TypeError`.
- On a phone the presented deck keeps its toolbar on one row, with less used
  controls under "More controls", and shows each slide as a full-height card on
  a themed backdrop. In a Vietnamese deck (`meta.lang: vi`) the controls in
  that panel are named in Vietnamese. (#523)
- Bullets on a centred slide stay beside their words, and a short table no
  longer stretches its rows over the whole frame. (#523)
- Deck validation reports unknown layouts, slots and theme presets in the same
  pass as shape errors, and names the accepted values. (#523)
- Edit and Review mode keep the page's design: the hero's eyebrow, frame,
  display size, title accents, actions and picture, the callout's tone word and
  icon, section heads, and list, table and code titles look as they do in Read.
  Published HTML and saved specs are unchanged. (#524)
- Edit and Review mode also keep the callout title and code caption styles of
  presets such as `editorial` and `newspaper`, and on a Vietnamese page a
  callout added in Edit mode is labelled in Vietnamese. (#524)
- Table cells in Edit mode sit side by side instead of stacking. (#524)
- The floating editor bar is opaque, so charts do not show through it, and the
  save options arrow is joined to **Save**, so it no longer reads as part of
  **More**. In Docs Studio the bar stays on one row on a 1440 px screen. (#524)
- Docs Studio's header takes two rows instead of three on a phone, and the
  "not opened yet" label is no longer coloured as a warning. (#524)
- On a 320px screen Docs Studio puts the theme button beside the title, so it
  no longer wraps to a third header row. (#524)
- Funnel, waterfall, heatmap and gauge charts fit a phone and a narrow card:
  under 560px they switch to a narrow drawing with readable labels, instead of
  scrolling values out of sight or shrinking text. Every value is on screen
  except a heatmap cell's, which shows on hover or focus as on the wide drawing.
  The wide drawing is unchanged. (#526)
- A KPI card with a signed `delta` and no `trend` shows the arrow its sign
  states, not a neutral arrow. It is judged good or bad only when `good` is
  written, and a delta without a digit states no direction. A written `trend` is
  kept as it is. (#526)
- A page with a Vietnamese `meta.locale` no longer mixes English into its own
  chrome: badges, chart and table labels, buttons, the calendar, the words the
  page script writes after load and screen-reader text are in Vietnamese, VND
  prints as `1.234.568 ₫`, and dates and yes/no follow. Words you write are
  never translated, and English pages are unchanged. The 3D runtime, the
  diagram viewer, decks and the editor stay English. (#526)
- `audit-ui --preset publication` (CLI and local MCP) starts the same browser
  `export` does, so an installed Chrome or Edge no longer ends in
  `audit/browser-unavailable`; `AK_RENDER_CHROMIUM` is honoured. (#526)
  An installed browser that will not start (a snap stub) now falls back to
  Playwright's, and a bad `AK_RENDER_CHROMIUM` is answered with a fix that says
  to correct it.
- `audit-ui` evidence screenshots are taken at rest: a counting figure is no
  longer caught half way, and entrance animations no longer hide a title.
  (#526)
- A diagram without an adapter names nodes by label instead of repeating raw
  ids, gathers each node's outgoing connections under it, numbers a sequence,
  turns long or narrow chains vertical, and drops a drawing title or `caption`
  that repeats the block heading. Slides keep their compact list. (#525)
- The still picture of a 3D scene (no JavaScript, no WebGL, print, export) shows
  its floor, contact shadows and shaded solids instead of flat circles. (#525)
- `validate` suggests and `repair` applies safe fixes for common wrong names
  (`time` for `when`, `description` for `text`, `checked` for `done`,
  `children` for `blocks` and others), a number where text is wanted and a lone
  string in an object list. A YAML `{ text: Yes, two months }` comma gets a
  quoting hint, and a YAML repair renames keys in place, keeping comments. (#527)
- `repair` writes only the values it fixes: long lines, numbers such as `007`,
  flow maps, spacing and integers too large for a JavaScript number keep their
  source text, in YAML and JSON.
- `describe --compact` names the `blocks` slot and shows chart `series` fields;
  one unknown type no longer fails a `describe` batch and names close types or
  where a deck or compose intent is described. `search-catalog` finds chart
  kinds and slide decks, and a mistyped command suggests the command. (#527)
- The `initialize` instructions of the local and hosted servers no longer
  point older MCP clients at a skill they cannot read. (#527)
- Bar, line, area, donut, progress, scatter, histogram, stacked and treemap
  charts fit a phone and a narrow card: under 560px they switch to a narrow
  drawing, so values are read without scrolling. A treemap cell too small for
  its name is listed under the drawing. A chart with `labels: auto` that shows
  only some of its values keeps the wide drawing, scaled, on a phone. The wide
  drawing is unchanged, and pages with these charts change emitted bytes.
  (#530)
- A negative value that reaches the floor of a bar chart sits inside its bar
  instead of over the category label. (#530)
- One very long KPI figure shrinks on its own; the other figures of its grid
  keep their size. (#530)
- Tilted KPI cards (the `paper-ink` preset) no longer make the printed page a
  pixel too wide. (#530)
- MCP and CLI `repair` with `file` keeps comments, layout and large integers
  when a fixed value is a block scalar or carries a tag. A file it cannot fix
  in place is left untouched and reported as not repaired instead of being
  written out again. (#530)
- `export` falls back to Playwright's browser when the installed one will not
  start, as `audit-ui` does. (#530)
- A page with an underscore locale tag such as `vi_VN` shows the editor in
  Vietnamese. (#530)
- `audit-ui` evidence screenshots leave out the floating "Select text to
  comment" hint. (#530)
- The `kpi` `good` description says that an inferred delta without `good` shows
  only an arrow. (#530)
- `repair` no longer rewrites a flow collection that holds a YAML alias or a
  comment when it would expand the alias or drop the comment: it wraps the
  source where it can, and otherwise reports the fix as not applied. (#530)
- A file that is not UTF-8 is refused instead of being written back with
  replacement characters, by `repair` and `patch` on a file, the CLI, the
  document store, and the Motion and Canvas studios. Backups in the document
  store keep the exact bytes. (#530)
- Narrow scatter and line drawings wrap long axis titles and marker labels onto
  their own lines, and narrow stacked bar, bar and waterfall drawings give a
  marker its own line, so nothing is cut or drawn over a value. (#530)
- Long category names on a wide chart are clipped only where they would run
  into each other, between whole characters, and marker labels that would
  overlap take separate lines. (#530)
- `patch` on a spec file keeps its byte order mark. (#530)
- A pie or donut with a negative value warns that the value is left out of the
  slices and the total. (#530)

## [0.9.0] - 2026-12-30

The 12 built-in themes now each look distinct, and pages read and print better on
phones, from a dark scheme and on paper. Editable pages reorder blocks by
dragging, saved documents can restore single blocks, and agents get theme
descriptions and clearer errors.

**Pages rendered with a built-in preset, including the default `editorial`, or
with a custom preset that extends one, change their appearance and emitted
bytes. Slide decks on those presets may change too.** Compiled pages also
preload their embedded faces, which adds about 50 to 150 KB to a file.
`validate` now fails on a theme preset it cannot find, even when you replace it
with `--theme` at render time. Pin 0.8.0 if you need the earlier behaviour.

This release publishes the npm package and the plugin files. It deploys no Cloud
Worker, so a hosted server gets the hosted changes listed here only with its next
Worker deployment.

### Changed

- The 12 built-in theme presets now look clearly different, not only in accent
  and display face. Each has its own page atmosphere, hero, section heads,
  panels, KPIs, tables and light and dark palette, through a new `skin` theme
  recipe (`skin: none` turns it off). Pages rendered with a built-in preset,
  including the default `editorial`, or a custom preset that extends one,
  change their appearance and emitted bytes; slide decks on them may too. (#511)
- `themes` (CLI and both MCP servers) lists each preset's mood, best use, fonts
  and light colours, one line each, and `themes <name>` (MCP: `name`) gives one
  preset in full. (#512)
- MCP servers now serve a tool-based `ak-render` skill, with a section for the
  local or the hosted server, plus reference files for themes, recipes, common
  diagnostics and `patch`. `npx skills add` still installs the CLI skill, which
  gains the same references. (#512, #295)
- The local MCP `render` and `validate` tools also take `file`, a spec file, in
  place of `spec`. Errors name the next step: a path passed as `spec`, a missing argument, and
  near names for an unknown theme, block type or motion recipe. A `patch` that
  applies nothing no longer echoes the spec back. (#512)
- Pages read better without a pointer or a wide screen: uncrowded charts show
  their values, a single line gets an area wash, sparse charts scale to phones,
  `metric-breakdown` is a card, long KPI figures such as "182 ms" no longer
  wrap, four KPI cards sit in one row where they fit and pair up on phones, and
  long title words fit a 320 px screen. Phone tables lose a stray header
  underline and a doubled card border. (#513)
- The landing page clarifies OAuth inactivity expiry, the local MCP
  `publish` tool and the minimum Node.js version. (#504)
- The AK Render landing page now opens a sample slide deck and an editable
  document, shows Canvas Studio and links to 3D and social post demos. (#502)
- Canvas Studio keeps offscreen clipped artboards out of the browser's paint
  work, reuses unchanged SVG roots and narrows pointer picks before checking
  geometry and locks. [Stage measurements](./docs/canvas-profile.md) cover
  100 to 20,000 layers on software rendering. Hardware checks remain open. (#263)

### Added

- The 3D benchmark reports measured live-model tokens and round-trips for the
  bars, network and globe tasks, naming their source; the other fixtures keep
  the labelled estimate. (#183)
- Editable pages reorder blocks by dragging a handle shown beside the hovered
  or selected block, by mouse or touch, with a drop line, Escape to cancel and
  one-step undo. Block ids are kept, and Move up/down and Alt+arrows work as
  before. Published HTML is unchanged. (#519)
- `document restore` takes `blocks` (CLI `--block`), locally and hosted, to
  bring back only those blocks from a revision. The hosted `document` tool and
  REST API also read single blocks (`blocks`), and their diff and conflict
  answers name changed blocks inside other blocks. A block without a written
  `id` is matched by its content, so the restore is refused when it may have
  been rewritten or moved, and a changed asset left in place is listed in
  `keptAssets`.
- The Cloud Worker configuration enables Cloud Documents for pages, slide decks
  and Canvas designs in production. Live preview supports hosted media, and
  report destinations default to private access. Local files still require an
  explicit upload. (#508)
- [Canvas prototypes](./docs/canvas-prototype.md) connect screens with typed
  links, transitions, overlays and Back. The optional local command writes a
  standalone keyboard-accessible HTML preview with static routes for print and
  script-free viewing. The additional .fig check runs only on pinned test files
  outside the package. Handoff refuses offscreen layers and clipped text or
  hotspots even inside rotated, rounded and nested frames. Full-screen hotspots
  still fit when a rotated viewport rounds to four decimals. (#272, #488, #490)
- An [offline graph workspace](./experiments/canvas-graphs/README.md) adds
  sticky notes, connectors, mind maps, architecture diagrams and optional
  DAG checks. The editor keeps labels and links through drag, re-layout,
  undo and export. Word wrapping respects Vietnamese combining marks and
  the sample keeps connector captions clear of cards. Moving a card updates
  its position and affected connectors in place. Wide uppercase and mixed
  labels fit the cards in both the editor and published diagrams.
  (#273, #483, #484, #485, #489)
- The opt-in [local Canvas registry](./experiments/canvas-registry/README.md)
  supports private and community libraries, independent review, caller-scoped
  discovery, offline pins, rollback and revocation. Each extension release
  needs a separate CLI grant for its declared built-in operations. Library
  listings accept only the name and type of each required token. (#274, #486)
- The [Canvas source diff experiment](./experiments/canvas-sync/README.md)
  maps reviewed edits back to HTML, TSX and CSS literals. It stages new
  copies, checks build, behavior and visual evidence against the candidate
  hashes and can restore the original bytes in a separate directory. (#268)
- An opt-in [Canvas workspace for Motion Studio](./experiments/canvas-motion/README.md)
  edits layer keyframes, paths and morph targets, freezes SVG frames and
  exports silent MP4 or WebM clips. Open a separate 3D scene to edit objects,
  camera and materials. Studio hides its cover while editing to keep the
  preview in place. The Night flight example keeps the swift clear of
  the heading throughout the clip. Tab and Shift+Tab now keep their place
  in both inspectors. Available from a source checkout. (#271, #473, #475, #476)
- Optional local [Canvas task branches](./docs/canvas-tasks.md) let a human
  review each agent's proposed artboard edits, detect changes to shared tokens
  and components, cancel work, approve a merge or undo it. (#266)
- Optional Canvas Cloud collaboration keeps Studio on the user's machine.
  Explicit uploads, document grants, layer comments, recent activity, revision
  checks and local copies let people compare concurrent edits before choosing
  what to save. The Cloud panel omits empty change notices. Editors can
  download a separate draft when a newer lock prevents restoration. [Guide](./docs/canvas-cloud.md) (#265, #461, #466)
- A separate [Canvas graphics experiment](./experiments/canvas-graphics/README.md)
  adds Boolean paths, editable masks and networks, explicit outline and raster
  effects, and a bounded static PDF reader. Each import keeps the original
  PDF and reports conversion limits per object. (#269)
- A [local Canvas import experiment](./experiments/canvas-import/README.md)
  converts approved HTML and static TSX snapshots into editable layers and
  reusable components. It records private source mappings and omissions,
  leaves source files untouched and never runs imported code. (#270)
- A [repository-only Canvas experiment](./experiments/canvas-codegen/README.md)
  proposes React and Vue components with Tailwind utilities from a reviewed
  local component map. It reports unsupported layers and leaves existing
  project files untouched. (#267)
- `pnpm canvas:matrix` checks native design files, scoped edits, local and
  embedded editing, offline handoff and reader output before a Canvas
  release. The [release matrix](./docs/canvas-matrix.md) records the open
  hardware, native input and Figma checks. (#264)
- `canvas export --format editable-html` creates a private offline editor for
  the whole design. Edit plain text, move layers, save an independent copy or
  download the native source. Publish a single frame without the editor or
  source using `--format html`. [Editable HTML](./docs/canvas-export.md#editable-html)
  explains the file picker and download fallback. (#261)
- Embed a Canvas in a browser with `@bestagentkits/render/canvas-sdk`.
  Each mount keeps its own selection, undo history and permissions. Hosts can
  load native files, edit with the Canvas commands, save a design and export
  a frame to SVG or HTML offline. A small host example is included. (#260)
- A repository-only experiment checks two-way `.fig` exchange on pinned fixtures
  and rejects blank visual comparisons. Public import and export remain disabled.
  (#258, #444)

### Fixed

- The hosted `validate` also refuses a theme preset that is not built in.
- `validate` (CLI and local MCP) reports a theme preset that `render` would not
  find, at `$.theme.preset` or `$.theme.extends`, naming the closest one. The
  local MCP `file` argument now says which file is a directory or empty, and what
  to pass instead.
- A page printed or exported to PDF from a dark scheme, by the system setting or
  the theme toggle, uses the light palette, so text stays readable on white
  paper. `export --format pdf --scheme dark` of a page now gives a light PDF;
  decks keep the chosen scheme. (#515)
- With background graphics off, primary button labels and the recommended plan
  badge keep their fill, the feature matrix's "not included" cross prints, and
  wrapped metric breakdown shares stay right-aligned.
- Charts print whole, phone chart canvases stay clear and their labels no longer
  stack.
- Every preset keeps the edge shade that shows a table scrolls sideways.
- A live preview frame paints once its embedded faces are ready, so a title no
  longer wraps in a system font and then shifts the page.
- A compiled page preloads its embedded heading and body faces, so a long title
  no longer paints in a system font and then moves the page. Those faces appear
  twice in the file (about 50 to 150 KB more). (#517)
- Gradient figures, call-to-action titles and outlined marquee words print in
  solid ink, so they no longer vanish when background graphics are off.
- KPI figures in one grid share one size, a long hero title word shrinks the
  title only as far as it needs to on a phone, metric breakdown labels no longer
  break inside a word in print, and `newspaper` pads its bordered comparison.
- Cloud smoke tests check the registered OAuth audience on staging and
  the official Worker fallback hostname. (#509)
- The Canvas Studio import test now uses enough refused files to scroll
  60 pixels with different system fonts. It checks the exact position before
  and after the list is rebuilt. Studio behavior is unchanged. (#499)
- The Docs Studio deck test compares complete exports with the CLI and opens
  a fresh connection for each download so a busy test run cannot reuse an
  expired socket. Exported files and the Studio server are unchanged. (#497)
- The diagram stylesheet check now inventories standalone Canvas prototype
  animations separately and still checks every name reserved by a compiled
  page. Generated pages and adapter rules are unchanged. (#493)
- Frame exports now judge clipping against the artboard’s position on the canvas.
  An artboard far from the origin could incorrectly report its visible layers as
  outside the frame. (#482)
- Canvas command help lists local commands first again and includes the
  optional Cloud commands at the end. (#470)
- The suggested-command check distinguishes static Canvas CLI usage and
  option parsing from suggestions that would supply a person's approval.
  Cloud sharing and task changes still require explicit confirmation. (#477)
- Canvas task commands now expire ordinary one-time grants when they read or
  write a new revision. Rolling back the task cannot revive those grants. (#478)
- The graphics experiment keeps hard edges on bounded integer enlargements
  of pixel-aligned PDF images at 1:1. Each fractional placement reports the
  risk of interpolation even at 1:1. (#464)
- Static Canvas import now flags encoded JSX text for review even after
  repeated spaces or line breaks. HTML entities still decode as read-only
  text in the source map. (#471)
- The Canvas component experiment preserves text styling after blank lines
  and clips output to the selected frame. Fully excluded layers stop
  generation before either framework receives files. (#462, #463)
- Printing an editable Canvas while typing now shows the latest applied
  version and indicates that the pending draft was excluded. (#457)
- Undo and redo while editing text in an embedded Canvas stay in that draft.
  Host fields and other Canvas instances keep their native undo history. (#447)
- In Canvas Studio, an empty artboard reappears when it comes into view after
  clipping is disabled. Empty vector paths leave other layers selectable on
  repeated clicks. (#454, #455)

## [0.8.0] - 2026-12-27

This release adds presenter view, a phone remote, brand tools, motion and
video export to slide decks. Edit a deck in Docs Studio, locally or with an
enabled Cloud staging server. Cloud documents remain disabled in production.
Desktop playback in PowerPoint and Keynote and physical phone checks remain
unverified. See [deck support](./docs/deck-support.md) for the release matrix.

### Changed

- The web deck now plays the `animation` tracks and slide `transition` that 0.7.0
  accepted and ignored. Such decks may take more clicks. Shared player CSS
  changes the HTML bytes of all web decks, even those without motion, a brand
  kit or custom layouts. (#241, #438)

### Added

- Cloud Docs accepts slide decks through an explicit `docs cloud push`. Local
  Studio shows the caller's role, comments on the current slide, revision
  comparisons and restore. It keeps drafts separate by account and asks before
  replacing a newer revision. Download an editable deck for offline work or a
  published copy for the audience. See
  [Cloud decks](./docs/cloud-docs-editing.md#slide-decks). Cloud refuses a
  deck without a visible slide before storing a revision. (#243, #424)
- A [phone remote](./docs/deck-phone.md) for slide decks. `ak-render present`
  uses an explicit HTTPS LAN address, a one-use QR code and approval on the
  laptop. One phone can move through reveals, jump to a slide and control
  timing. Sharing speaker notes is optional. Standalone playback is unchanged.
  Physical iOS and Android checks are pending. (#242, #420)
- Narrated video of a deck: `ak-render export talk.yaml --format mp4|webm` plays
  its animations and clicks to the recorded narration, soundtrack and cue times,
  or to `duration` and rehearsal timing (`--rehearsal`), and writes captions as
  WebVTT or into the picture (`--captions`). A deck whose timing is unresolved is
  refused with the field to fill. Needs a local ffmpeg (`--ffmpeg`), which is
  never bundled or downloaded; `export doctor` reports it. See
  [docs/slides.md](./docs/slides.md#video-export). (#244)
- Video export protects the deck and rehearsal file from both outputs and
  rolls back captions if replacing the video fails. It reports damaged images,
  clicks and burned captions that have no frame, and animations cut short by
  another click. (#414, #415)
- Cancelling a video export during browser startup now gives a pending local
  response up to one second to finish before closing Chromium. (#417)
- Brand-aware deck design: decks now draw the `brand` palette, fonts and logo
  and the deck-local `layouts` a slide names; `ak-render design brand` imports an
  approved kit from local files, `design variants` writes three looks with the
  same facts, `design repair` makes at most two passes without overriding locks,
  and `audit-ui` on a deck reports contrast, density, reading distance,
  hierarchy, brand, pacing and unsourced-figure warnings. See
  [docs/slides.md](./docs/slides.md#brand-kits-layouts-and-design-checks). (#240)
- Slide decks in Docs Studio: create, search, edit in the deck editor, rename,
  duplicate, restore versions and export (published, editable and presenter
  copies, PowerPoint, PDF, PNG), with the same bytes the command line writes.
  Files a deck draws from beside itself go along when it moves to another folder.
  See [docs/docs-studio.md](./docs/docs-studio.md#slide-decks). (#239)
- Motion for decks: entrance, emphasis and exit tracks with click, with-previous
  and after-previous cues, typed presets (chart and diagram objects wipe in),
  keyframes and paths, `order` to arrange cues, and fade or morph transitions
  with split mappings and reverse playback. Reduced motion, phones, print and
  capture show every object at its frame. The deck editor gains track and
  transition controls with preview and scrubbing; the deck API gains `addTrack`,
  `updateTrack`, `removeTrack`, `moveTrack` and `choreographSlide`, all refused
  by a motion lock. PowerPoint, PDF and PNG exports name what they do not play.
  See [docs/slides.md](./docs/slides.md#motion). (#241)
- Presenter view and rehearsal for decks: `ak-render deck.yaml --presenter`
  writes a private console with notes, current and next slide, clock, elapsed
  and remaining time, per-slide timing, slide picker, laser pointer and ink, and
  opens an audience window that holds only the published deck. Timing is written
  only on request. See
  [docs/slides.md](./docs/slides.md#presenter-view-and-rehearsal). (#237)
- Freeform editing over deck layouts: resize from any side, turn, snap, sweep
  selection, space out, group turns, a layer list and collision explanations in
  the deck editor; `rotateObjects` in the deck API. Hand-placed objects keep
  their slot, so neighbours do not move and reset returns them; reset leaves free
  objects where they are. A content lock now also refuses hiding the object. See
  [docs/slides.md](./docs/slides.md#placing-by-hand). (#236)

### Fixed

- The Claude plugin guide now explains when phone pairing and Cloud Docs
  send data and where Docs Studio keeps drafts. (#495)
- Tagged deck PDFs now keep table header IDs and references stable across
  browser inspections. The ID bytes change once. Page content stays intact.
  (#449)
- Cancelling a Canvas frame export now waits for the original browser shutdown
  before reporting cancellation and leaving the output folder clean. (#450)
- Canvas export rejects a nested frame inside a hidden or fully transparent
  ancestor, even when selected directly by ID or name. (#452)
- The cloud pull test now closes its output pipe portably so that macOS
  can check the CLI's JSON error without a second diagnostic. (#443)
- The deck matrix now leaves the performance baseline untouched when a
  required check fails, is blocked or records no result, even if Playwright
  exits successfully. (#245, #442)
- Canvas checks large edits against nearby paint first, retaining the same
  covering limits, lock checks and order of findings. (#413)
- A line or area chart can label one marker shared by several series on the
  web and in PowerPoint. In a language that groups digits with spaces, a
  category such as `T4` no longer turns `0 125` into a grouped number. (#413)
- Deck frame readability checks now include widget placeholders, skip
  transparent text and text behind solid rectangles, and quote only the
  small run. On phones a tall drawing's panel now fits its contents. (#413)
- A cover over one line no longer triggers a small-text warning for that
  line. A placeholder label extending past a cover still gets checked. (#440)
- The Turn field uses the angle you enter after earlier turns or Undo.
  Scrubbing a motion preview leaves Undo and Redo alone. (#434, #436)
- Presentation controls leave room for captions on short screens. Chart
  labels stay in place when the window changes size. Saving the audience
  window no longer embeds the presenter's file address.
  (#413, #438)
- The deck editor names the lock that stopped an edit and clears that notice
  when you move on. Incomplete required numbers keep their old values and
  leave Undo intact. Hiding or removing a neighbour in a shared slot preserves
  a locked figure's position. (#413)
- A Cloud pull to a pipe no longer suggests pushing the pipe. A closed pipe
  reports one JSON error on stderr. `--profile` keeps joined output streams
  clean, and PDF `--out -` streams the PDF to stdout. (#413)
- When a JSON receipt shares stderr, compile and page export include warnings
  in the JSON without appending a second copy as plain text. (#433)
- Deck PDFs now include structure tags and count pages from the PDF index.
  Picture-heavy decks get 120 seconds by default for PDF export. A full-slide
  solid fill can be saved as PNG. Canvas and deck export reports warn when
  joined letters use estimated widths. (#413)
- The motion catalog now explains that visible `edge-flow` diagrams can run
  together and that selecting a route keeps the flow running. (#427)
- Slide morphs preserve a reveal in progress, and a delayed entrance holds
  back emphasis on the same click. The deck editor keeps keyboard focus when
  adding or removing a path and skips empty undo steps at the ends of the
  track list. (#411)
- Cloud Studio hides the folder-only Duplicate command. Use Save as new in
  the editor to create a Cloud copy. Deck review and export controls also
  follow changes to access and Workspace policy in an open tab. After saving
  a directly shared deck, the revision label updates even when the deck is
  absent from the current list. (#421, #425, #426)
- Studio browser tests wait for the document to open before checking the
  banner for an unwritable folder. (#418)
- The rehearsal clock now counts whole seconds accurately across repeated
  timer ticks in the private presenter file. (#422, #423)
- Deck design repair checks every text object on the edited slide in both
  palettes. It keeps the original placement, size or colour and explains why
  when a change would introduce or worsen low contrast. (#416)
- `deck-outline`: a report with several top-level headings and no `title` names
  the deck after its first one instead of "Untitled". (#409)

## [0.7.0] - 2026-12-25

This release makes slide decks usable: a `kind: deck` file now compiles to a web
deck, can be edited in the browser and exports to PowerPoint, PDF and PNG. It
also lets an agent edit design files and lets a page show a design frame. The web
deck has not been signed off on Safari, iOS, Android or a clicker, nor PowerPoint
export in PowerPoint or Keynote; see
[deck support](./docs/deck-support.md). Hosted (cloud) documents run in staging
only and are off in production.

### Added

- A standalone deck editor: `ak-render deck.yaml --editable` writes one offline
  HTML file with a slide list, canvas, inspector, speaker notes, undo, drafts,
  snapshots, Save, Save As and clean published export. See
  [docs/slides.md](./docs/slides.md#editing-a-deck-in-the-file). (#232)
- Scoped agent edits and a design audit for `.akdesign` files. The local MCP
  `canvas` tool (with `AK_RENDER_DESIGNS_DIR`) and `ak-render canvas`
  `list`, `create`, `inspect`, `selection`, `query`, `preview`, `variants`,
  `apply`, `diff` and `audit` read a design in pieces, preview a change at a
  revision and write it only when applied. A change outside the grant, to a
  locked field, or that newly covers a layer outside the grant is refused. See
  [docs/canvas-agent.md](./docs/canvas-agent.md).
- `ak-render canvas grant`, `grants` and `revoke` say which layers an agent may
  change and how. Grants are made on the command line only. A grant scopes an
  agent and is not a sandbox, and a lock always wins over it. A lock protects a
  layer's own fields: a locked layer inside a grant can still be covered.
- Deck PDF and PNG export: `ak-render export <deck> --format pdf|png` writes one
  page or one numbered PNG per visible slide from a local browser, and fails
  rather than export a font or picture that did not load. See
  [docs/slides.md](./docs/slides.md#pdf-and-png-export). (#238)
- Web decks: a deck compiles to one offline HTML file with responsive slide
  layouts, block and chart fitting, stage controls, reveal steps and offline
  playback; a slide that would be cut off is refused unless `--allow-overflow`,
  and one likely to be cut with common fonts is warned about and refused with
  `--strict`.
  See [docs/slides.md](./docs/slides.md). (#231, #235)
- Agent workflows for decks: `compose` with the `deck-outline` intent drafts a
  deck from a long report with section timings, speaker notes and sources;
  `patch` and `document` edit it by slide and object id against a revision,
  keeping locks, and `dryRun` previews a change; `validate`, render and a static
  `audit-ui` take a deck, on the command line and over the local MCP server.
  See [docs/deck-agent.md](./docs/deck-agent.md). (#234)
- PowerPoint export: `ak-render export <deck> --format pptx` writes native
  slides, with chart alt text taken from the data. Content that does not fit is
  refused unless `--allow-overflow`, and is then reported as a major loss. With
  `--out /dev/stdout` and `2>&1` to the same file or pipe, the loss report is not
  printed, to keep the file intact; keep stderr separate or use `--out <file>`.
  (#233)
- Design frames in pages: a `canvas-frame` block shows one frame of an `.akdesign`
  from a pinned copy, so the page builds offline and its words are read out in
  order. `ak-render canvas frame embed`, `status`, `refresh` and `recover` pin,
  compare, update on request and write the copy back out as a design file. A deck
  takes the same block and refuses widget mappings. The web deck draws the frame
  fitted into its object box; PowerPoint export reports it as a loss, and its
  fallback keeps the words and links as text, shortening a long description to the
  box. Text drawn under 13.5 units on a slide is warned about, and `--strict`
  refuses it. See [docs/canvas-bridge.md](./docs/canvas-bridge.md). (#262)
- New optional deck fields: `animation` on an object; `transition`, `narration`,
  `groups`, `sources` and `section` on a slide; `captions`, `audio`, `brand` and
  `layouts` on the deck. The web deck and the PowerPoint, PDF and PNG exports accept `animation`, `transition`, `narration`, `captions`, `audio` and `brand` but do not play or draw them, and do not say so. Deck-local `layouts` are accepted, but a slide cannot name one.
  `groups`, `sources` and `section` are for authoring and are not drawn either.

### Changed

- Emitted bytes: a page spec that 0.6.0 accepted compiles to the same page, apart
  from the version the page names (and so its artifact hash), unless its language
  writes numbers its own way or it has a right-to-left file tree; see Fixed. This
  was checked on the repository's fixture pages and design frames.
- The package has new runtime dependencies beside `yaml`: `micromark`,
  `mdast-util-from-markdown`, their GFM table, strikethrough and footnote
  extensions and small helpers for them.
- `--strict`, `--allow-fallback`, `--include-notes`, `--include-hidden`,
  `--include-author` and, for a page, `--allow-overflow` now end the command with
  exit code 2 where they do not apply. In 0.6.0, `compile`, `validate`,
  `catalog` and `themes` ignored them and carried on (`export`, `publish` and
  `audit-ui` already exited 2), so remove them from scripts that pass them with a
  page.
- A deck with a pie or doughnut chart that has a negative value, or a series of
  only zeros, is now invalid; the library's `deck.validateDeck` in 0.6.0 accepted
  it. Use a `bar` or `column` chart.
- A save in Canvas Studio takes the same per-file lock as an agent's write, and
  answers `BUSY` when another write holds it for more than ten seconds.
- `compile`, `compose`, `publish` and `export` refuse an output path that is the
  input file (0.6.0 overwrote it), and `compose` refuses `--spec-out` and the
  page both on standard output. PNG and PDF export keep a symbolic link and the
  mode of the file they replace.
- When `--out` is standard output, such as `/dev/stdout`, receipts are written to
  standard error, so the output stays the file alone.

### Fixed

- Escape pressed right after opening "Save and export" now closes it. The menu
  takes the focus at once instead of after the draft history is read. (#400)
- Deck restores: `docs restore` and Docs Studio no longer override deck locks
  without saying so. The command needs `--overwrite` and names the locks.
- Decks in MCP and `document`: `allowOverflow` is accepted by MCP `validate`,
  `render` and `document export`, an overflow refusal names only options that
  surface takes, a deck spec export says which private fields it holds, and MCP
  diagnostics are capped with a count of the rest.
- Decks that cannot be drawn: refusals and the Docs Studio panel suggest only
  commands that work for them, and none that writes in a folder that cannot be
  written. (#390)
- A file tree writes a folder's slash after its name in right-to-left web decks,
  and after a folder name in a right-to-left script on pages. (#382)
- Numbers the compiler writes follow the document language: charts, data tables,
  filled KPI values and the other blocks that share their formatter now write
  `1.480,5` under `locale: vi` or `lang: de`, on pages, web decks and in the text
  PowerPoint export draws. Output changes for existing documents whose language
  is in [the table](./src/data/number-marks.ts); English and unlisted languages
  are byte-identical in pages and figures (every deck gains the file-tree rule
  above). Native PowerPoint chart labels follow the reader's Office
  locale. (#385)
- The same marks reach `progress`, a slider's readout and the `bars-3d`,
  `scatter-3d`, `point-cloud-3d`, `globe-3d` and `particles-3d` blocks,
  including what they write while the page runs, and the `terrain-3d` elevations,
  the `shader-3d` readouts and the row count of a folded 3D table. English is
  unchanged. (#389)
- Latin American Spanish regions write numbers as CLDR does: `es-419`, `es-PE`,
  `es-CU`, `es-BZ` and `es-BR` use `1,480.5`, and `es-CR` uses `1 480,5`.
- On a page whose language groups digits with a space or an apostrophe, the
  table, list and filter-bar searches also match a figure typed with a plain
  space or `'`. Only those pages get the changed search script.
- A KPI `value` is checked against its citation as the page language reads it,
  so `1.480` on a Vietnamese page no longer passes for 1.48, nor `1,480` for
  1480. A spec that passed in silence can now get a `kpi-cite` warning.
- Canvas text in a right-to-left script is drawn in reading order, in Canvas
  Studio and in exports. (#392)
- `docs cloud pull` and `export` with `--out` naming a standard stream keep what
  a file that stream is appended to already holds. (#394)
- Commands the CLI and Canvas Studio print for you to run are written so that a
  Windows shell cannot read another path from them. (#393)

## [0.6.0] - 2026-12-24

This release adds Docs and Canvas Studio. Slide decks are only a document format
with validation so far, with no web player and no PowerPoint export yet.
`validate` and compiling or rendering a deck file say so. Hosted
(cloud) documents run in staging only and are off in production.

### Added

- The `attachment` block offers a file embedded in the page for download, with
  its type, size and caption.
- Embedded files: a root `assets` map holds allowlisted files as base64, checked
  by their bytes, and `asset:<id>` puts one in an `image`, `video`, `audio` or
  `attachment` block without any network request.
- Prose props also take a list of spans, `{text, marks?, href?}`, with the marks
  `strong`, `em` and `code`. `describe --json` marks these props `inline: true`.
- `image` and `video` take an optional `width` and `height`, set together, so the
  page reserves the box before the file loads.
- `ak-render patch --stable-ids` (`stableIds: true` in the MCP `patch` tool)
  writes derived block ids into the spec before a structural edit, so blocks keep
  their ids. The package exports `materializeIds`, `copyWithFreshIds` and
  `brokenReferences`.
- With `AK_RENDER_MCP_APPS=1`, the local MCP server shows a `render` result as an
  MCP App view in a client that supports it.
- The package also exports `compileEditable`, the in-memory document store
  `createMemoryDocumentStore`, the editor projection `applyProjection` and
  `authoringCatalog`.
- Hosted live sessions, where hosted media is bound (staging only): `probe`,
  `thumbnail` and `transcode` jobs on uploaded files. Thumbnail and transcode
  answer "unsupported" unless the deployment has an adapter for them.
- Canvas libraries: share components, tokens and assets between designs at a
  chosen release, preview an update before applying it, keep nested overrides,
  switch variants and token modes, and import tokens from a codebase without
  running its code. Canvas Studio previews an update, rolls back and pins. An
  update leaves your own tokens alone unless you ask otherwise, and says what
  it changes and what a rollback cannot give back. See
  [docs/canvas-libraries.md](./docs/canvas-libraries.md).
- `ak-render canvas export` writes one frame of a design as SVG, PNG, JPEG, PDF
  or offline HTML, with a report of what became of every layer. Text is never
  drawn in a font family other than the one asked for; a weight or slant the
  family does not have is drawn in the nearest one, with a warning. See
  [docs/canvas-export.md](./docs/canvas-export.md#frame-export). (#255)
- Edit AK Cloud documents in the local Docs Studio with `ak-render docs cloud`;
  a stale save keeps both versions, `push --to <id> --base <revision>` updates a
  document from a file, and drafts are kept apart per Cloud address and key. See
  [docs/cloud-docs-editing.md](./docs/cloud-docs-editing.md). (#225)
- Editable HTML pages: `--editable` pages open in a full editor in the browser,
  offline, with block settings, charts, drafts, snapshots, save and history. The
  toolbar fits phones, and a host can set the interface language with `locale`.
  See [docs/editable-html.md](./docs/editable-html.md). (#226)
- Local documents for agents: `ak-render document` and an opt-in local MCP
  `document` tool (`AK_RENDER_DOCUMENTS_DIR`) with outlines, targeted block reads,
  revision-guarded patches with typed conflicts, history, diff, restore and
  export. Restoring, replacing a whole document, overwriting a file and exporting
  a reading copy need confirmation. `ak-render document recover` restores writing
  when the newest revision record is unreadable, and `assignBlockIds` and
  `createFileDocumentStore` are exported. (#224)
- Docs Studio: `ak-render docs` keeps a folder of Page Specs with history, edits
  them offline in the shared editor, preserves YAML comments, and imports or
  exports editable pages, in English and Vietnamese. It explains files it cannot
  open, recovers damaged history, and keeps unsaved work through renames and
  restarts on the same port. (#223)
- A versioned slide deck document (`kind: deck`) with validation, layouts,
  deterministic text metrics, shared geometry, identity-preserving edits, an
  audience projection that leaves out notes and hidden content, `describe deck`
  and `schema/deck.v1.json`. Page Spec output is unchanged. (#228, #229, #230)
- The `.akdesign` design model for the canvas, exported by the package:
  validated canonical files, commands with layer locks, undo history and local
  revisions with drafts. See [docs/design-files.md](./docs/design-files.md).
  (#248, #249, #250, #253)
- Hosted documents, experimental and on in staging only (`DOCUMENTS_ENABLED`):
  Personal and Workspace ownership, Restricted or Workspace visibility, Viewer,
  Editor and Manager grants, transfer, link shares and a per-document audit
  trail, enforced on every REST route and `document` tool action. Workspace
  membership is AgentKit's to answer and is refused when it cannot be checked.
  Transfer, grant, widening visibility, link shares, appointing a manager and
  undeleting check it afresh; revoking and restricting use the answer cached for up to 60
  seconds. One user can make about 15 grants or appointments a minute, and there
  is no transfer from one Workspace to another. Deleted Workspace
  documents are named only to their managers and Admins, a Workspace Admin can
  appoint a manager for an orphaned document where the Workspace policy allows
  it (off by default), and link shares stay dead after their creator leaves
  until confirmed. Interrupted changes are finished by the object's alarm, so
  owner listings, quota and purge stay right. See
  [docs/documents.md](./docs/documents.md). (#298)
- Beta channel: every push to `dev` publishes `X.Y.Z-beta.N` under the npm
  `beta` dist-tag with a GitHub prerelease whose notes come from the
  conventional commits (#330). See
  [docs/release-policy.md](./docs/release-policy.md#prereleases).
- Canvas layout engine, exported by the package: deterministic constraints and
  nested auto layout for `.akdesign` files, hit testing and marquee selection,
  and detach, reorder, resize and reset as design commands that respect geometry
  locks. See [docs/canvas-layout.md](./docs/canvas-layout.md). (#252)
- Canvas text engine, exported by the package: styled text layout with pinned
  local fonts and line breaks that follow Chromium, Vietnamese-safe caret,
  composition and undo, links, style locks that allow text edits without
  restyling, and font embedding checks. Design files accept embedded TTF, OTF,
  WOFF and WOFF2 fonts and safe links in text. See
  [docs/canvas-text.md](./docs/canvas-text.md). (#254)
- Canvas Studio: `ak-render canvas studio <file.akdesign|folder>` edits design
  files in the browser from a server on this machine only, with artboards,
  layers, precise geometry, auto layout and text, undo, drafts and conflict-safe
  saving, in English and Vietnamese. See
  [docs/canvas-studio.md](./docs/canvas-studio.md). (#251) A file added while a
  design is loading waits for it. (#255)
- Vector and picture layers in Canvas Studio: shapes, a pen and point editing,
  gradients, strokes and shadows, pictures with fit and crop, and SVG import that
  says what it left out or changed. See
  [docs/canvas-vector.md](./docs/canvas-vector.md). (#256)
- Design packages: `ak-render canvas export` and `canvas import` move a design as
  a portable `.akdesign.zip`, YAML or JSON, checking the file as untrusted input. See
  [docs/canvas-export.md](./docs/canvas-export.md). (#255)

### Changed

- Emitted bytes: a spec that 0.5.0 accepted compiles to the same page, apart from
  the version the page names (and so its artifact hash), except as the next two
  entries say. This was checked on the repository's fixture pages and theme
  snapshots.
- Any URL that contains a raw control character, such as a tab or a trailing line
  break, is now refused at its JSON path; 0.5.0 compiled it. This includes the
  `src` of images and other media. Remove the character or percent-encode it.
- `assets` is now a root field. 0.5.0 ignored it with a warning; it is now
  checked, and a value that is not a map of embedded files is an error. If your
  spec used a root `assets` key for anything else, remove or rename it.

### Fixed

- Exporting a tall page to PNG no longer ends the whole process when the browser
  closes, or time runs out, while a band is being written. It fails with its own error.
- Renaming a document whose place is taken by a folder or a link no longer moves
  that folder or link; the refusal names the step that works. (#374)
- A document in a folder that can be read but not written no longer answers
  that its revision history is damaged: it is shown as it is (revision 0, not
  recorded), nothing is written, a change says the folder is not writable, and
  Docs Studio says the same while keeping typed words as a draft.
- Docs Studio no longer misses a change after a reload, and shows your own
  restore, rename or replacement without waiting for an earlier check to answer.
  A large broken file, and a link or folder standing in a file's place, are named
  with the step that works. (#373)
- Docs Studio no longer reloads over and over when a file is changed, renamed or
  broken from outside while a reload waits, and it keeps following the file on a
  slow disk. A refused save says whether the file is invalid, deleted or replaced
  by a folder, and what to do. (#368)
- Several programs saving to one documents folder on Windows no longer make a save
  fail with "the documents folder is not writable" when a lock file is still being
  removed; the save waits for it.
- Documents stay writable when a save's lock file cannot be removed at once, and a misspelt `title` in a file without a version is named again with its rename. (#224)
- A hosted document that names its title in `meta.title` is listed by that title
  instead of Untitled.
- Editable pages: text typed just before Save, History, export or a reload is no
  longer lost, and neither are typed block settings. Restoring a draft, snapshot
  or file keeps text typed meanwhile, and an open tab's draft is never deleted.
  (#358)
- Editable pages: toolbar actions always apply to the outlined block, so Delete
  can no longer remove a different one. Save, restore, import and storage failures
  say what happened. Charts keep their drawings in Edit and print, and saved
  content shows in Read mode and print after Save. (#226, #356)
- Documents: a missing file's history is no longer taken by a look-alike. Docs
  Studio confirms a draft is stored before it promises to keep it, names files
  without a title by their file name, and browsers ask before leaving only when
  words are not stored. (#224, #226)
- Documents: a lock dated ahead of this clock is not broken while its holder may
  be alive, and adding a meta field to a file without a title writes no title.
  Closing a page asks first when browser storage was cleared, and a recovered
  draft names the earlier file it was typed in. (#224)
- Documents: a missing file with more than one possible match is never linked
  automatically, a deleted export no longer blocks its file name, and exports and
  writers never replace a file that appeared meanwhile. Files without `version`
  are listed and saved without added defaults. Docs Studio never moves a browser
  draft without you, offers a deleted document's unsaved words by file name, and
  warns before discarding changes the browser could not save. (#223, #224, #360)
- Documents on Windows: a lock file that another program holds for a moment no
  longer leaves the folder locked, an export answers with a forward-slash path,
  and a suggested command keeps a path that ends in a backslash whole. (#224)
- A spec without `version` that sets some `meta` fields but no title compiles
  with the default title, as one with no `meta` does. (#224)
- Docs Studio stops asking before you leave once it sees again that a draft is
  stored, when only its own note of it was cleared. (#224)
- Typing in large editable pages is much faster: the Page Spec is rebuilt in
  short batches while you type. (#226)
- The cloud deploy workflow and README name the account's current `workers.dev` address, so the smoke token is never sent to an address we no longer hold.
- Hosted: a free-tier account (no AgentKit kit) refused a share now gets
  `SHARE_SCOPE_MISSING` advice that sharing needs a kit, instead of being told
  to re-authorize with `ak-render:share`, which can never add the scope.
  `code` and `failure` are unchanged. (#328)
- Editable pages: a draft or snapshot saved after the browser's stored images
  and files were removed from outside, with the page still open, now stores them
  again instead of reporting success for a record that cannot be loaded. (#355)
  A restore now does the same for the open content before replacing it, and
  stops with the storage message if it cannot.

## [0.5.0] - 2026-12-16

Highlights: live preview sessions (local `mcp --live` and hosted `/v1/live`)
with in-place updates, reveal motion, a media lifecycle and opt-in hosted
media; the `ak-render` skill served over the MCP Skills extension; durable
`publish` destinations with immutable versions; the Cursor and Grok Bot
plugin; and an opt-in Quality Gate Protocol receipt on `audit-ui` and
`audit-motion`. No spec valid on 0.4.0 is rejected. Two changes are
observable without opting in: the embedded runtime of pages with a `feedback`
panel, a searchable diagram viewer or a 3D widget gains live-preview hooks
(`ak:sync`, `akRender3d.unmountDetached()`), so their emitted bytes change
while what a reader sees does not; and `compile`, `export`, `validate` and
`publish` warn about missing local media, so a caller that fails on warnings
may now fail. The capability manifest (`schema/mcp-capabilities.json`)
moves to `manifestVersion` 2.

### Added

- Quality Gate Protocol receipts, opt-in (#286): `audit-ui` and `audit-motion`
  take `qgp` (MCP, local and remote), `--qgp <mode|profile>` (CLI), an
  `ak-render.qgp.json` project policy or a library option, and then also return
  a receipt (`ak-render.qgp-receipt/1`, protocol `qgp/1`, `contract: draft`,
  [JSON Schema](./schema/qgp-receipt.v1.json)) with one verdict (`pass`,
  `fail`, `inconclusive`, `skipped`) kept separate from execution state. The
  profiles are `quick`, `publication`, `editorial`, `motion-state` and
  `custom`; policy layers resolve `foundation`, `host`, `project`, then
  `invocation`, and a host lock on the gate can only be tightened below it.
  `motion-state` samples tab, disclosure, dialog, motion and live 3D states
  and adds `ui/state-overflow`, `ui/state-hidden` and `ui/state-clipped`; a
  state it could not test makes the verdict `inconclusive`. `verifyQgpReceipt`
  refuses forged, stale, expired or foreign-policy receipts, and
  `--qgp-previous` reuses a previous report only when it carries a seal made
  with a host key (`AK_RENDER_QGP_KEY`). Without any of these inputs both
  audits return exactly the report they returned before. See
  [docs/qgp.md](./docs/qgp.md).
- Live media lifecycle (#305): a live `update` may report `media` states
  (`pending`, `processing` with a `stage`, `ready`, `failed` or `blocked` with
  a `reason`, optional `width` and `height`) for blocks that reference an
  image, video or audio file; a report never carries a URL. The preview keeps
  the element's box, shows a labelled panel until the file is ready, fades a
  decoded image in when motion is allowed, offers **Try again** after a load
  failure and never autoplays. The local preview server now serves the media
  files the current revision references, under type, first-byte, size and
  path-confinement checks. Final pages are unchanged.
- Hosted live media, opt-in (#304): with the `LIVE_MEDIA` R2 binding, a live
  session's owner can `PUT /v1/live/:id/media/<path>` the image, video and
  audio files its spec references, and the hosted preview frame reads them
  under its asset base through the same viewer route as the local server.
  Uploads need the session's owner, an active session and a referenced path;
  the first bytes must match the extension, and a probe that walks the
  container must read the pixel size or duration within the budgets (16 MiB
  per image, 32 MiB per media file, 40 megapixels, 10 minutes, 32 files and
  128 MiB per session), or the file is refused. A session takes one upload at
  a time, and media reads count against their own per-IP rate-limit key. Objects are private and per session, revoked with the
  viewer epoch and deleted on `disable`, `cancel`, expiry, or the end of a
  finished session's grace period. Unbound (the committed config), nothing
  changes, and the final page is still exactly `compile(spec)`.

- Live preview verification (#106): a cross-cutting suite covers the agent
  journey up to a verified offline file, opt-out precedence on every surface,
  no network from the local workflow, what a hosted viewer can learn, ordering
  under random edits, hostile content, frame isolation, revocation and keyboard
  use. `pnpm bench:live` (`@perf`, outside the default shards) measures commit
  to visible, layout shift, long tasks, memory and media time to visible into
  `docs/artifacts/live-preview-perf.*`. `scripts/live-smoke.mjs` checks a
  deployed `/v1/live`; see
  [docs/live-staging-verification.md](./docs/live-staging-verification.md).
- In-place live updates (#104): the preview now reconciles each revision inside
  the open frame instead of reloading it. The shell fetches the revision's
  keyed blocks, icon sprite, outline and asset manifest from a new viewer route
  (`GET …/patch`), posts them to the sandboxed frame, and the frame replaces,
  inserts, removes and reorders only the changed blocks in one task. The
  reader keeps their scroll position, focus, edited fields, open disclosures,
  selected tabs and slides, and a playing video with an unchanged source.
  Widgets mount on the new subtree and release the old one (3D scenes free
  their WebGL context through the new `akRender3d.unmountDetached()`); widgets
  without an in-place lifecycle, new feature sheets, fonts, runtime modules,
  CSP allowances or themes load a whole frame that keeps the reader's view.
  A changed figure counts from its old value to its new one (`value-tween`).
  Final pages are unchanged and stay exactly `compile(spec)`. See
  [docs/live-preview.md](./docs/live-preview.md#in-place-updates).
- Skills over MCP (#290, under #131): under protocol revision 2026-07-28, `ak-render mcp`
  and the hosted `/mcp` declare the Skills extension
  (`io.modelcontextprotocol/skills`) and the `resources` capability, and serve
  the canonical `skills/ak-render` skill as `skill://ak-render/SKILL.md`
  through `skills/list`, `skills/get`, `resources/list` and `resources/read`,
  with a SHA-256 digest and byte size for every file. `pnpm skills:generate`
  embeds `skills/` into the package and `pnpm skills:check` (in `pnpm verify`)
  catches drift. The capability manifest moves to version 2 and covers the
  served skills. Clients on older revisions see no change. See
  [docs/mcp-skills.md](./docs/mcp-skills.md).
- Cursor and Grok Bot plugin (#109): `plugins/ak-render-cursor/`, listed by a
  root `.cursor-plugin/marketplace.json`, connects to the hosted
  `https://render.agentkit.best/mcp` with OAuth (no headers, client or
  variables in the package) and ships a skill for the remote workflow.
  `pnpm plugin:cursor:check`, run in CI, checks it against the marketplace's
  plugin reference and review checklist. The local stdio packages are
  unchanged. See [docs/cursor-plugin.md](./docs/cursor-plugin.md).
- Live reveal motion in the preview (#103): a new block shows the semantic
  skeleton of its kind over its own box, settles into its content, then plays
  one-shot accents (frame trace, chart and diagram line draw, a bounded stagger
  of rows and items, figures settling into place); a replaced block replays its
  accents and every other block holds still. On by default inside a live
  preview, off with **Disable animations**, `motion: false`, reduced motion or
  the theme `motion-policy`, and never in a final page, which stays exactly
  `compile(spec)`. A finished session offers a labelled, cosmetic **Replay
  reveal**. The compiled-page motion audit adds `html/hidden-until-script`.
  See [docs/live-preview.md](./docs/live-preview.md#live-reveal-motion).
- Live preview sessions (#102): a transport-neutral session contract
  (`start`, `update`, `snapshot`, `finish`, `cancel`, `disable`) with atomic,
  revisioned JSON Patch commits, ordered events over Server-Sent Events with
  `Last-Event-ID` resume and snapshot fallback, and two independent opt-outs
  (`live`, `motion`) with documented precedence. Locally it is opt-in:
  `ak-render mcp --live` adds one `live` tool and a loopback preview listener
  that starts on first use; the default server, the CLI and saved pages are
  unchanged and make no network call. The hosted Worker gains `/v1/live` routes
  backed by one Durable Object per session and a per-owner counter object
  that caps open sessions, off until `LIVE_SIGNING_KEY` is set. Viewer access
  travels in the link's fragment once, then in an `HttpOnly`,
  `SameSite=Strict` cookie scoped to the session; no request URL carries it. The finished page is byte-identical to `compile(spec)`. See
  [docs/live-preview.md](./docs/live-preview.md).
- Durable report destinations for `publish`: a provider-neutral contract
  (`DestinationBackend` primitives under one shared lifecycle: prepare, write
  an immutable content-addressed version, read it back, promote the path's
  alias with compare-and-swap, receipt), a hosted R2 provider and a local
  folder export. `publish` with `destination` and `path` (CLI `--destination
  <dir> --path <path>`) stores each distinct page as an immutable version
  behind a stable `canonicalUrl`; the receipt adds `canonicalUrl`,
  `versionUrl`, `version`, `path`, `store`, `verifiedAt`, `retentionPolicy`
  and `previousVersion`. New `visibility: public` (destination only, and only
  where its policy allows it); private reports are never served. A local
  export keeps aliases and versions in a private store folder (`--store`,
  default the per-user state folder, such as
  `~/.local/state/ak-render/destinations/<hash>`, never beside the served
  folder) and copies only public pages into the served folder; a store that
  reaches into the served folder, even through a symlink, is refused. The
  mirror only writes, overwrites or deletes a served file the store recorded
  writing with the same SHA-256 (a per-path manifest in the store), so a
  publish that meets another store's pages or a hand-written page fails with
  `STORE_MISMATCH` before it changes anything instead of deleting or
  overwriting them. Rollback, visibility changes and revoke are separate
  operations (`ak-render destination`, remote `destination` tool). Destinations are an operator
  allowlist (`PUBLISH_DESTINATIONS`); callers never pass a URL or bucket, paths
  follow a strict grammar, and each subject writes in its own namespace.
  Preview and share TTLs are unchanged. New failure classes
  `DESTINATION_UNAVAILABLE`, `DESTINATION_FORBIDDEN`, `PROMOTION_FAILED` and
  the local-only `MIRROR_FAILED` and `STORE_MISMATCH`.
  See [docs/publish-destinations.md](./docs/publish-destinations.md).

### Fixed

- Live preview recovery (#306): the preview shell no longer reports a refused
  event stream as revoked access. A 503 from a proxy or a restarting server,
  a rate limit, or the per-session viewer cap used to close the stream for
  good with "Preview unavailable"; now only a 404 does. The viewer cap shows
  "Too many viewers", everything else "Reconnecting", each said once, and both
  retry with a jittered exponential backoff that never undercuts `retry-after`,
  as does the token exchange. The shell keeps backing off while a proxy answers
  the stream with something other than an event stream, and resumes the
  reopened stream after the last event seen.
- Live preview event stream (#308): `HEAD …/events` no longer opens a stream.
  Its body was never read, so each HEAD held one of the session's
  `LIVE_LIMITS.streamsPerSession` viewer slots until the session ended, and
  16 of them locked every viewer out. It now answers the same status and
  headers without opening anything.
- PNG export of a tall page no longer holds the whole bitmap at once (#213). A
  page larger than `MAX_CAPTURE_PIXELS` (2880 × 8192 device pixels) is captured
  in bands of at most that size, about 94 MB of RGBA each with at most two in
  flight, and stitched into one PNG as a stream with the same pixels as one
  capture; a page within it is still one screenshot with unchanged bytes. The
  bitmap no longer grows with the page, but Chromium's DOM and layout still do:
  peak PSS (Node plus Chromium) of the stress page fell from about 5.4 GB to
  about 1.5 GB, and a page twice as tall peaks at about 1.9 GB. The stress PNG
  is also no longer blank below about 35,500 device rows, which the single
  capture left unrastered. Each band costs about 2.3 s at scale 2, so a page
  past roughly 24 bands needs more than the default 60 s `--timeout`; a PNG
  timeout now says how many bands were done and which `--timeout` the page
  needs. A failed or short write while stitching (a full disk, a file size
  limit) is `write-failed` with no `.partial` left, instead of crashing the
  process or reporting a PNG cut off before its end as written. The
  receipt gains `tiles`. See [docs/3d.md](./docs/3d.md#export).
- `compile`, `export`, `validate` and `publish` on the CLI, and `validate`,
  `render`, `compose` and `publish` on the local MCP server, warn when a local
  image or media reference names no file beside the spec. The warning carries
  the reference's JSON path and a `details.fix`; the compiled bytes do not
  change, and the hosted renderer checks nothing. The check never looks outside
  the spec directory: an absolute path, a `..` segment (raw or percent-encoded)
  or a symlink that leaves it gets one fixed warning whether or not the file
  exists, so the diagnostic reveals nothing about other files. Library callers
  opt in with the `localAssetCheck` option (`LocalAssetCheck`).
- The fixture pages' assets moved from `fixtures/assets/` to
  `fixtures/pages/assets/`, beside the specs that reference them, so
  `audit-ui --preset publication` on `fixtures/pages/` reports no broken image.

## [0.4.0] - 2026-12-15

Highlights: 3D v1 (14 widgets), interactive diagrams with Motion Studio and
frozen PNG export, social post cards, the `news-digest` compose intent, the
one-call `publish` workflow with a verified receipt, the editorial rubric for
`audit-ui`, the publication audit on Browser Run, typed hosted failures, the
capability manifest and stage profiling. Emitted HTML changes for some specs
that were valid on 0.3.0 (3D stage tones, editorial story columns, section
heading levels); see Changed and Fixed below.

### 3D v1

3D v1 is complete: 14 widgets (`scene-3d`, `model-3d`, `network-3d`,
`scatter-3d`, `bars-3d`, `globe-3d`, `product-3d`, `particles-3d`, `shader-3d`,
`text-3d`, `point-cloud-3d`, `timeline-3d`, `morph-3d`, `terrain-3d`), each
drawn by the shared inlined three.js runtime and backed by a compiler-projected
static drawing for no-JS, no-WebGL, print and reduced motion. The gallery's 3D
section shows every widget; the docs hub is [docs/3d.md](./docs/3d.md) with
[scenes](./docs/3d-scenes.md), [effects](./docs/3d-effects.md) and
[data](./docs/3d-data.md) recipes. The export matrix records PNG and PDF export
per widget, and `pnpm bench:3d` now measures one fixture per widget
([docs/artifacts/benchmark-3d.md](./docs/artifacts/benchmark-3d.md)).

Known limits:

- Cloud export is unverified until Browser Run credentials are available; local
  export is the verified path.
- PNG export of `globe-3d` and `product-3d` is not byte-identical across
  repeated runs (GPU sampling); compiled HTML stays deterministic.
- Uploading 3D assets to R2 was dropped: pages embed their model, font and data
  assets, so they stay offline and need no storage.
- `model-3d` does not yet react to WebGL context loss
  ([#177](https://github.com/bestagentkits/ak-render/issues/177)).

Migration: no spec changes are needed; existing specs compile unchanged and 3D
blocks are opt-in. Rollback: pin the previous release, or remove 3D blocks from
a spec.

### Added

- Remote MCP `audit-ui` runs the `publication` preset on Browser Run: the Worker
  drives the shared audit core through `@cloudflare/puppeteer`, with the local
  budget, request interception that serves only the inline page, and a session
  whose guardrails deny all outbound traffic. It counts against a new `audit`
  limit (6/min per subject, `RATE_LIMIT_AUDIT`) and a remote `timeoutMs` of at
  most 60 000 (300 000 locally), so one caller cannot hold the account's
  browser sessions for minutes; a deployment without Browser
  Run answers `AUDIT_UNAVAILABLE` pointing at the local CLI, and a session that
  does not start answers `AUDIT_FAILED`. A browser test proves the remote
  report equals the local CLI's on `fixtures/pages/plan.yaml` apart from
  `evidenceRef`, and a unit test keeps Playwright out of the Worker bundle.
- Motion Studio inspects a `diagram-panel`'s layout (archetype, declared and
  drawn graph, viewer capabilities), offers its diagram motion presets with
  what each plays, and shows every proposal as an RFC 6902 JSON Patch with the
  spec's `baseHash`, verified with `patch()` and copyable for `ak-render patch`.
  The patch edits only block motion (a known recipe id) and single motion
  tokens; it never writes a whole theme or token map. On a wide screen the
  blocks and preview stay in view while the inspector scrolls to the patch.
- Local PNG and PDF export calls the diagram freeze hook before the capture, so
  a diagram exports the same still drawing whatever motion preset it names.
  `window.akRenderDiagram.freeze()` now also clears a sequence step and puts
  the viewer status back to its opening hint.
- [ADR 0004](./docs/adr/0004-diagram-webm-capture.md) records why WebM capture
  of diagram motion is not implemented (measured non-deterministic).
- Compose intent `news-digest`, the first of a publication family that shares
  one schema and one expansion. An issue and ordered stories with a stated
  prominence (`lead`, `top`, `standard`, `brief`) become a newspaper front page:
  masthead, lead/column/brief hierarchy, topic sections, sourced or assessed
  takeaways, datasets as a chart or table, per-platform engagement ranked only
  within its platform (reported or inferred), and numbered sources. Source URLs
  and `publishedAt` are kept as supplied; the composer writes no prose. Exposed
  through the library, `ak-render compose` and both MCP `compose` tools; see
  [docs/compose.md](./docs/compose.md#intent-news-digest). The front-page
  columns are balanced from the content's length, deterministically.
- `story`, `text` and `list` items take `cites`: `references` ids they draw
  on, shown as numbered links to `#ref-<id>` (44px touch targets on a phone);
  an id with no entry, or a repeated id, is a validation error at its path.
  List props can now declare `uniqueItems`.
- `describe` takes `intent` and returns that compose intent's full content
  schema. The `compose` tool's `tools/list` schema stays compact (an intent
  enum and an open `content` object), so adding an intent no longer grows what
  every MCP client reads per session.
- A `story` or `digest-list` inside a titled `section` renders its title as
  `<h3>`, so the outline nests it under the section.
- Editorial rubric for `audit-ui` (version 1). `--rubric editorial` (MCP
  `rubric: editorial`) adds rules that judge a news or report page's
  editorial hierarchy with the same block paths and screenshot evidence as the
  other findings: duplicate or weak h1, lead prominence, secondary density,
  primary content hidden behind accordion, tabs or carousel, long headlines,
  repeated visual weight, attribution and references, and with the
  publication preset also measure, tight leading and stranded headline lines,
  attribution missing in print or without JavaScript, and print legibility.
  Objective rules may be errors; design rules are marked `advisory`, never
  exceed `warning` and so never fail the default gate. The structural rules
  run on the remote server's quick preset too, in one linear pass over the
  page. A golden gallery of good and bad editorial pages and a 12-report corpus
  live in `fixtures/editorial-rubric/`. A story much wider than the theme's
  measure now sets its kicker, headline, meta, summary and body in one reading
  column of that measure, centred under a masthead with the photo breaking out
  around it, or hung from the left edge of a page-title h1; a narrower story
  (a ruled broadsheet column, a phone) keeps one full-width column. Under a
  page-title h1 a lead headline stays a step below it on the theme's type
  scale. See
  [docs/audit-ui.md](./docs/audit-ui.md#editorial-rubric).
- `publish(input, options)`: one bounded call from content to a verified
  page, in the library, the CLI (`ak-render publish`), the local MCP server
  and the remote MCP server. It takes a compose input (`intent`, `content`) or
  an existing spec, a `quality` preset (`draft`, `standard`, `strict`),
  `visibility` (`private`, or `share` on the remote server only), an
  `idempotencyKey` and `retainSpec`, and runs compose or validate, safe repair
  (never one that changes `policy`), compile, the quick audit, store and
  readback, with a time ceiling per phase and at most three store attempts. The
  receipt carries `status` (`published`, `saved-private`, `failed`), `phase`,
  `specHash`, `artifactHash` (SHA-256 of the bytes read back), the file path or
  the confirmed `artifactUrl` and `expiresAt`, `auditSummary`, `repairs`,
  `diagnostics` and a typed `failure` in the hosted envelope's shape; it never
  reports success unless the readback matched. A replay under the same key
  returns the first receipt without storing again, and the same key with a
  different request is `IDEMPOTENCY_CONFLICT`, locally too (a
  `<name>.publish.json` record beside the page). Hosted page ids under a key
  are derived with HMAC from the caller, key and request fingerprint, so
  concurrent retries store one page and a concurrent different request never
  shares its URL. A retained spec never replaces a different file at the
  default `<name>.spec.yaml`; `specOut` names the file (JSON for `.json`,
  YAML otherwise) and replaces only an existing Page Spec, never the page or
  its record. A foreign file at `<name>.publish.json` is refused with
  `BAD_REQUEST` and left alone. `render(spec)` is
  unchanged. See [docs/agent-guide.md](./docs/agent-guide.md#publish-one-call-to-a-verified-page).
- Hosted failure classes `AUDIT_FAILED`, `VERIFY_FAILED`, `TIMEOUT` and
  `IDEMPOTENCY_CONFLICT` (phases `audit`, `verify`, `budget`, `request`), used
  by remote `publish`.
- The ChatGPT review case P3 now publishes its share link with `publish` and
  checks the served bytes against the receipt's `artifactHash`.
- Opt-in stage profiling for compose-to-publish: `--profile` or
  `AK_RENDER_PROFILE=1` on the CLI and the local MCP server writes one JSON
  line of per-stage timings, input/output counts and peak memory to stderr per
  invocation or tool call; the library takes `createStageProfiler()` as a
  `compile` and `compose` option, and the Worker logs one content-free line per
  render, share or export request when its `AK_RENDER_PROFILE` var is `1`,
  keyed by the request id of its `x-request-id` header and failure envelope,
  with `store`, `share` and `export` timed. A failed request names the stage
  it stopped in (`parse`, `compile.normalize`, `compile.theme`, `budget`,
  `store`, …). Reports never carry spec, page or credential text, and
  profiling never changes the output. `pnpm bench:stages` measures tiny,
  all-components, compose and a 15-story, 68-block stress page, warm and cold,
  and with `--browser` the publication audit and PNG/PDF export of the stress
  page; `benchmarks/stage-profile/compare.mjs` compares a base and a head
  compiler interleaved in one process, which an informational CI job runs for
  pull requests that touch the compile path
  ([docs/stage-profiling.md](./docs/stage-profiling.md),
  [diagnosis](./docs/artifacts/stage-profile-diagnosis.md)).
- MCP capability manifest and release readiness: `schema/mcp-capabilities.json`
  is generated from the stdio and hosted tool registries (name, input-schema
  hash, result-contract version, grant, hints, MCP revisions, client
  visibility; `pnpm capabilities:check` in CI). The cloud Worker reports its
  `toolManifestHash` at `GET /v1/version` and the contract at
  `GET /v1/capabilities`, and `pnpm release:readiness` compares a live deploy
  with the source read-only, exiting non-zero on unexplained drift. The deploy
  workflow runs it after the smoke test, and a weekly read-only workflow
  reports production drift.
- `social-post` and `social-feed` blocks: one post, or up to 24 in the
  supplied order, from X, Threads, Bluesky, Mastodon, LinkedIn, YouTube,
  Reddit, Hacker News or another site, drawn as static cards from supplied
  data with no frame, platform script or beacon. A post carries its author,
  text, an ISO date shown as written in a `<time>`, up to four media
  items (`image` under the `images` capability, `video` under `media`),
  compact counts with platform nouns, a reply handle and one quoted post. A
  blocked avatar falls back to initials, blocked media to a described
  fallback with a link to the post, and a blocked poster is dropped, so a
  `deny` page still validates. `validate` warns on a URL off the platform's
  hosts and on expiring signed Meta CDN URLs. See
  [docs/media-policy.md](./docs/media-policy.md#social-posts).
- `ak-render resolve-post <url>`: an authoring-time helper that turns a public
  X, YouTube, Bluesky, Reddit or Hacker News post URL into a ready
  `social-post` block (YAML, or JSON with `--json`), so an agent with only a
  link does not retype author, text, media and counts. Counts carry
  `metrics.asOf` with the capture time. It requests only a fixed list of
  public https endpoints (oEmbed, the Bluesky AppView, Reddit and HN JSON),
  refuses private hosts and off-list redirects, caps bytes and time, and
  reduces returned HTML to plain text without control characters. Threads and LinkedIn exit non-zero and
  stay manual. Compilation never calls it and stays offline. See
  [docs/media-policy.md](./docs/media-policy.md#resolving-a-post-url).
- Providers `x`, `threads`, `bluesky`, `linkedin`, `reddit` and `hackernews`
  for `policy.network.providers`. A provider may now declare asset hosts, the
  CDNs its avatars, images and video files come from (`youtube` gains
  `ytimg.com` and `yt3.ggpht.com`); an asset that names no provider passes a
  declared allowlist from those hosts too. The new names are also accepted by
  the `provider` prop of `video` and `audio`, which link out to the post as
  they do for every provider. See
  [docs/media-policy.md](./docs/media-policy.md#provider-allowlist).
- Enum props may declare aliases: a common name for an allowed value is a safe
  `enum/alias` fix that `repair` applies, such as `platform: twitter` to `x`.
- Claude plugin folder. `plugins/ak-render/` is a self-contained plugin for
  the Claude plugin directory: a manifest that starts the pinned
  `@bestagentkits/render` MCP server, a skill written for that version with
  report, dashboard and architecture review examples, an icon, screenshots, a
  README with a supported-surface matrix, privacy and support details, and the
  license. The repository marketplace now installs that folder instead of the
  repository root. `pnpm test:plugin` smoke-tests it against the published
  package. See [docs/claude-plugin.md](./docs/claude-plugin.md).
- `shader-3d` block: five closed shader presets (noise, fresnel, hologram, distortion, dissolve) on a sphere, torus, torus knot or plane, with typed `intensity`, `scale`, `progress` and `speed` dials, theme tones and a seed. Post-processing is a closed chain (bloom, chromatic, scanlines, grain, vignette) checked against each preset. Built-in preset buttons and sliders, and a `bind` map to state, change uniforms live and fire `change`. Shader source is rejected anywhere in a spec; every line of GLSL is compiler-owned. An SVG poster shaded by the same formula covers no-JS, no-WebGL and print, reduced motion holds that frame and a Pause button stops the motion. The gallery's 3D section shows the presets and a live reveal. See [docs/3d-effects.md](./docs/3d-effects.md#shader-3d).
- `text-3d` block: extruded, bevelled lettering from two bundled SIL OFL fonts (Bricolage Grotesque, Fraunces) with satin, metal, chrome, glass and neon finishes, depth and bevel, and rise, wave, float and spin motion by character or word. Text is NFC-normalized across Latin, Latin Extended and Vietnamese; a character the font lacks draws its box, warns with the code point and is spelled out in the caption. An SVG poster of the same layout covers no-JS, no-WebGL and print, and the gallery's 3D section shows a headline and the finishes. See [docs/3d-scenes.md](./docs/3d-scenes.md#text-3d).
- `particles-3d` block: seeded particle effects from six presets (galaxy, nebula, fountain, snow, fireflies, vortex) with typed emitter shape, force and noise fields, color and size over life, count and speed overrides. The same seed draws the same frame; a GPU path (up to 20,000 particles) and a bounded CPU path (up to 4,000) share one closed-form simulation, step down by halves when frames run slow, pause offscreen and release every resource on unmount. An SVG poster of the same frame covers no-JS, no-WebGL and print; reduced motion holds it still and a Pause button stops the motion. `export3dPosterSvg` exports that poster with its night sky, and the gallery's 3D section shows the galaxy. See [docs/3d-effects.md](./docs/3d-effects.md#particles-3d).
- `globe-3d` block: latitude/longitude markers and great-circle arcs on a dotted globe drawn from bundled Natural Earth land (public domain), with an atmosphere, a sunlit day side and a night side. Markers and arcs sit on layers the reader can hide, a time step filters them (bound to page state), nearby markers merge into counts when zoomed out, and choosing a place writes page state and flies the camera to it. Compact `markerList` and `arcList` lines carry up to 1,000 markers and 500 arcs. A static SVG globe and tables of every place (coordinates, layer, value, time) and route (great-circle distance) carry it without JS, without WebGL and in print. See [docs/3d-data.md](./docs/3d-data.md#globe-3d).
- `product-3d` block: a studio-lit product from typed parts with a finish dropdown bound to page state, numbered hotspots that fly the camera to them, and an exploded view; a drawn plan with the same pins, the finish list and the hotspot list carry it without JS, without WebGL and in print. Product parts add the `rounded-box` and `capsule` shapes. See [docs/3d-scenes.md](./docs/3d-scenes.md#product-3d).
- `point-cloud-3d` block: a scanned point cloud at true proportions from a local `.xyz`/`.csv`/`.txt` file (up to 100,000 points, read inside the spec directory) or inline columns (up to 20,000), with intensity or height colour, a clip box from axis `min`/`max`, a compile-time level-of-detail order and a `budget` the status line always reports, spatial picking that writes `bind` and shows the authored coordinates with units, and a `Cut above` section slider. Oversized or malformed files fail with the line number instead of being truncated. A sampled SVG drawing, the selected point, per-column statistics over every point and a data table carry it without JS, without WebGL and in print. See [docs/3d-data.md](./docs/3d-data.md#point-cloud-3d).
- `timeline-3d` block: up to 200 milestones in order along a lit path in space (a ribbon for a few, a rising spiral for many), with a camera that flies to each one, Prev/Next, a scrubber, a one-tab-stop milestone list, canvas keys, a narrative card and a `bind` state path. Dates out of order are a compile error. A drawing of the path, the card and the ordered list carry it without JS, without WebGL and in print; reduced motion moves the camera at once. See [docs/3d-data.md](./docs/3d-data.md#timeline-3d).
- `morph-3d` block: one studio-lit surface that morphs between two to six typed target shapes (closed: sphere, cube, capsule, cylinder, cone, gem, blob, star; rings: torus, knot, twist) sampled on one shared grid per topology, with `smooth`, `spring`, `snap` or `linear` easing, a `loop`, `once` or `manual` timeline, and target buttons, canvas keys and a `bind` state path that choose a target. Mixing a closed shape with a ring is a compile error naming the invalid topology. A shaded drawing of the current target and the target list carry it without JS, without WebGL and in print; reduced motion lands every morph at once and a Pause button freezes a playing timeline. See [docs/3d-effects.md](./docs/3d-effects.md#morph-3d).
- `terrain-3d` block: a heightmap block from rows of elevations (up to 256 x 256) or a seeded relief of typed landforms (peak, ridge, valley, crater, basin), drawn to true scale times a vertical exaggeration when the ground's width is known, with contour lines at a round interval (heavier every fifth), five colour ramps, soil walls and numbered places that list their elevation read from the heightmap. A flyover tours the places with a Pause button; choosing a place (list, pin, canvas keys or a `bind` state path) flies to it and fires `select`. A shaded drawing of the block under the live camera, the elevation legend and the place list carry it without JS, without WebGL and in print. The input bounds let a `heights` grid and its rows reach 256 items. See [docs/3d-data.md](./docs/3d-data.md#terrain-3d).
- `edge-flow` now flows on every diagram in view and keeps flowing when the reader selects a node; every diagram in the showcase uses it except sequence playback.
- `edge-flow` diagram motion recipe: dashed relationships march and a glowing pulse travels each one while the diagram is in view, with a Pause flow control; the governor keeps it to one flowing diagram per page and stops it on selection, reduced motion, print and hidden tabs. The diagram showcase opens with a deploy pipeline drawn as dark cards with a mono subtitle, a glowing hub and a status pill.

- `scene-3d` block: a nested 3D scene as typed data (primitive shapes, material
  and lighting presets, camera, timeline, views) drawn live by a shared, inlined
  three.js runtime and backed by a compiler-projected SVG plan for no-JS, print
  and reduced motion. Picking an object writes page state. See [docs/3d.md](./docs/3d.md).
- `ak-render export <spec> --format png|pdf`: local export through an installed
  Chrome, Edge or Playwright Chromium (never downloaded) that captures each 3D
  scene's live WebGL frame and fails with a stable code instead of exporting the
  static plan. `ak-render export doctor` reports the browser and its WebGL 2 support.
- `exportDiagramSvg` writes a standalone, deterministic SVG of a contract 2 drawing; `window.akRenderDiagram.freeze()` settles diagram motion for capture; Motion Studio accepts a diagram adapter and inspects the drawing. See [docs/diagram-adapter.md](./docs/diagram-adapter.md#export-and-motion-studio).
- 22 golden diagram cases with determinism, zero-fabrication, geometry, accessibility, offline, print, no-JS, preset and motion checks, and a recorded compile time, DOM size and memory baseline. See [docs/diagram-adapter.md](./docs/diagram-adapter.md#golden-cases-and-baseline).

- Diagram motion recipes for contract 2 drawings: `edge-trace`, `signal-relay`, `node-activation` and `sequence-playback`. One governor per page plays one diagram at a time, follows the viewer's selection, and stops on hide, theme switch, reduced motion and print; sequence playback never starts itself and names each step in a status line. See [docs/motion.md](./docs/motion.md#diagram-motion-governor).

- Diagram viewer for adapter contract 2 drawings: select a node to see its connections, Shift+select to trace a directed route, show everything downstream, inspect a relationship, find a node (diacritic-insensitive), zoom, fit and pan, with the selection kept in the link. Controls appear only for the capabilities the adapter declares, ship hidden without script and drop out of print.

- Diagram adapter contract 2. An adapter that declares `contract: 2` may
  return `{ svg, manifest, capabilities }`: the manifest names which drawn
  element is which node, relationship and group of the spec, and the
  capabilities say which viewer interactions the drawing supports. The
  compiler rejects a manifest that names anything the spec does not declare,
  writes its own `data-ak-*` hooks with labels taken from the spec, and
  prefixes every id in the drawing with the panel scope. Contract 1 adapters
  are unchanged. See [docs/diagram-adapter.md](./docs/diagram-adapter.md#contract-2-semantic-manifest).

- ChatGPT plugin package. `packaging/chatgpt/` connects ChatGPT to the hosted
  MCP server at `https://render.agentkit.best/mcp` with AgentKit OAuth, so no
  Node or npm is needed; the local stdio manifests are unchanged.
  `pnpm plugin:chatgpt` checks it against the Agent Plugins schemas and the
  directory limits and writes a deterministic upload ZIP to `.tmp/chatgpt-plugin/`. The Worker serves
  the portal's domain-verification token from the `OPENAI_APPS_CHALLENGE`
  secret at `/.well-known/openai-apps-challenge`, and the cloud smoke checks
  tool hints, the OAuth client mode, artifact content type, truthful render
  errors and expiry. See [apps/cloud/README.md](./apps/cloud/README.md#chatgpt-plugin).
- MCP tool annotations. Every tool in `tools/list`, local and remote, states
  `readOnlyHint`, `destructiveHint` and `openWorldHint`.
- Remote artifact export. The hosted MCP server adds `artifact-export`: given
  an `artifactUrl`, share URL or id the caller owns, it returns signed URLs
  (HMAC-SHA256, one hour, never past the page's own expiry) for the HTML, a
  PNG, a PDF or the retained spec, never the bytes. PNG and PDF are made once
  through Browser Run and reused. Remote `render` takes `retainSpec: true` to
  keep the spec source with the page's owner and expiry; revoking a share
  deletes its spec and exports. Deployments need the `DOWNLOAD_SIGNING_KEY`
  secret; without it the tool answers `DOWNLOAD_UNAVAILABLE`. See
  [apps/cloud/README.md](./apps/cloud/README.md#artifact-export).

- Visual audit. `ak-render audit-ui <spec|page.html>` checks the compiled
  artifact. The `quick` preset (default) reads the resolved theme and the
  markup without a browser: theme text contrast, wide tables and long chart
  labels. `--preset publication` adds a headless Chromium pass at 375, 768
  and 1440 px in light and dark, then no-JS, reduced motion and print:
  horizontal overflow (also with disclosures open), clipped chart labels,
  rendered text contrast, small text, touch targets, broken images, runtime
  errors, a tab/disclosure/theme-toggle smoke test, content hidden without
  JavaScript and motion under reduced motion. It runs under a time budget
  (`--timeout`), blocks every network request, runs only the runtime it
  compiled (HTML from elsewhere runs with JavaScript off) and writes one
  screenshot per check with `--evidence-dir`. Findings carry a rule,
  severity, spec path, viewport, evidence and fix; `--fail-on` gates CI and
  an incomplete run fails the gate. The MCP servers add `audit-ui` (quick only
  remotely); the library exports `auditUi`, `auditUiQuick` and `UI_RULES`.
  See [docs/audit-ui.md](./docs/audit-ui.md).
- Derived metrics and KPI citations. `transform.derive` adds fields from a
  closed list of operations (`ratio`, `percentOf`, `delta`, `percentChange`,
  `share`, `cumulative`), and on a `data-table` `transform.rollup` adds a sum
  or mean total row as the table footer; neither accepts an expression. Value
  formats take `signed: true` for a leading `+` (not the benchmark and
  breakdown widgets, which sign their own differences). A `kpi` item may
  `cite` a dataset field with an aggregate: the compiler fills an omitted
  `value` from it, or warns (`rule: kpi-cite`) when the written value
  disagrees with the data. `value` is now optional on a `kpi` item that has a
  `cite`. See
  [docs/data-and-state.md](./docs/data-and-state.md#derived-fields).

- Compose. `ak-render compose input.yaml --out page.html` builds a whole page
  from a typed intent and content slots, with no Page Spec to write. The first
  intent is `investment-report` (thesis and recommendation, key facts,
  metrics, scenario chart and table over one shared dataset, risks,
  milestones, sources). Composition is deterministic, checks every slot with
  a JSON path diagnostic, expands into ordinary blocks and compiles through the
  same `compile()`, so the HTML is byte-identical to rendering the emitted
  spec (`--spec-out`, `--dry-run`). `compose intents --json` lists intents and
  their content schemas. The library exports `compose()`, `composeSpec()`,
  `composeIntents()` and `composeInputJsonSchema()`, and both MCP servers gain
  a `compose` tool (`dryRun`, `returnSpec`; remote stores it like `render`).
  Additive: `render` and `validate` are unchanged.
- Revisioned spec editing. `ak-render patch <spec> <ops>` applies an RFC 6902
  JSON Patch to a spec file in place: a path starting `/blocks/@<id>` addresses
  the block with that author `id` at any depth, operations are all or nothing,
  YAML comments and layout are kept, and the reply is a content hash plus the
  applied changes, never the spec. `--base-hash` refuses an edit made against
  a stale spec (`SPEC_PATCH_CONFLICT`); a patch that raises the error count is
  not written, and only a file that reads as a Page Spec is edited. The `patch`
  MCP tool (local: `file` under the working directory, or `spec`; remote: `spec`,
  authenticated like `validate`) and the library `patch`, `patchSpecText` and
  `specHash` expose the same contract. Motion Studio's atomic save now creates
  its temporary file exclusively under a random name. See
  [docs/agent-guide.md](./docs/agent-guide.md#edit-an-existing-page).
  Migration: additive. `RenderErrorCode` gains `SPEC_PATCH_ERROR` and
  `SPEC_PATCH_CONFLICT`, so an exhaustive `switch` over it needs two cases;
  `tools/list` gains `patch` after `repair`.
- Suggested fixes and a safe repair mode. `validate(spec, { suggest: true })`
  (CLI `validate --suggest`, MCP `validate` with `suggest: true`) attaches
  `fixes` to diagnostics: RFC 6902 patches that start with a `test` of the
  current value, with a rule id, the diagnostic path and a `safe` or
  `ambiguous` classification. `repair(spec, { mode: 'safe' })` (CLI
  `ak-render repair`, MCP `repair`) applies only the safe fixes, revalidates,
  keeps YAML comments where the edit can be replayed in place and returns a
  change log; near-name guesses for block
  types, actions, events, properties and enum values stay with the author.
  Without `suggest`, diagnostics are unchanged.
- Vietnamese intent search. `search-catalog` (CLI, MCP and `searchCatalog`)
  folds diacritics and `đ` before tokenizing and maps common Vietnamese words
  and phrases ("biểu đồ", "bảng giá", "dòng thời gian") to the English words
  the block index uses, longest phrase first. English queries over index
  words rank as before; a few short Vietnamese words that are not English
  index words ("bang", "nut", "loc") now find their blocks. Motion recipe
  search shares the same tokenizer.

- Motion Studio. `ak-render motion studio <spec>` serves a local,
  development-only dashboard over one Page Spec: a block list and a recipe
  gallery of compiled examples, an inspector with the phase timeline, timing,
  properties, fallback and emitted CSS, bounded token controls, Replay, Pause,
  Rapid toggle, a preview-only motion policy switch, Compare, Undo and Reset.
  Accept writes the reviewed diff to the spec in place, keeps YAML comments
  and refuses a stale, duplicate, invalid or empty proposal. It listens on
  127.0.0.1 behind a session path with a strict CSP and never touches compiled
  HTML. See [docs/motion.md](./docs/motion.md#motion-studio).

- Motion discovery and audit. `ak-render motions` lists the motion recipes,
  `motions search <terms>` ranks them by intent and `motions describe <id>`
  (`--compact` for the short form) returns one descriptor, all projected from
  the registry and never carrying CSS. `ak-render motion audit <spec|page.html>`
  reports deterministic findings with a rule id, severity, path, evidence and
  fix: the spec audit is authoritative (incompatible, nested, excessive or
  never-playing recipes, theme policy); the compiled-page audit is best effort
  (unguarded or looping motion, `transition: all`, layout keyframes, missing
  recipe CSS, exit or runtime, CSP and remote resources). `--fail-on` gates CI,
  `--baseline` gates only on new findings and standing errors, and the score
  is advisory. The MCP servers add `motions` (no bearer remotely) and
  `audit-motion` (bearer, like `validate`); the library exports the same
  functions. See [docs/motion.md](./docs/motion.md#discovery-and-audit).

- Blocks can opt into a named motion recipe with `motion: <recipe>` (or
  `motion: { preset }`): `reveal-soft`, `stagger`, `figure-roll`, `fade-swap`,
  `tabs-slide`, `accordion-expand` and `dialog-pop`. Recipes are
  compiler-owned CSS behind the reduced-motion guard, timed from a scale that
  derives from `motion-duration`, so reduced, still, print and no-JS pages
  settle as before. A page that names no recipe emits identical bytes.
  Validation rejects unknown or incompatible recipes and any field other than
  `preset` with a JSON path. The JSON Schema, `describe --compact` and the
  library exports (`MOTION_RECIPES`, `getMotionRecipe`, `motionPresetsFor`)
  carry the registry. See [docs/motion.md](./docs/motion.md).

- Code blocks and `api-endpoint` bodies are syntax highlighted at compile
  time for php, javascript, typescript, python, go, rust, java, kotlin,
  csharp, c, cpp, swift, ruby, bash, sql, json, yaml and diff, plus common
  aliases such as `ts`, `py`, `sh` and `yml`. Colours come from theme tokens
  through the new `syntax` feature sheet, which ships only on pages with a
  highlighted token, and keep WCAG AA contrast in every preset. Other
  languages render plain, as before. The `language` prop's description lists
  the highlighted languages.
- Code blocks also highlight `html` (with `xml` and `svg`, and embedded
  `<script>` and `<style>` bodies), `css` and `markdown` (`md`), and
  TypeScript (`ts`, `tsx`) now has its own grammar so type words such as
  `string` and `number` are colored.
- `decision` and `feedback` blocks let a reader answer a plan inside the
  page. A `decision` is a question with up to six options, one of which may
  be `recommended` (it starts checked), and a note. One `feedback` block per
  page turns on commenting: select any text, or use the Comment button on a
  top-level section, and a comment records where it points, including code
  line numbers. A section's button turns into **Edit comment** once it has
  one, clicking commented text reopens its comment, and each comment in the
  panel links back to its place. **Copy feedback** copies every answer, comment and general
  note as one prompt to paste back to the agent. Comments survive a reload
  and reset when the content changes. Without scripts both blocks read
  completely, with the inputs disabled. A `decision` needs a `feedback` block
  on the page. The new `plan-review` gallery page shows both, and the skill
  and agent guide tell agents to use them for plans.
- Icons by meaning. Cards, callouts, alerts, buttons and the items of `stats`,
  `steps` and `timeline` take an `icon` (`gauge`, `phosphor:rocket`, or
  `{ name, pack, size, label }`), and a new `icon` block shows one glyph with a
  caption. Lucide, Phosphor, Tabler, Pixelarticons and Codicons are bundled as
  curated, pinned, license-tracked subsets; the theme's new `icons` profile
  picks the pack (`blueprint` tabler, `editorial` lucide, `paper-ink` and
  `crimson-press` phosphor, `terminal-mono` and `data-console` codicons), with
  ordered fallback and a warning. A page embeds only the glyphs it uses as
  same-document SVG symbols: offline, deterministic, no inline style. Codicons
  attribution ships in `THIRD_PARTY_NOTICES.md`. See `docs/icons.md`.
- `ak-render icons search|describe|packs` and the `search-icons`,
  `describe-icon` and `icon-packs` MCP tools, on the local and hosted servers,
  with English and Vietnamese search and size-limited replies that never
  contain SVG.
- Editorial blocks for publication-quality pages: `publication-header`
  (masthead with date, issue, edition and a section nav), `story` (lead,
  feature or brief, with an optional photo, byline, summary and body),
  `digest-list` (a dated rail of short items) and `editorial-layout` (a
  broadsheet grid: three columns from 1100px, two from 700px, one below, with
  the DOM reading order kept). New `newspaper` built-in preset and recipe
  values `cards: unboxed`, `sections: newspaper`, `media: press-photo`, plus
  the `page` (`wide`, `broadsheet`) and `atmosphere` (`print`) surfaces.
  `fixtures/pages/newspaper-frontpage.yaml` and the `newspaper` page recipe
  show the whole page. Existing presets render the same bytes.
- `hero` takes optional `actions`: up to three link buttons (`label`, `href`,
  `variant`), the same shape as the `cta` band, rendered under the description.
- Prose text renders a `**double-asterisk**` pair as bold, alongside backtick
  inline code. A bold pair can wrap code spans, code spans keep their
  asterisks literal, and a marker inside a code span never pairs with one
  outside it. A marker that is unpaired, empty, or padded with whitespace
  (`2 ** 8`) stays literal, and the content is escaped like any other text. A
  prose prop's description now reads "Plain text; `code` and **bold** spans
  render inline." Block titles (and the page outline), step, timeline, card
  and callout titles, `heading` text, table cells, comparison items, risk
  areas and key-value values render the same spans, so a class or path name
  in a title or a cell reads as code. `meta.title`, code blocks and terminal
  lines stay literal.
- `crimson-press` built-in preset: cream paper, black ink and a crimson
  accent, Fraunces display over Inter Tight body and JetBrains Mono labels,
  square corners, no card shadow, and the `cards: flat`, `tables: ledger`,
  `metrics: headline` and `callouts: outlined` recipes. Every built-in list
  now names eleven presets.
- Gallery theme preview at `docs/gallery/themes/` (live at
  `https://render.agentkit.best/gallery/themes/`): the theme-showcase spec
  compiled under every built-in preset, one standalone page each, plus a
  viewer whose dropdown switches the framed preset. The viewer keeps the
  choice in the address (`#crimson-press`), makes no network request, and
  falls back to a plain list of links without JavaScript. The landing and the
  gallery index link to it.
- The landing page at `https://render.agentkit.best/` carries search and
  social metadata: canonical URL, a 1200×630 social card for Open Graph and
  X, favicons and a web manifest, light and dark `theme-color`, and JSON-LD
  for the site, the software and AgentKit. The site root also serves
  `robots.txt`, `sitemap.xml` and an `llms.txt` summary for AI answer
  engines. The site build adds these to the landing head
  (`scripts/site-head-metadata.mjs`); compiled pages are unchanged.
  `scripts/generate-site-images.mjs` regenerates the icons and the card.
- The landing hero links to the GitHub repository, the demos and the MCP setup,
  and the landing prose marks URLs, commands and identifiers as inline code and
  key phrases as bold.
- The landing page explains how to connect the hosted MCP server from Claude,
  ChatGPT, Claude Code, Cursor, VS Code, Codex or any client with an API key,
  states that the hosted endpoint is for AgentKit customers, and points
  everyone else to the local MCP server or a self-hosted Cloudflare deploy.
- The hosted MCP server at `https://render.agentkit.best/mcp` supports OAuth.
  An MCP client added with only the URL signs in to agentkit.best in the
  browser and refreshes on its own: access tokens last an hour, and each
  refresh slides the grant to 365 days. The worker verifies the tokens locally
  against the issuer's JWKS and serves RFC 9728 protected-resource metadata.
  A personal AgentKit API key (`ck_live_…`) also works as a static bearer and
  lasts until revoked.

- MCP protocol revision 2026-07-28, next to the legacy revisions, over stdio
  (`ak-render mcp`) and remote HTTP. `server/discover`, per-request `_meta`
  revision and client capabilities, `resultType: "complete"`, list cache hints,
  the `MCP-Protocol-Version`/`Mcp-Method`/`Mcp-Name` header checks (`-32020`)
  and `-32022` with the supported revisions for an unknown one. `initialize`
  still negotiates the legacy era.
- `GET /v1/version` on the cloud renderer reports the deployed commit, package
  version, MCP revisions and remote tool names. The deploy workflow stamps the
  commit, and the smoke script fails when the deployed build or its MCP tool
  list drifts from it.

### Changed

- The compile-time motion check walks the stylesheet by index instead of one
  character at a time, cutting the emitted-document check by 14–53% at the
  median on the benchmark fixtures with byte-identical output.
- An unknown block type in `validate`, `render` and `patch` now reports up to
  three near types in `details.closest` (typo matches first, then
  `search-catalog` hits) instead of every registered type in `details.known`,
  so the diagnostic shrinks from about 1.1 kB to under 300 bytes. Its code,
  path and fix hints are unchanged; `catalog` and `search-catalog` list every
  type. Breaking for any client that read `details.known` from this
  diagnostic.
- An unsupported `MCP-Protocol-Version` header now answers JSON-RPC `-32022`
  with `data: { supported, requested }` instead of `-32600` (still HTTP 400).
- The remote MCP instructions name `motions` and `audit-motion`, so every
  remote tool appears in them.
- The `ak-render` skill opens a page only when it writes the file for the
  first time. On a recompile it tells the user to refresh instead, so an
  updated page no longer opens one more browser tab.
- **Breaking for anonymous remote MCP use.** With OAuth enabled
  (`OAUTH_RESOURCE`, as on `render.agentkit.best`), a remote MCP request without a bearer
  gets HTTP 401 with a `resource_metadata` challenge, which is what starts
  a client's sign-in. Before, it was served, and only `validate` and `render`
  refused it. A deployment without OAuth keeps anonymous discovery.

### Fixed

- Motion Studio keeps the author's formatting when it adds a line after a
  mixed flow collection such as `[{ id: a }]`, instead of reserializing the
  whole file.
- Editorial meta and digest lines never open a line with a `·` separator, and
  a date or timestamp never breaks at its hyphens.
- In a narrow list that carries citation chips, a row's badge and chips drop
  below the text instead of squeezing it into a thin column; other lists keep
  the badge beside the text.
- Hosted renderer failures are actionable: every refused REST call and remote
  MCP tool error carries one envelope (`failure`, `phase`, `retryable`,
  `retryAfterMs` when known, `requestId`, `remediation`, `buildSha`) and keeps
  its earlier `code`. A missing or faulting rate-limit binding now answers
  `503 RATE_LIMITER_UNAVAILABLE` instead of `429 RATE_LIMITED`, a storage write
  failure `503 STORAGE_UNAVAILABLE` instead of `500 INTERNAL_ERROR`, and a
  missing share grant is classed `SHARE_SCOPE_MISSING`. See the Failures
  section of `apps/cloud/README.md`.

- Diagnostics for a wrong spec shape name the shape to write: `meta` or
  `theme` given as a string (with a safe fix), a page field such as `title` at
  the root, `name` (or `kind`, `component`) used instead of a block's `type`
  (reported at that key, with a safe rename when the value is a block type and
  the closest types otherwise), and an unknown `meta` field or block property
  (with the closest name). An unknown root field, which was silently ignored,
  is now a warning that lists the root fields, also for a spec without
  `version`, whose `meta`, `theme` and other root keys the migration now keeps
  instead of replacing them with defaults. A wrong `meta` no longer hides theme
  and block-type mistakes, so one `repair` fixes all of them. Echoed values
  are cut to 40 characters and JSON-escaped. `docs/agent-guide.md` adds a
  minimal editorial report and a table of these mistakes.

- The Content Security Policy no longer lists remote origins the page's
  provider allowlist blocks. `img-src` and `media-src` now take only origins
  whose references pass the same gate as the renderer, and a `video` or
  `audio` source that names a `provider` adds none, since the page only links
  to it ([#187](https://github.com/bestagentkits/ak-render/issues/187)).
- The render summary's `bytes` is the UTF-8 size of the emitted file. It used
  to count UTF-16 code units, so a page with any non-ASCII character reported
  fewer bytes than `--out` wrote.
- A tab panel or `fade-swap` block now fades in even when the main thread is
  busy right after the change. The fallback that clears the entering mark
  used to fall due before the first frame and skip the fade.
- `ak-render audit-ui --preset publication` with an evidence directory no
  longer stops with `audit/aborted` and `complete: false` on a busy machine.
  An evidence screenshot Chromium cannot capture before its first frame is
  retried within the audit's remaining budget, and running out of budget
  still reports `audit/budget-exceeded`
  ([#129](https://github.com/bestagentkits/ak-render/issues/129)).
- `diagram-panel` without an adapter (including every hosted render) shows typed
  `workflow`, `sequence`, `lifecycle` and `dataflow` diagrams in full. The
  fallback read only `components`, `nodes` and `connections`, so steps,
  participants, states, transitions, messages and flows were dropped with no
  warning. Groups list their members, sequence messages keep their order, and
  `validate` warns at the exact path of an undeclared reference (#128).

- Charts no longer draw at `NaN` or stop compiling on extreme or near-equal
  numbers. A dataset value such as `1e308` used to pass `validate` while the
  chart's range overflowed to `Infinity`, so the page carried `NaN`
  coordinates, and some kinds (bar, line, area, waterfall) never finished
  compiling. Two values a few ulps apart (`0.3` and `0.30000000000000004`)
  could also collapse a scatter axis to zero width (`NaN`) or loop the
  histogram ticks forever; ticks are now counted by index and a collapsed
  axis keeps the raw range. A flat range above 2⁵³ is padded so scatter and
  sparkline axes keep a width.
- Validation is stricter: every dataset number, and every inline number a
  chart plots (series value, `target`, overlay position, axis bound), must be
  `0` or have a magnitude from `1e-100` to `1e100`. Anything else is a
  `SPEC_BOUNDS_ERROR` at the cell or prop path. This also applies to datasets
  only a table reads, so a spec that held such a value and validated before
  now fails. The published schema bounds `dataCell` and the chart number
  props the same way; filter and `visibleWhen` operands are unchanged. A
  derived field (`transform.derive`) whose result falls outside those bounds,
  such as chained ratios of in-range cells, is `null` instead of a number a
  chart cannot scale.
- Highlighting stays linear on a line full of unclosed openers such as
  `${${${` in Bash or `#[#[` in Rust, which took about ten seconds per
  100k-character block before. A language named after an `Object`
  property, such as `constructor`, renders plain.
- A second click on the theme toggle while its view transition still runs no
  longer raises an uncaught `Transition was skipped` error. The skipped
  transition's rejected `ready` promise is now handled; the theme applies as
  before.
- The `accordion-expand` recipe animates only on screen. A section opened
  just before printing used to print mid-growth and partly clipped, because
  its `::details-content` transition also ran in print
  ([#48](https://github.com/bestagentkits/ak-render/issues/48)).
- Chart data tables scroll inside their own box instead of widening the page
  on a phone when the chart's table is opened, the y-axis title no longer
  starts outside the chart, and the kanban board no longer overflows the
  printed page.
- A table row-width warning now names the authored row. An invalid row is
  dropped during normalization, so later warnings used to shift onto an
  earlier index (`rows[0]` instead of `rows[1]`), which misled agents fixing
  by path.
- Every cross-field diagnostic about a list item now names the authored item.
  An invalid item is dropped during normalization, and checks on chart
  series, decision options, kanban cards and columns, roadmap entries,
  references, data-table columns, calendar events, pricing plans,
  feature-matrix rows, asset policy checks and other item lists reported
  later items one index too early. Nested item blocks are matched to their authored item
  the same way.
- Feature-matrix row, chart series and table row-width checks count the
  items the author wrote. A dropped plan, label, value or column used to add
  a spurious "expected N values" error, "has N values for M labels" warning or
  row-width warning on top of its own error, or hide a real table row-width
  mismatch. A plans list rejected outright no longer makes every row report
  "expected 0 values".
- `feature-matrix` compares the authored number of plans and values, so a
  plan or value dropped as invalid no longer adds a width error to every row,
  and a real width mismatch is still reported alongside it.
- `ak-render validate` lists each warning once. A spec with an error used to
  print every warning twice in text mode; `--json` was not affected.
- Malformed YAML no longer compiles silently. A duplicate key, an
  unterminated scalar, a second document or a recovered indentation error now
  fails with `SPEC_PARSE_ERROR` and its line and column, instead of producing a
  different page.
- A `toggle` action on an open dialog now closes it. It used to open the
  dialog again, which moved focus back to its first control.

- A `theme` action now works on a page compiled with `themeToggle: false`.
  It used to throw `applyTheme is not defined`, because the theme runtime
  shipped only with the toggle. The page still emits no toggle or toggle CSS.

- A scripted page compiled with `themeToggle: false` no longer throws
  `restoreTheme is not defined` on load, which left every block after it
  unwired. The runtime restores a stored theme only when it ships the theme
  runtime.

- `motion-policy: reduced` now restrains motion as documented: colour, shadow
  and opacity transitions keep the theme duration, anything that would move
  (hover lifts, image zoom) jumps to its end state, and entrances, loops,
  parallax, smooth scrolling, count-up and the theme view transition stay off. The reader's
  reduced-motion setting still wins over every policy. See
  [ADR 0002](./docs/adr/0002-motion-policy.md).
- The dialog entrance now respects reduced motion, and it no longer shares the
  `ak-rise` keyframes name with the hero word reveal, which made one of the two
  play the other's animation on pages with a dialog.
- Print settles every animation and transition.
- The compiler now fails a page whose stylesheet has an animation outside the
  reduced-motion guard, a fixed-duration transition outside it, or a keyframes
  name defined twice.
- Diagram adapter markup with SMIL animation (`animate`, `animateTransform`,
  `animateMotion`, `set`, `discard`) or a `marquee` is refused, since no
  stylesheet can stop it under reduced motion or in print. Adapter motion belongs in its stylesheet.

## [0.3.0] - 2026-10-06

The Page Spec stays `version: 1`, and every spec that was valid in 0.2.0 stays
valid. These changes alter existing behaviour or output on purpose:

- `--theme` (and the `theme` render option) now replaces the spec's
  `theme.recipes` as well as its tokens. Before, spec recipes applied
  regardless.
- Every `gallery` thumbnail opens a full-size lightbox. There is no author
  flag, so every page with a gallery emits new markup, CSS and runtime.
- Tabs no longer fire `select` for the initial tab when the page loads, so page
  state keeps its declared initial values.
- A remote video `poster` that the network policy blocks is a `validate` error
  (`POLICY_VIOLATION` at the `poster` path), not a compile failure at `$`.
- Pages with tabs or a carousel change markup and CSS so every panel and slide
  reads without scripts and in print.
- `catalog` text is grouped by category, and `catalog --json` prints one block
  per line with new `category` and `tags` fields.
- The Claude Code and Codex plugin manifests link to https://render.agentkit.best, and the Codex plugin shows an icon, a logo and the brand colour in the plugin directory.
- The benchmarks are measured against AgentKit `9e322f928`. The legacy baseline no longer counts the slide guide for document tasks (AgentKit loads it for `--slides` only), so its per-task mean is ~25.0k tokens, not ~33.7k. `render-benchmark.mjs` measures the `ak-render` skill route per task: the AgentKit shared HTML contract, the skill, `catalog`, and `describe --json` for each block type the task's fixture compiles to. It fails when the AgentKit checkout is missing. Presentation context now drops 64–68% (previously reported as 87–88%). The typical-task estimate is 54% with full contracts and 66% with `describe --compact`, which counts the shared contract too (previously 65% and 75%). `agent-token-cost.mjs --reuse-legacy` reruns that estimate from recorded corpus measurements. The README and landing page use the new figures.
- The landing page shows what the compiler saves an agent (measured and estimated token figures, kept apart), each component crop beside the fixture YAML that produced it, and a gallery of every demo page. The README gains a token cost section.

### Added

- Rich composition: a tab panel, an accordion section, a carousel slide and a bento tile hold child blocks in `items[i].blocks` (up to 12, or 6 in a bento tile). Any block may nest except `page`, `section` and `hero`, and tabs may nest in tabs. An item's `text`, and a bento tile's `title`, are optional when the item has blocks; an item with neither is an error at its path.
- Nested slots with `accepts` and `parents` rules. Diagnostics carry the nested JSON path, and nested blocks count toward the block limit.
- `grid-item` places blocks on a 12-track grid with `span`, `tabletSpan`, `mobileSpan`, `rowSpan`, `start` and `align`. `grid.columns` takes 1–12 or `auto` (with `minItemWidth`), grids take `gap` and `align`, and `stack` takes `align`.
- Semantic page layouts: `sidebar-layout` (a `sidebar` beside the main `blocks`, on either `side`), `main-aside` (an `aside` that stays in view on wide screens) and `rail-layout` (a compact `rail`, a labelled `<nav>` when it holds only links or toolbars).
- Datasets: top-level `datasets`, and `dataRef`, inline `data` and a bounded `transform` (filter, groupBy, sort, select, limit) on blocks that take data. Values format through one locale-free formatter (`number`, `integer`, `compact`, `percent`, `currency`, `duration`, `bytes`, `date`); `percent` takes `87` for "87%". See [docs/data-and-state.md](./docs/data-and-state.md).
- `visibleWhen` shows a block only while a state value matches (`equals`, `notEquals`, `in`, `notIn`, `truthy`, `falsy`). The compiler emits the initial view, so the page reads correctly without scripts and in print.
- Native input controls `select`, `radio-group`, `checkbox`, `switch`, `text-input`, `number-input` and `date-input`. Each has a visible label, writes one value to `state.<key>` through `bind`, and fires `change` with its value.
- `filter-bar` filters a `data-table`, `kanban` or `log-viewer` with 1–8 controls, each naming a row `field` and a `match`. It adds an announced result count and a Reset button; `select` and `radio-group` can list the target's values with `optionsFrom`. A `data-table` that a filter-bar targets renders no search box, row count or "no match" note of its own, so two filters never fight over the same rows; put free-text search in the bar as a `search` child.
- `data-table`: a typed, sortable table bound to a dataset. Column types `text`, `number`, `percent` (alias `percentage`), `currency`, `date`, `badge`, `link`, `progress` and `sparkline`; search past 10 rows (unless a filter-bar targets the table), a sticky header past 12, labelled cards on phones, and the full table in authored order without scripts or in print.
- Chart kinds `scatter`, `histogram`, `stacked-bar`, `stacked-bar-100`, `heatmap`, `waterfall`, `funnel`, `gauge` and `treemap`. A chart can bind rows and read them through the `x`, `y`, `series: { field }` and `value` encodings, and takes `markers`, `annotations`, `sort` and a gauge `target`. A bound chart's fallback table comes from the bound rows. Charts that use `labels` and `series` render the same markup as before.
- Engineering widgets: `kanban`, `roadmap`, `test-results`, `log-viewer`, `api-endpoint` and `schema-viewer`.
- Evidence widgets: `benchmark-comparison` (computed delta, change and verdict; `currency` is set once for the whole block, not per metric), `metric-breakdown`, `annotated-image` and `references` (stable `#ref-<id>` anchors).
- Product widgets: `pricing`, `feature-matrix`, `testimonial` (two or more quotes form a grid), `logo-cloud`, `people` and `calendar` (weeks start on Monday; `weekStart: sunday` changes that).
- Theme recipes restyle components through closed enums for cards, sections, tables, charts, hero, metrics, media and callouts. A preset, a preset file or the spec's `theme.recipes` selects them. See [docs/themes.md](./docs/themes.md#recipes).
- Four built-in presets: `data-console`, `executive-report`, `product-studio` and `research-notebook`. They reuse the bundled faces. Every built-in preset is tested for WCAG 2.2 contrast in both schemes.
- An inline spec theme accepts `theme.dark`, dark-scheme token overrides.
- Catalog discovery: every block has a category and tags. `ak-render catalog --category <c>` lists one category, `ak-render search-catalog <terms...>` ranks block types by intent words, and `ak-render describe <type...> --compact` returns up to 12 contracts with one line per prop; a shape repeated within a contract reads `like <field>` and a repeated long enum `enum as <field>`. Row-filtering words rank `filter-bar` first. MCP gains `search-catalog`, `catalog{category}` and `describe{types, compact}`, on the stdio and the remote server; the remote `search-catalog` needs no token. The library exports `searchCatalog` and `describeMany`.
- Page recipes: `ak-render recipes [--json]` lists ten starter specs (`architecture-review`, `benchmark-report`, `case-study`, `dashboard`, `decision-memo`, `implementation-plan`, `incident-report`, `product-showcase`, `release-recap`, `research-report`), and `ak-render recipe <name>` prints one as YAML, or the full record with `--json`. An unknown name exits 1 and lists the allowed names; a missing name exits 2. Each recipe validates with no errors or warnings, compiles deterministically, stays within 3,000 bytes of YAML and loads nothing remote. MCP serves them as `recipes` and `recipe{name}` on the stdio and the remote server, and the library as `recipes()`, `recipe(name)` and the `PageRecipe` and `PageRecipeSummary` types; an unknown name throws `SPEC_VALIDATION_ERROR` at path `name` with `details.allowed`.
- `pnpm recipes:generate` embeds the recipe YAML in `src/recipes/recipes.generated.ts`, and `pnpm recipes:check`, part of `pnpm verify`, fails when that module is stale.
- The library exports `BLOCK_CATEGORIES`, `THEME_RECIPE_SPECS`, `VALUE_FORMATS` and the `MaterializedData`, `DataRow` and `DataScalar` types.
- Remote MCP over Streamable HTTP at `https://render.agentkit.best/mcp`, served by the cloud Worker. It lists the same tools as `ak-render mcp`: `catalog`, `search-catalog`, `describe`, `recipes`, `recipe`, `validate`, `render` and `themes`. A remote `render` takes no `out`: it compiles through the same path as `POST /v1/render` (byte-identical HTML), stores the page and returns the summary plus `artifactUrl` and `expiresAt`, never the HTML. The artifact lives one hour, or becomes an expiring share with `share: true` (needs the share scope). `catalog`, `search-catalog`, `describe`, `recipes`, `recipe` and `themes` answer without a token; `validate` and `render` need an AgentKit bearer and count against the same per-subject rate limits as REST.
- The MCP server is split into transport-independent modules under `src/mcp/`: protocol vocabulary, one set of tool contracts, JSON-RPC routing, the stdio transport, and a Fetch-API Streamable HTTP transport the Worker imports. `ak-render mcp` answers byte for byte as before.
- `GET /v1/artifact/:id` serves the short-lived artifact a remote MCP render stored.
- `scripts/cloud-smoke.mjs` smoke-tests a deployed renderer (MCP and REST, share lifecycle, exports) with `BASE_URL` and an optional `TOKEN`; the manual cloud deploy workflow runs it after deploying.
- `benchmarks/agent-token-cost.mjs` estimates the tokens of a page task end to end: guidance read, output written and what returns into context, against a corpus of hand-written HTML passed with `--legacy-html`. Results are in `docs/artifacts/agent-token-cost.md`, with the corpus recorded by anonymous label. `--legacy-from <artifact.json>` refreshes the artifact from the recorded legacy rows without the private corpus, and a second typical-task row measures the compact workflow (`describe <types...> --compact`). Block types are read from the compiler IR.
- `pnpm bench:spec` (`benchmarks/spec-compression.mjs`) records, per composition fixture, the spec bytes, the bytes with every `dataRef` inlined, the HTML bytes, and the catalog and compact-describe bytes an agent reads, in `docs/artifacts/spec-compression.{json,md}`. The output is deterministic.
- Six composition fixtures: `complex-dashboard`, `benchmark-report`, `research-report`, `product-case-study`, `interactive-data-explorer` and `incident-report`. Each validates with no warnings and compiles to identical bytes three times. `fixtures/rejected/validation/` holds well-formed but wrong specs that must fail validation at a located path, optionally pinned by a first line `# expect: CODE $.path`.
- `tests/browser/composition-matrix.spec.ts` checks every fixture page for horizontal overflow at 320, 375, 768 and 1440 in light and dark, running animation under reduced motion, script-off readability, print, keyboard focus, network requests and critical axe violations. `@axe-core/playwright` is a new devDependency.
- `scripts/capture-demo-media.mjs` captures five more page shots and four component crops (KPI, terminal, checklist, file tree), and `--only <names>` recaptures a subset without the walkthrough video.
- A pair of backticks in prose text renders as inline code, so `` `ak-render catalog` `` in a `text`, a step, a list item, a description or a caption reads as a command. The text is escaped before the span is wrapped, nothing else is parsed as markup, and an unpaired backtick stays literal. Titles, `code` blocks, `terminal` lines and the chart summary are unchanged, and `describe` and the JSON Schema say which props do this.

### Changed

- `catalog` text is grouped by category under `## <category>` headers, one `type — summary` line per block, without the kind column. `catalog --json` and the MCP `catalog` add `category` and `tags` to each entry and print one block and one action per line; the parsed value is otherwise unchanged. A single-type `describe <type>` is byte-identical.
- The MCP `describe` input no longer requires `type`: pass `type` or `types`, plus optional `compact`. Every local tool description is at most 200 characters.
- URL props declare the network capability of the asset they load, so the CSP origins and the validation gate come from one schema walk at any depth.
- When a `oneOf` value fails, diagnostics come from the option the author meant, chosen by JSON shape and then by `type`.
- A tab's `select` event passes the tab id as its value, so `set-value` without its own `value` stores the selected tab.
- Chart `labels` is optional in the schema; a chart without bound data still requires it, with the same message and path.
- The cloud Worker is routed at `render.agentkit.best/mcp` and `render.agentkit.best/v1/*`, beside the site's Custom Domain on the same hostname.
- The Claude Code and Codex plugin manifests link to https://render.agentkit.best, and the Codex plugin shows an icon, a logo and the brand colour in the plugin directory.
- The landing page shows what the compiler saves an agent (measured and estimated token figures, kept apart), each component crop beside the fixture YAML that produced it, and a gallery of every demo page. The README gains a token cost section.

### Fixed

- Tab panels and carousel slides are readable without scripts and in print: every panel ships visible with its title until the runtime marks the container ready.
- Accordion sections print open, nested blocks included.
- Accordion and carousel styles apply only to their own sections and slides, so a nested block keeps its own look.
- The runtime escapes embedded state, so a value such as `</script>` cannot close the script element.
- An event stops at the nearest block, so it no longer reaches an enclosing block's bindings.
- A `set-value` action without `value` takes the event's value, for example a slider's. With no event value it does nothing; before, it set `undefined`.
- The cloud Worker validates bearers against the canonical AgentKit endpoint, `GET https://agentkit.best/api/agentkit/entitlements`, instead of an unreachable host, so authenticated render, share and export can succeed. It fails closed on a rejected token (401), an inactive account (403), and an upstream error, redirect, timeout or malformed body (502). An active app or kit entitlement grants the `render` and `share` scopes, which stay separate checks.
- Screenshot and PDF export call the Browser Run binding's Quick Actions with the compiled HTML inline and caching off, and `wrangler.jsonc` attaches the `BROWSER` binding.
- Remote MCP bounds its anonymous surface: a JSON-RPC batch carries at most 16 members, never `initialize`, and is refused (400) under protocol revision 2025-06-18 or later, which removed batching. `catalog`, `search-catalog`, `describe`, `recipes`, `recipe` and `themes` stay anonymous but count per client IP (`anon-ip`, 120/min).
- A remote MCP request that presents a rejected bearer answers HTTP 401 with `WWW-Authenticate: Bearer`, whatever the method, instead of a tool error; REST 401s carry the same challenge. A request without a bearer is still served, and `validate`/`render` still answer a tool error with `UNAUTHENTICATED`.
- Cloud rate limits use the Workers Rate Limiting binding, one per route class, instead of KV counters that could fail on rapid writes; a limiter fault refuses the call with `RATE_LIMITED`. An MCP `render` with `share: true` counts against `share` only, as `POST /v1/share` does, and a call refused by authorization consumes nothing.
- The cloud Worker caches entitlements answers in memory under a SHA-256 digest of the bearer (60 s accepted, 10 s rejected), and limits uncached bearer checks per client IP (30/min) before contacting the entitlements endpoint.
- Remote MCP reports a storage or runtime fault as a generic `INTERNAL_ERROR` tool error, and the REST routes answer such a fault with a generic 500, so no internal message reaches a caller.
- Hosted shares and artifacts are served with `content-security-policy: sandbox …; frame-ancestors 'none'`: they run in an opaque origin and cannot be framed.
- The expiry sweep pages through every listed object with the cursor, reads expiry from listing metadata instead of downloading bodies, and deletes in batches; R2 lifecycle rules (`apps/cloud/r2-lifecycle.json`, applied on deploy) delete artifacts after 1 day and shares after the retention period plus a day.
- A remote video `poster` that the network policy blocks now fails `validate` with a `POLICY_VIOLATION` at the block's `poster` path, naming the reason. Before, validate passed and compile failed at `$` with "emitted a remote resource reference". A poster is gated by the `images` capability, an allowed remote poster's origin joins the CSP, and the renderer drops a blocked poster even for an IR that skipped validation.
- Diagram adapter `<style>` elements now receive the page style nonce, so styled adapter SVG renders as drawn instead of in default black. The policy stays nonce-only: inline `style` attributes are removed from adapter output with a warning. Adapter CSS is scoped with `@scope` to its own diagram canvas, so it cannot restyle the page, and it cannot load anything: escapes, character references, `url()` other than a fragment reference such as `url(#grad)`, `image-set()`, every at-rule except `@media`, `@keyframes` and `@supports`, and `@keyframes` that redefine the page's own reject the output to the structured fallback. Comments and `!important` are removed. Adapter markup that writes a `nonce` or any `data-ak-*` attribute, or an `href`, `xlink:href`, `src`, `srcset`, `poster`, `action`, `formaction`, `background`, `data`, `codebase` or `ping` that is not a same-document `#fragment`, or SVG animation whose `attributeName` is one of those, is rejected too, and so is markup that is not a self-contained fragment: a stray or missing end tag, a raw-text element such as `plaintext` or `textarea`, an element that merges into the page document such as `body` or `meta`, an HTML element inside SVG, or a comment. Output from the `ak:diagram` compiler passes these checks. Adapter animation stops under reduced motion, `motion-policy: none` and print. `docs/diagram-adapter.md` lists what adapter CSS may use.
- Checking adapter markup is linear in its size. An unterminated tag repeated to the 256 KB bound took minutes; it now takes milliseconds.
- A long unbroken token, such as a path or an env var list, no longer widens the page on a phone. Key-value values, list items, text and callouts break the token inside their own line, so the reported key-value page no longer scrolls sideways at 375px.
- A `diagram-panel` shows adapter SVG at its natural size. A wide diagram scrolls sideways inside its panel, a named region that scrolls from the keyboard, instead of shrinking its labels until they are unreadable. In print it is scaled to the page width.
- A `diagram-panel` whose adapter rendered no longer shows the structured description beside the drawing. The description stays in the document behind a closed "Text description" disclosure, which opens in print, with or without script.
- A long `terminal` session no longer leaves its last lines blank in a capture. Lines now stagger 80ms apart instead of 340ms, lines past the twelfth share its delay, and the whole session is drawn about 1.4s after it arrives.
- A wide `table` or adapter diagram now shows a soft shade on each edge that has more content beyond it, so a frame that scrolls sideways no longer looks clipped. A frame that fits shows none.
- A `data-table` row that a filter hides stays hidden at phone widths, where rows become cards.
- Blocks inside or after a `visibleWhen` view keep the normal block gap and the section-break gaps.
- A thinned category axis always labels the last category, so a series never reads as ending early.
- Chart ticks finer than 0.01 keep the decimals the step needs instead of all printing the same value, and only floating-point noise is removed before a value is formatted.
- A histogram over huge, close values (such as 1e16 and 1e16 + 4) keeps finite, increasing bin edges: when clean steps cannot separate the values it draws one bin.
- The page outline skips a section behind `visibleWhen`, so it never links to a hidden section.
- Dataset field names `__proto__`, `constructor` and `prototype` are refused at validation, and a `log-viewer` level named like an object property gets the neutral tone.
- `date-input` accepts ISO dates in the years 0001–0099.

## [0.2.0] - 2026-10-05

Every emitted page changes in this release: new styles, embedded fonts, and a
CSP that allows `font-src data:` on pages that carry a face.

### Changed

- Polished the emitted artifacts:
  - Heading sizes now follow the `font-scale` token.
  - Spacing is driven by density, with larger gaps at section breaks.
  - The hero carries an accent eyebrow rule, and the theme toggle is a right-aligned pill.
  - Callouts, badges and tables are tinted, buttons and tabs have hover and press states, and all transitions use the motion tokens.
  - Mobile touch targets are 44px.
- Charts now have clean axis ticks with gridlines, rounded bars centered under their labels, a series palette derived from the theme accent, legends, a donut total, and SVG heights sized to their content (sparkline and progress).
- Elevation shadows are layered. A table title no longer prints twice; its caption is kept for screen readers only.
- Artifacts now emit `og:title`, `og:type`, `og:description` and `twitter:card` from the spec meta.
- The gallery index is now one card per artifact.
- Redesigned the component system in the emitted stylesheet:
  - Top-level sections open on a hairline with a short accent tab, and nested block titles step down a size, so the heading hierarchy reads at a glance.
  - The hero title is larger, and the page carries a faint accent wash at the top.
  - Stats share one framed panel with hairline dividers. Steps use numbered rings on a connector, and timeline dots carry a halo.
  - Callouts and alerts carry a tone glyph instead of a side stripe. Quotes use a hanging quote mark.
  - Tabs are a segmented control, accordion items are separate panels with a plus/minus indicator, and the carousel slide is a framed stage with arrow controls.
  - Tables gain a caption bar, row headers, and a minimum width on small screens so cells scroll instead of breaking word by word. Comparisons, key-value lists, code blocks, badges, key caps, progress bars, sliders, search inputs and dialogs were refined to match.
  - In dark schemes, surfaces get a top-lit sheen, because the fixed elevation shadows are invisible on a dark page.
- Images on a page that allows `images` now add their origin to `img-src` for every image-bearing block. Before, only `image` and `gallery` did; only `video` and `audio` use the `media` capability.
- Feature stylesheets moved to `src/render/feature-styles.ts`; `styles.ts` re-exports them.
- **Embedded fonts (CSP change).** Every preset now leads its display stack with a bundled SIL OFL 1.1 variable face: Geist (blueprint), Fraunces (editorial), Bricolage Grotesque (paper-ink), Inter Tight (swiss-clean), JetBrains Mono (terminal-mono) and Plus Jakarta Sans (warm-signal).
  - The face is inlined as a `data:` WOFF2, so nothing is fetched. The Latin subset is always emitted; the Vietnamese subset only when the page text needs it.
  - Pages that carry a face emit `font-src data:` instead of `font-src 'none'`. Verification fails on any `@font-face` source that is not inlined, and on a CSP that does not match.
  - Artifacts grow by roughly 30–60 kB per page. A custom font stack that names no bundled `AK ` family embeds nothing.
  - The licences ship in `assets/fonts/<family>/OFL.txt` and in the npm package. Each `@font-face` carries a notice comment.
- Blueprint's light scheme is warmer and higher-contrast: a drafting-paper background (`#f4f2ed`), near-black text, and a cobalt accent (`#1d4fd7`).
- Bento tile images now sit as a panel bleeding off the tile edge over an accent-tinted backdrop. Showcase frame images drift with scroll (parallax) instead of settling.
- The browser frame styles moved to the base sheet, so the hero can use them.

### Added

- `ak-render mcp` serves the compiler as an MCP server over stdio, with `catalog`, `describe`, `validate`, `render` and `themes` tools. `render` writes the HTML to the `out` path, which must end in `.html` or `.htm`, and returns only a summary. `themes` returns the presets plus any preset file that failed to load. The server accepts JSON-RPC batches and answers an unknown tool or a null id with a protocol error. No new runtime dependency.
- An `ak-render` agent skill (`skills/ak-render/SKILL.md`), installable with `npx skills add bestagentkits/ak-render`, plus Claude Code and Codex plugin marketplaces that bundle the skill and register the MCP server, pinned to the matching package version.
- Pass `-` as the spec path to compile or validate a spec from standard input. Diagnostics name the source `<stdin>`.
- `llms.txt` (shipped in the package) and `docs/agent-guide.md`: the agent loop, a minimal spec, and the MCP client config.
- `section` gains `surface: plain | inverse`. An inverse section sits on a night band: a dark panel where every colour token takes the theme's dark value, so nested blocks recolour without variants.
- A `cta` block: eyebrow, an oversized gradient title, text, and up to three link actions, on the night band. It is the new `cta` runtime feature.
- `hero` gains optional `src`, `alt`, `address` and `align: start | center`. With `src`, a framed product shot sits below the copy and straightens from a tilt as the page scrolls. `alt` is required when `src` is set.
- The theme toggle reveals the new scheme as a circle growing from the button, through the View Transitions API, when motion is allowed. Otherwise it switches instantly, as before.
- `scripts/capture-demo-media.mjs` records element-level crops at 2x (`crop-chart`, `crop-donut`, `crop-compare`, `crop-timeline`, `crop-diagram`). The showcase bento uses them.
- `pnpm fonts:generate` and `pnpm fonts:check` regenerate and check the embedded font module.
- A page outline ("On this page") with scroll-spy appears when a page has three or more titled top-level sections. It is the new `outline` runtime feature, and sections now carry an `id` of the form `ak-sec-<node id>`.
- A reading-progress rail.
- A colophon footer with a back-to-top link.
- Code blocks have line numbers, a language pill, and a Copy button with a copied state. The `code` block now declares the `copy` runtime feature.
- Charts:
  - Area fills are gradients.
  - Bars and points reveal their values on hover or focus.
  - The cartesian viewBox is 800×300, and on narrow screens the chart scrolls sideways instead of shrinking its text.
- Tables:
  - Numeric columns align right.
  - Diff status, risk levels and review kinds render as toned badges.
  - Diff line counts are signed and colored.
- External links in prose carry a ↗ marker.
- Diagram fallbacks render a simple chain as a flow of node cards joined by labelled arrows, vertical on phones. Other graphs show node cards plus an explicit connection list.
- A signature style layer (`src/render/signature-styles.ts`):
  - a fluid display-size hero title and a staggered hero entrance;
  - balanced headings;
  - drawn link underlines;
  - cards that end in a link become a single lifted target with an arrow CTA;
  - larger stat figures and a subtle top light on primary buttons.
- Bar charts use per-series gradients.
- Eight showcase blocks:
  - `bento`, a mosaic of tiles with sizes, images and display figures;
  - `marquee`, an accessible looping ticker;
  - `terminal`, a typed session with a copy control;
  - `file-tree`, built from flat paths with status;
  - `before-after`, an image slider driven by a native range input, which adds the `before-after` runtime feature;
  - `kpi`, metrics with a delta, a good/bad verdict and a sparkline;
  - `showcase`, copy beside a capture in browser chrome;
  - `checklist`, with a done count and a progress meter.
  Each has its own tree-shaken feature sheet.
- An effects layer (`src/render/effects-styles.ts`):
  - a theme-tinted hero aurora;
  - a word-by-word hero title reveal;
  - a film-grain texture;
  - a pointer spotlight on cards;
  - count-up for numeric stats and KPIs;
  - scroll-linked settling of framed images;
  - a sweep on primary buttons.
  All of it respects reduced motion and print. Count-up keeps the authored value in the DOM and draws the rolling figure on a hidden layer, so screen readers, copy and print always get the real number.
- Real demo media in `fixtures/assets`: screenshots and a 41s screen recording of the compiled gallery, captured by `scripts/capture-demo-media.mjs`.
- A `showcase` landing fixture. The media fixture plays the local recording, shows the real screenshots, and compares light and dark. The gallery index opens with a marquee and a showcase of the landing page.

### Fixed

- A non-colour token set under a theme's `tokens` (a font stack, spacing, or motion value) now applies to the dark scheme too. Before, dark mode fell back to the parent preset's value.
- `motion-policy: none` now stops every animation, not only the token-driven durations: the aurora, marquee, caret, word reveal, scroll-linked reveals, count-up, the primary-button sweep and the theme-toggle transition. The zeroed duration now also wins over the dark scheme, which used to restore it under reduced motion. The reading-progress rail still follows the scroll position, since it moves only when the reader scrolls. The page renders as it does under reduced motion, and the root carries `data-motion="none"`.
- `loadTheme` reports a non-object `tokens` or `dark` value as a `POLICY_VIOLATION` render error instead of throwing a `TypeError`.
- File trees order names by code point, so the order no longer depends on the runtime's collation.
- A blocked remote image keeps its alt text, and every blocked image, video, audio or embed names the real reason: the network is denied, the capability is not allowed, or the host is not on the provider allowlist. Before, the note always said the network was denied.
- A `bento` tile with `src` now requires `alt`; an explicit `alt: ""` marks a decorative image.
- The terminal's caption is a direct child of its figure, and the figure is named by the title alone.
- Checklist, browser-frame (hero shot and showcase) and bento image styles moved out of the base stylesheet into feature sheets, so pages without those blocks no longer carry them. `checklist` and `frame` are new runtime features.
- The night band now uses the same tint, focus ring and sheen as dark mode; it had drifted to stronger values.
- Font verification checks every source of every `@font-face`, and rejects `local()`, instead of only the first `url()`.
- The theme toggle names the scheme it switches to from the first paint, and follows a system scheme change while the page is open. Before, it read "Dark" on a page the system had already put in dark mode.
- A `split`, `grid` or `comparison` column no longer grows past a phone screen when a child holds a long code line; the line scrolls inside its frame.
- `ak-render <command> --help` prints that command's usage instead of trying to read a file named `--help`; `ak-render page.yaml --help` prints the compile usage instead of compiling.
- `--out` creates missing folders, and a file that cannot be written exits `2` with a one-line reason instead of a stack trace and exit `1`, which agents read as "fix the spec".
- `img-src` and `media-src` include `'self'`, so a page's relative assets load when it is served over HTTP(S) instead of opened from disk. Remote URLs are still gated by the network policy.

## [0.1.1-next.1] - 2026-09-22

Prerelease published to exercise the trusted-publishing release path end to end:
the tag run publishes over GitHub OIDC with provenance and no stored token. No
functional changes; the compiler behaves as `0.1.0`.

## [0.1.0] - 2026-09-22

First public release, published to npm as `@bestagentkits/render`.

### Added

- Repository baseline for the public AK Render package: MIT license,
  contribution guide, security policy, release policy, and CI covering lint,
  typecheck, unit tests, browser tests, build, and package smoke.
- TypeScript ESM package skeleton targeting Node >= 20.11, with a library entry
  point, an `ak-render` CLI bin, and a `pack`/install smoke test that exercises
  both surfaces from a throwaway consumer project.
- Architecture decision record
  ([ADR 0001](./docs/adr/0001-page-spec-compiler-boundary.md)) fixing the Page
  Spec versus internal IR split, catalog/registry separation, trusted
  interaction runtime, theme trust model, local/cloud boundary, and the
  optional AgentKit adapter model.
- Fixture corpus representing the plan, explain, recap, diff, dashboard, media,
  and interactive page classes.
- Reproducible baseline measurement of the legacy HTML presentation guidance
  currently carried in agent model context, with captured results under
  [docs/artifacts/](./docs/artifacts/).
