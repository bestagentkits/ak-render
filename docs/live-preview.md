# Live preview sessions

A live preview gives the person watching an agent a URL **before** the page is
finished, then fills it with real, validated blocks as the agent commits them.
The finished page is still the ordinary compiled artifact: deterministic,
standalone and offline. Live infrastructure never reaches it.

This document is the session contract (#102) that the skeleton, reconciliation,
media and verification work (#103–#106, epic #101) builds on. The executable
owners are [`src/live/`](../src/live/) (the transport-neutral core, Worker-safe),
[`src/mcp/mcp-live-tool.ts`](../src/mcp/mcp-live-tool.ts) (the tool contract),
and, for the hosted surface,
[`apps/cloud/src/live-routes.ts`](../apps/cloud/src/live-routes.ts) and
[`apps/cloud/src/live-session-object.ts`](../apps/cloud/src/live-session-object.ts).

## When live exists at all

Live is **opt-in to the workflow, opt-out inside it**:

- `ak-render <spec>`, the compiler, the library and the default
  `ak-render mcp` never create a session, never open a listener and never touch
  the network. The default MCP tool list does not even contain `live`.
- A workflow becomes live-capable only when the caller chooses it: the local
  `ak-render mcp --live` server, or the hosted `/v1/live` routes with an
  AgentKit bearer.
- Inside a live-capable workflow, live preview and preview motion both default
  **on**. Either can be turned off with one argument.

## Session lifecycle

| Call | What it does |
| --- | --- |
| `start { title?, theme?, visibility?, live?, motion?, idempotencyKey? }` | Returns `sessionId`, `previewUrl`, `revision: 0`, `expiresAt`, `status`, `motion` at once, after the preview shell is routable and before any block exists. The same key from the same owner returns the same active session (`replayed: true`). The key reused with other options (`title`, `theme`, `visibility`, `live`, `motion`) is `LIVE_CONFLICT`; a key whose session is no longer `active` (disabled, finishing, completed, cancelled, expired) is `LIVE_CLOSED` and hands out no preview URL. |
| `update { sessionId, baseRevision, ops, idempotencyKey, media? }` | Applies RFC 6902 ops (`/blocks/@<id>` pointers, through `patch()`) to the current revision only. The patched spec must validate **and** compile before anything commits; then the revision goes up by one and the commit's events are appended in order. A retry with the same key returns the first outcome; the key reused for different ops is `LIVE_CONFLICT`. `media` reports the lifecycle of image, video and audio files (see [Media lifecycle](#media-lifecycle)); `ops: []` with `media` alone commits no revision. |
| `snapshot { sessionId, revision? }` | The writer's view of the current revision, including the spec. Only the current revision is kept. |
| `finish { sessionId }` | Compiles the last revision (exactly `compile(spec)`), stores it, **reads it back and compares bytes**, then marks the session `completed` and returns a receipt. A failed store or readback is `LIVE_STORE_FAILED`; the session stays open for a retry. A replay returns the first receipt. |
| `cancel { sessionId }` | Terminal. Viewer access is revoked and open streams close. |
| `disable { sessionId }` | Stops live publication: viewer access is revoked for good, updates are refused, but `finish` still produces an ordinary final page. Finishing a disabled session never reopens it to viewers, whatever token they hold. |

Statuses: `active`, `finalizing`, `completed`, `failed` (reserved), `cancelled`,
`disabled`, `expired`. A session expires `LIVE_LIMITS.ttlSeconds` after start.

Refusals share one shape, `{ ok: false, code, message, revision?, diagnostics?,
retryAfterMs? }`, with codes `LIVE_BAD_REQUEST` (400), `LIVE_NOT_FOUND` (404),
`LIVE_CONFLICT` (409, carries the current `revision` to rebase on),
`LIVE_CLOSED` (409), `LIVE_REJECTED` (422, carries diagnostics),
`LIVE_RATE_LIMITED` / `LIVE_LIMIT` (429), `LIVE_STORE_FAILED` (502) and
`LIVE_UNAVAILABLE` (503).

Revision 0 is an empty draft (`blocks: []`), which is not a valid spec, so the
first update must add at least one block. Give blocks ids: events key blocks by
`id`, or by `#<index>` when there is none, so an id-less block that moves reads
as a replacement.

## Events

Each event is `{ schema: "ak-render.live-event/v1", seq, type, revision, at,
… }`. `seq` rises by one per event across the session; `revision` is the spec
revision the event describes. Payloads carry ids, types, positions, hashes and
states, **never** a spec or HTML body.

| Type | Fields | When |
| --- | --- | --- |
| `session.started` | | once, at start |
| `layout.planned` | `outline: [{ key, type }]` | at start (empty), and whenever a commit changes the outline or the page frame (title, theme, policy) |
| `block.committed` | `key`, `blockType`, `index`, `specHash` | a new top-level block |
| `block.replaced` | `key`, `blockType`, `index`, `specHash` | a block's content changed |
| `block.removed` | `key`, `specHash` | a block left the outline |
| `media.status` | `key`, `media: pending\|processing\|ready\|failed\|blocked`, `stage?`, `reason?`, `width?`, `height?` | the writer reported a new media state with `update.media` (a repeated identical report adds none) |
| `session.finalizing` | `specHash` | `finish` began |
| `session.completed` | `hash` | the final page was stored and read back |
| `session.failed` | `reason` | storing the final page failed; the session is open again |
| `session.cancelled` | `reason: cancelled\|disabled\|expired` | live access ended |

Within one commit the order is `layout.planned`, removals, then commits and
replacements in outline order.

## Viewer transport

The preview URL is `<origin>/v1/live/<sessionId>#t=<viewer token>`. A browser
never sends a fragment, so opening the link sends no token. The shell reads the
token, removes it from the address bar, and exchanges it once: `POST
/v1/live/:id/access` with the token in the `x-live-viewer` header. The answer
sets a cookie `ak_live_viewer` that is `HttpOnly`, `SameSite=Strict`,
`Path=/v1/live/<sessionId>`, `Max-Age` up to the session's expiry, and
`Secure` on https. Every later request (event stream, snapshot, frames) carries
only that cookie, so no request URL, server log or `Referer` holds the token. A
reload keeps working on the cookie.

The data routes read the token from the cookie or, for a non-browser client,
the `x-live-viewer` header; a `?t=` query parameter is never accepted.

| Route | |
| --- | --- |
| `GET /v1/live/:id` | The preview shell. Static, holds no session data. |
| `POST /v1/live/:id/access` | Exchanges the token in `x-live-viewer` for the cookie (204). A custom header cannot be sent cross-origin without a CORS preflight, which these routes never grant, so only the shell's own origin can make the exchange. |
| `GET /v1/live/:id/events` | Server-Sent Events. `Last-Event-ID` (or `cursor`) resumes after that `seq`; when the buffer (`LIVE_LIMITS.eventBuffer` events) no longer holds the gap, or after a restart, the stream sends one `snapshot` frame with the current revision instead and continues from there. A `: ping` comment every 15 s keeps proxies open. `HEAD` answers the same status without opening a stream. |
| `GET /v1/live/:id/snapshot` | Current revision metadata for a viewer, with the media state per key and, on a surface that serves local files, the frame's asset key: never the spec. |
| `GET /v1/live/:id/frame[?still=1]` | The compiled page of the current revision, served with `sandbox allow-scripts …` (an opaque origin) and `frame-ancestors 'self'`. `still=1` is the motion-off variant. The shell itself asks for `live=1` frames (see [Live reveal motion](#live-reveal-motion) and [In-place updates](#in-place-updates)). |
| `GET /v1/live/:id/m/:assetKey/frame` | The same frame, loaded under the asset base so the page's relative image and media paths resolve to the route below. Needs the viewer cookie like `/frame`. Local surface only. |
| `GET /v1/live/:id/m/:assetKey/<path>` | One local file the current revision references (see [Media lifecycle](#media-lifecycle)). Authorized by the asset key alone, because the sandboxed frame cannot send the cookie. Local surface only. |
| `GET /v1/live/:id/patch` | The same live frame as reconcilable JSON parts (`ak-render.live-patch/v1`): block order, hashes, lifecycles, the markup of blocks the viewer does not already hold, the page title, the icon sprite, the outline and the asset manifest. Never the spec. See [In-place updates](#in-place-updates). |

The viewer token (`lv1.<epoch>.<exp>.<hmac>`) is scoped to one session, expires
with it, and names the session's viewer epoch; `cancel`, `disable` and expiry
bump the epoch, so every older token stops working and open streams close. It is
never a writer credential, and the writer's bearer never reaches the shell. The
same 404 answers a bad, expired or revoked token and an unknown session.

Who can read the token: the shell's script, between loading and the exchange
(it drops the value after). The compiled page cannot: it runs in a sandboxed
frame with an opaque origin, so it can read neither the shell, nor
`document.cookie`, nor the cookie through a request (an opaque origin is
cross-site, so a `SameSite=Strict` cookie is never sent for it), and its own
URL holds no token. Limits: a browser that refuses cookies for the origin
cannot use the preview (the shell says so; there is no URL fallback, on
purpose). On the local surface, cookies are not isolated by port, so another
service on `127.0.0.1` would receive the cookie only if the browser requested
that exact random session path from it.

**Reconnecting.** A dropped connection reconnects by itself and resumes from
`Last-Event-ID`. A refused stream is different: a browser closes an
`EventSource` for good on any answer but a 200 `text/event-stream` and does not
say which. The shell then asks once with a `HEAD` on the stream, which answers
the same status without opening a stream or holding a viewer slot (a `429` is
read once more with a `GET`, which at a limit is refused without opening one,
to tell the viewer cap from a rate limit). Only a 404 ends the preview
("Preview unavailable"). A `429 LIVE_LIMIT` (the session already has
`LIVE_LIMITS.streamsPerSession` viewers) shows "Too many viewers"; any other
429, a server error, a proxy that answers with something other than an event
stream, or no network shows "Reconnecting". Each is said once, not on every
try. Both retry with an exponential backoff from 1 s to 30 s, jittered so the
viewers of one session spread out and never shorter than `retry-after`. A
stream that never opened keeps backing off even when the probe passes, so a
proxy that breaks only the stream cannot cause a reconnect storm. The reopened
stream resumes after the last event the viewer saw (`?cursor=`), so nothing,
media reports included, is replayed or announced twice. A paused viewer stays
"Paused" once its stream recovers. The token exchange retries the same way,
keeping the token in memory until it succeeds or gets a 404. Locally, each open preview holds one of the browser's six HTTP/1.1
connections to `127.0.0.1`, so more than about five preview tabs of one
browser profile on the same local server wait for each other. Over HTTP/2,
which Cloudflare offers browsers by default, the streams share one connection.

The shell's own CSP is `default-src 'none'` with a per-response nonce for its
script and style, `connect-src 'self'` and `frame-src 'self'`. The final offline
HTML keeps its own `connect-src 'none'` CSP untouched: the shell never injects
into it.

## Opt-outs and precedence

Two independent switches, each a boolean:

- `live`: whether a session exists. `live: false` returns `{ live: false,
  source, next }`: no session, no stream, no Durable Object, no URL. The caller
  continues with `render` or `publish`.
- `motion`: whether the preview animates. `motion: false` makes every frame
  the motion-off variant (theme `motion-policy: none`). It never changes the
  final page, whose motion is the spec's own theme decision.

Effective value = product default (on) AND saved preference AND request AND
policy, so:

1. **Policy wins over everything.** A denied network turns `live` off; the
   reader's reduced-motion setting turns preview motion off. No preference or
   request turns either back on.
2. **Any opt-out wins over any opt-in.** A saved `live: false` is not
   overridden by a request's `live: true`; a request's `false` overrides a
   saved `true`. Opting out never needs an account.
3. Otherwise the default (on) applies. `source` in a declined start names the
   input that said no: `policy`, `request` or `saved`.

`resolveLivePreferences()` implements this and is exported from the package.

Saved preferences exist only where a preference store does: the hosted
`GET`/`PUT /v1/live/preferences` (a merge: an omitted field keeps its value,
`null` clears it). The local server has no account and no store, so only
per-session options apply there.

In the preview, each viewer has **Pause updates** (keeps the stream and the
agent running, stops applying revisions; **Resume** loads the latest revision)
and **Disable animations** (loads the motion-off variant). Both are per viewer
and never reach the writer. The shell's own waiting skeleton shimmers at most
three times, then rests, and follows `prefers-reduced-motion` and that toggle.

## Live reveal motion

Motion in the preview is **on by default and opt-out**: the viewer's
**Disable animations**, a session started with `motion: false`, the reader's
`prefers-reduced-motion: reduce` and the theme's `motion-policy: reduced|none`
each turn it off, and with it off the same content appears at once. No spec
field, tool argument or token chooses or tunes it: the compiler derives it
from each top-level block's type, so an agent's specs and calls are unchanged.

What a viewer sees, in order:

1. **Before the first frame**: the shell's waiting state. Once a
   `layout.planned` outline arrives it shows one semantic skeleton per planned
   block (heading, text, card, list, chart, table, media, video or a neutral
   panel), sized by kind; nothing that looks like data.
2. **A new block** (`block.committed` since this viewer's last frame): the
   skeleton of its kind is drawn over the block's own laid-out box, so nothing
   reflows; the content then fades in as the skeleton fades out.
3. **One-shot accents**, by kind: a frame trace around cards, charts, tables
   and media; chart lines, sparklines and diagram relationships draw while
   bars, areas and points fade in (axes, labels and values stay in place);
   rows and list items stagger; figures settle upward. The text is always the
   final value, so assistive technology never reads an intermediate number.
4. **A replaced block** (`block.replaced`) replays its accents only; blocks the
   viewer already has hold still, and their own page entrances do not replay.
5. **Replay reveal** appears once the session is `completed`. It replays the
   reveal of the finished page, says so ("Replay", and an announcement that
   nothing new is being built), and never claims ongoing agent work.

Each frame is the compiled page with a choreography the compiler adds only for
the preview: the shell asks for `frame?live=1&enter=<keys>&change=<keys>`
(`&replay=1` for the replay), the server keeps only keys in the current
outline (at most 32 per list), and a frame without `live=1` is still exactly
`compile(spec)`. One orchestrator per frame plays blocks in the first viewport
first, at most three at once and eight per frame; a fresh block further down
plays its accents when the reader scrolls to it. Nothing scrolls, takes focus
or loops; hiding the page, printing or turning on reduced motion settles every
effect at once. Without JavaScript, in print and in a screenshot the frame is
the whole page. The shell waits for a commit's events (40 ms) before loading
its frame, then swaps frames without a crossfade, because the held blocks are
identical. Each revision is announced with the count of blocks added and
updated, so no information is carried only by motion. Since #104 only the first
revision, and revisions that need new assets, load a frame; the others are
reconciled inside the open frame and play the same choreography there.

The presets, their bounds and the type-to-kind map live in
[`src/motion/live-motion.ts`](../src/motion/live-motion.ts), the orchestrator in
[`src/motion/live-motion-runtime.ts`](../src/motion/live-motion-runtime.ts);
[motion recipes](./motion.md#live-preview-motion) explains how they reuse the
recipe machinery. Measured in `tests/browser/live-motion.spec.ts` (local
Chromium, see the PR for values): cumulative layout shift stays under the 0.1
test goal; the frame-gap p95 is recorded, not gated.

## In-place updates

The preview keeps one frame open and reconciles each revision inside it
([`src/render/live-frame.ts`](../src/render/live-frame.ts),
[`src/render/live-reconcile-runtime.ts`](../src/render/live-reconcile-runtime.ts),
[`src/live/live-reconcile.ts`](../src/live/live-reconcile.ts)). Every revision is
still a whole, validated compile: the server compiles the live frame of the
current revision exactly as for `frame?live=1` and cuts it into parts; nothing
is compiled per block, and no markup, style or script ever comes from the agent
unchecked.

1. **Parts.** Each top-level block of a live frame carries its key (author `id`
   or `#<index>`, as events name it), a hash of its compiled markup (independent
   of its live marks) and a lifecycle. The page title fallback, the icon sprite
   and the outline are separate regions. Everything else (head, CSP, stylesheet
   with its font subsets and feature sheets, runtime, theme attributes) hashes
   into the frame's **manifest**, recorded on its root element. A live frame
   carries what a later revision can come to need without loading anything else
   (the sheets of long figures and attributions, code and its highlighting,
   tables, hero text and the slim drawing of a chart moved into a column, the
   copy button of a code panel and the announcer region), so the first such
   block patches in place.
2. **Fetch.** After a commit's events, the shell asks `GET …/patch` with the
   viewer's marks and the hashes its frame already holds (`have`, at most 256);
   the answer carries markup only for blocks it does not hold.
3. **Decide.** The shell loads a whole frame instead when the manifest differs
   (a new feature, font subset, runtime module, CSP allowance, theme or page
   frame), when an added, changed or removed block has the `remount`
   lifecycle, or when the frame refuses or does not answer within 4 s.
4. **Apply.** The shell posts the parts to the sandboxed frame. The frame takes
   messages only from its parent and only with its own manifest, parses every
   new block before touching the page, then removes, replaces, inserts and
   reorders in one task, swaps the title, sprite and outline, and only then mounts
   widgets, syncs bindings, keeps the reader's place and hands new and changed
   blocks to the live choreography. It answers `applied` with its new holdings.
5. **Order.** The shell applies one revision at a time and always the latest:
   a patch for a revision at or below the one shown is ignored, a skipped
   revision needs nothing (the parts are a full snapshot of the block list),
   and a repeated event changes nothing.

| Lifecycle | Widgets | In place |
| --- | --- | --- |
| `static` | text, charts, tables, media, code, diagrams, dialogs, copy, theme, bindings, `visibleWhen`, accordions, every CSS-only block | markup swapped |
| `mount` | tabs, carousel, slider, search filter, before/after, every 3D scene | new subtree wired with the page's own wiring scoped to it; a removed 3D scene releases its listeners, observers and WebGL context (`akRender3d.unmountDetached()`) |
| `remount` | data table, review, controls, filter bar, lightbox, diagram viewer, lifecycle motion recipes (`tabs-slide`, `fade-swap`, `dialog-pop`, diagram recipes) | whole frame (they hold page-wide observers or references into other blocks) |

Core features are classified in `CORE_LIFECYCLES` (`src/render/live-frame.ts`),
a record over every core feature, so a new one does not compile until it is
classified; registry features are classified by their script.
`tests/unit/live-reconcile.test.ts` fails when a scripted feature is not
classified, or when a core feature whose `wire*()` call `buildRuntime` emits is
`static` (except the page-level outline and diagram print wiring).

**What the reader keeps.** The first block in view stays at the same height
(updates above it never push the page), and nothing scrolls to new content.
In a replaced block, focus returns to the same control with the caret and
selection where the reader left them, a field the reader edited keeps the reader's value (a new revision never overwrites it), open
disclosures stay open, the selected tab and slide stay selected, and a playing
or started video or audio element whose source is unchanged is kept, so
playback continues. When a whole frame loads, the shell first asks the open
frame for the reader's view (first block in view and its offset, focus and
caret, edited fields, the search last typed in per list, and per block its open
disclosures, selected tabs and shown slides), shows the new frame only once it
has restored that view (or after 400 ms), and swaps without a flash; when the
reader was in the old frame, the shell focuses the new one first, because a
sandboxed frame may not take focus by itself. The next revision patches against
the new frame either way. A carried or restored field value reaches what reads
it (slider output, before/after split, search and table filters, controls and
filter bars, state bindings) through their own sync code, not through DOM
events. A widget that listens to its own field (a 3D scene's time step,
scrubber, cut or shader dial, a review answer or note, a diagram search) gets
a non-bubbling `ak:sync` event on that field, which only the widget's own
listener handles and which runs no author action; a scene that remounts in a
patch first takes the carried value back from its defaults. Of the author's
bindings only those that derive from the value
(`set-value`, `filter`) run again, never one that acts (`next`, `previous`,
`toggle`, `open-url`, `copy`, `download`, `theme`) or that the carried view
already holds (`select-tab`, `expand`, `collapse`), so a revision changes no
state the reader did not. A search in an untouched block filters a list that a
revision replaced or inserted; when several searches filter one list, the one
the reader typed in last decides.

**Motion.** Updated blocks play the same choreography as in a loaded frame,
and a changed figure counts from its old value to its new one (`value-tween`,
[motion](./motion.md#live-preview-motion)); with motion off the update simply
appears.

**Security.** The frame is unchanged in kind: sandboxed, opaque origin, its own
nonce CSP with the page's `connect-src`. It makes no request for an update:
the parts reach it by `postMessage` from the trusted shell, which fetched them
with its cookie. Markup inserted through a template never runs a script, and
the page CSP still refuses inline handlers and style attributes; the diagram
adapter's nonce'd styles apply only because an equal manifest means an equal
style nonce.

**Measured** (`tests/browser/live-reconcile.spec.ts`, local headless Chromium on
a shared 4-core host; measurements, not claims about other environments): on a
70-block page with 6 charts and a 200-row table, commit-to-applied took a p50 of
118 to 136 ms and at most 142 ms over 10 in-place updates (40 ms of it is the
shell's wait for a commit's events, most of the rest the server compile), while
loading a whole frame of the same page took 159 to 383 ms. A whole frame is not
much slower on a fast local link; what the in-place path buys is that nothing is
reset: scroll position, focus, edits, widget state and playback survive, and the
frame makes no request.

## Media lifecycle

Images, videos and audio are first-class in the preview (#105). The asset
reference always lives in the Page Spec, where validation, `policy.network`,
the provider allowlist and the page CSP gate it as usual
([media policy](./media-policy.md)). A media report is metadata only and never
carries a URL, a path, a token or a percentage.

`update.media` is a list of reports, at most `LIVE_LIMITS.mediaPerUpdate`:

| Field | |
| --- | --- |
| `key` | A block with at least one image, video or audio reference, or one containing such a block: its author `id` at any depth, or `#<index>` for a top-level block without one. Any other key is `LIVE_BAD_REQUEST`. |
| `state` | `pending` (declared; the file is not there yet, and nothing is claimed about any job), `processing` (a real media job is working on it), `ready` (the file the spec names is there now), `failed` or `blocked`. |
| `stage` | Only with `processing`, and only when the pipeline names one: `generating`, `uploading`, `probing`, `transcoding`, `thumbnailing`. |
| `reason` | Only with `failed` or `blocked`: `timeout`, `unavailable`, `unsupported`, `too-large`, `policy`, `cancelled`, `error`. |
| `width`, `height` | Together, the declared intrinsic size, so the preview reserves the final box before the file exists. |

The session keeps the last state per key (pruned when the block leaves the
page) and puts it in the viewer snapshot, so a reconnect shows the truth. An
agent's typical flow: commit the block with the path its file will have and
`{ state: 'pending', width, height }`, optionally report `processing` stages,
write the file, then send `{ ops: [], media: [{ key, state: 'ready' }] }`.

What a viewer sees, per element ([`src/render/live-media-runtime.ts`](../src/render/live-media-runtime.ts)):

- **Pending, processing, failed, blocked**: the element keeps its box (the
  declared size, else its own laid-out box, else 3:2 for an image block and
  16:9 for a video) and a panel shares that box. The panel names the image's
  alt text or the video's description, says the state in words ("Waiting for
  this image", "Transcoding", "Not available: the job timed out", "Blocked:
  ..."), and shows a video's own poster when it has one. Over a poster the
  words sit on a dark plate in both colour schemes (a poster is a photograph,
  not a theme surface); in a box narrower than 48rem they move to a strip
  below the poster, so they never cover its centre. A broken poster is
  dropped, never drawn as a broken image. No thumbnail is invented.
- **Loading**: the element keeps its reserved box with a quiet fill; once
  decoded it fades in (motion permitting) or simply appears. There is no
  blur-up, because the spec has no genuine preview thumbnail to blur from.
- **Could not load**: the browser's own failure (missing file, network error)
  shows the same panel with **Try again**, which only asks for the same
  reference again. The button is named with the media it retries ("Try again
  Weekly revenue chart") and described by the failure; after a press, focus
  stays on the panel, or on the element once it loads. `ready` after a
  `pending` asks again too.
- **Video and audio** never play by themselves: live frames start them with
  `preload="none"`, move to `metadata` once the block is not waiting (never
  under a data-saver preference), and only the reader's own action plays.
  A report never hides or reloads an element that is playing, and an in-place
  update keeps a started element whose source is unchanged.

Updates arrive in place: the shell posts the media states to the open frame
(`{ type: 'media', states }`) on every report, after every patch and on every
frame load, so nothing reloads. The shell announces a report by the block's
alt text or description, which the frame sends with its `ready` message, never
by the block's internal key. **Pause updates** holds them like any other
revision. Reduced motion and **Disable animations** remove the fade only;
print keeps the panels (they are honest content) without the button; without
JavaScript the frame is the compiled page.

**Local files.** The local server serves a session's local image, video and
audio files to its own frames from the MCP server's working directory, so a
page that references `assets/shot.png` shows it in the preview. Only paths the
current revision references are served, only from a closed list of types whose
first bytes must match the extension (an SVG served as `.png` is refused), up to
`LIVE_LIMITS.assetImageBytes` / `assetMediaBytes`, with single-range support for
seeking, `no-store`, `nosniff` and a sandboxing CSP so an SVG opened on its own
runs no script. Paths are confined like the missing-asset check: no absolute
path, no `..`, no symlink out of the directory. The asset key is an HMAC of the
session and its viewer epoch, so `disable`, `cancel` and expiry revoke it with
the viewer token. Nothing is uploaded, copied or inlined, and the final page
keeps its relative paths. A hosted preview serves files only when the
deployment opts in to [hosted media](#hosted-media) and the writer uploaded
them; otherwise it names no asset base, shows a local reference in its failed
state, and remote references load under the page's own policy.

**Measured** (`tests/browser/live-media.spec.ts`, local headless Chromium on a
shared 4-core host; measurements, not claims about other environments): a
`ready` report to a decoded, visible 1000×533 local image took 18 to 33 ms in
the frame (8 runs; the report itself is in-process), with a layout shift of 0
because the size was declared; for a 1.5 GB video the server read 0.4 to
6.9 MB of the file (8 runs, socket buffers included) before the reader pressed
play. A request the browser aborts (a seek, or a stop after the metadata)
cancels its file read at once, and so do `cancel`, `disable`, expiry and closing
the server: no file stays open behind a paused stream
(`tests/unit/live-media-streams.test.ts` counts the open descriptors).

## Privacy and sharing

- A live preview is always private: `visibility` accepts only `private`, and a
  live link cannot be turned into a public share. Share the finished page
  through `publish`/`share` instead.
- Sessions are owner-bound. A session another owner holds answers exactly like
  a missing one. There is no listing route.
- No event, log line or failure carries a spec, a page, a token or a bearer.

## Local surface

`ak-render mcp --live [--port <n>]` adds one tool, `live`, with an `action`
argument (`start`, `update`, `snapshot`, `finish`, `cancel`, `disable`) and a
one-line instruction. The loopback viewer server starts on the first
`live start` (not on `live: false`), binds `127.0.0.1` only, answers only a
`Host` of that address (DNS rebinding), serves only the GET viewer routes
(including the page's referenced local media files from the working
directory) and the `POST …/access` token exchange, makes no outbound request,
and dies with the MCP process. Writes go through the
in-process registry, never over HTTP. `finish` with `out` writes the page and
reads it back. The viewer signing key is per process, so links end with it.

Local limits per owner: `LIVE_LIMITS.sessionsPerOwner` open sessions,
`startsPerWindow` starts and `updatesPerWindow` updates per
`windowSeconds`, `streamsPerSession` viewers per session.

## Hosted surface

The Worker answers `/v1/live/*` only when both the `LIVE_SESSIONS` Durable
Object binding and the `LIVE_SIGNING_KEY` secret (32+ characters) are set;
otherwise every route answers `LIVE_UNAVAILABLE` and no URL is handed out.

| Route | Auth | Limit |
| --- | --- | --- |
| `POST /v1/live` | bearer, `render` scope | `render` per subject |
| `GET`/`PUT /v1/live/preferences` | bearer, `render` | `validate` |
| `POST /v1/live/:id/update`, `cancel`, `disable`; `GET …/snapshot` with a bearer | bearer, `render`, owner only | `validate` |
| `POST /v1/live/:id/finish` | bearer, `render`, owner only | `render` |
| `GET /v1/live/:id`, `…/events`, `…/frame`, `…/patch`, `…/snapshot` without a bearer; `POST …/access` | viewer token (cookie or `x-live-viewer`) | `anon-ip` per client IP |
| `PUT /v1/live/:id/media/<path>`, `GET …/m/<assetKey>/<path>` | see [hosted media](#hosted-media) (opt-in) | `render` / `anon-ip` under its own `live-media:<ip>` key |

One `LiveSessionObject` per session owns ordering and fan-out. An idempotent
start lands on the same object from any Worker instance, because its id is an
HMAC of the subject and key. The object persists the session state (spec,
revision, status, viewer epoch, remembered update keys) and the receipt; the
event buffer is memory only, so after an eviction a viewer resumes from a
snapshot frame. Its alarm expires the session on time and deletes its storage
after a grace period. `finish` stores the page as a private one-hour artifact
in R2 through the same path as `render` and reads it back before the receipt
names it.

Each owner holds at most `LIVE_LIMITS.sessionsPerOwner` open sessions, as on
the local surface. Because each session is its own object, one more Durable
Object per owner (`LiveOwnerObject`, binding `LIVE_OWNERS`, named by a digest
of the subject) counts them: a new session takes a slot before it is created,
and one start above the cap answers `LIVE_LIMIT` (429) with no session and no
URL. The counter handles one request at a time, so two concurrent starts never
both take the last slot. A slot comes back when its session completes, is
cancelled, is disabled or expires; the counter also drops a slot at its
session's expiry on its own, so a lost release holds it no longer than the TTL.
If the counter cannot answer, the start is refused (`LIVE_UNAVAILABLE`) rather
than allowed past an unknown count.

### Hosted media

Hosted media stays opt-in (#304). Production and staging each bind
`LIVE_MEDIA` to a dedicated private R2 bucket. The writer explicitly uploads
the files a session needs. A deployment without this binding has no upload
route or asset base and serves no files. The final page is still exactly
`compile(spec)` with its original relative paths.

| Route | Auth | Limit |
| --- | --- | --- |
| `PUT /v1/live/:id/media/<path>` | bearer, `render`, owner only; `content-length` required | `render` per subject, one upload at a time per session, and at most `HOSTED_MEDIA_LIMITS.ownerUploadBytes` (64 MiB) of declared bodies in flight per owner across its sessions |
| `GET /v1/live/:id/m/<assetKey>/<path>` | the asset key (the frame cannot send the cookie) | `anon-ip` per client IP, counted under `live-media:<ip>`, apart from the `live:<ip>` count of the shell, stream, frame and snapshot |

An agent's flow on the hosted surface: commit the block with the path its file
will have and `{ state: 'pending', width, height }`, `PUT` the file to
`/v1/live/:id/media/<that path>`, then report `{ key, state: 'ready' }`. The
answer names the stored type and the probed `width`/`height` or `durationMs`.

An upload is refused unless all of these hold
([`apps/cloud/src/live-media-store.ts`](../apps/cloud/src/live-media-store.ts),
[`live-media-probe.ts`](../apps/cloud/src/live-media-probe.ts)):

- the caller owns the session (another subject gets the same 404 as a missing
  session), and the session is `active`;
- the current revision references the path (`localMediaPaths()`), so nothing
  unreferenced is stored, and the path is a plain relative path;
- the extension is one the adapter can probe (PNG, JPEG, GIF, WebP, AVIF, SVG,
  MP4, M4V, MOV, M4A, WAV, WebM, OGV, OGG, OGA, Opus, MP3), and the first bytes match it (an SVG named `.png`
  gets 415);
- the probe reads the pixel size (images) or the duration (video and audio)
  from the file's structure, within the budgets: 16 MiB per image, 32 MiB per
  video or audio file, 16,384 pixels a side and 40 megapixels per image, 8,192
  pixels a side and 10 minutes per video, and 32 files and 128 MiB per session.
  A header the probe cannot read is a refusal (415), never stored on trust.
  The probe walks the container instead of trusting one field: an AVIF's size
  is read only from `meta/iprp/ipco/ispe` (the largest, for a grid), and a
  file with more than one `meta`, `iprp` or `ipco` is a refusal; an MP4,
  M4V, MOV or M4A must not exceed the budgets by any of its claims (the
  longest of the movie and each track's media duration, the largest of each
  track's presentation size and each video sample entry's coded size), a
  duration of zero is a refusal, and a fragmented file (`moov/mvex` or a
  top-level `moof`) is not taken yet, because its play time lives in
  fragments the probe does not read; a WAV's duration is the audio bytes it
  actually holds over `sampleRate × blockAlign`, and a byte rate that
  disagrees, or a second `fmt ` chunk, is a refusal. These are still the
  sizes and durations the file declares, not decoded frames.
  WebM, Ogg and MP3 (#334) are read by container header probes
  ([`live-media-av-probe.ts`](../apps/cloud/src/live-media-av-probe.ts)) that
  also keep the longest claim: a WebM's duration is the larger of
  `Info/Duration` and the start of its last block (so a MediaRecorder file
  without `Duration` is measured, and one whose `Duration` understates its
  clusters is overruled), its picture size the largest video track's
  `PixelWidth`/`PixelHeight`; an Ogg's duration is the longest of its streams'
  last granule positions (Vorbis over its sample rate, Opus at 48 kHz less
  pre-skip, Theora frames over its frame rate), and a stream of any other
  codec, a broken page or a page of an undeclared stream is a refusal; an
  MP3's duration is the larger of every frame header walked (after ID3v2
  tags, up to a trailing ID3v1 or APE tag, over at most 64 KiB of junk) and a
  Xing/Info or VBRI frame count. Each probe counts the headers it reads and
  refuses a file that needs more than `AV_PROBE_STEPS` (413): the Workers
  runtime freezes its clocks while code runs, so that step cap is the probe's
  CPU budget.

Each object is private, keyed `live-media/<sessionId>/<digest of the path>.<nonce>`,
so no author path is a storage key and one session's object can never answer
another's read. Every upload writes a new key; the index points the path at it
only after the put succeeded, then deletes the previous object, so a
replacement never removes a file a viewer or a finished page is showing. A
session takes one upload at a time (a second gets `LIVE_LIMIT`, 429, before its
body is read), and the body is read into one buffer of its declared length and
dropped as soon as it runs past it. Across sessions, each upload first leases
its declared length from the owner's counter (`LiveOwnerObject`), so one
owner's sessions never read more than 64 MiB at once; an upload above that gets
`LIVE_LIMIT` (429, `retry-after: 1`) before its body is read, and a counter
that cannot answer refuses it (503). A lease ends with its upload, or on its
own a minute after the read deadline if the session object was evicted. A
body must arrive within `HOSTED_MEDIA_LIMITS.uploadReadMs` (120 s), so a slow
sender cannot hold its buffer; a body that misses it, or whose client goes away
mid-body, gets `LIVE_BAD_REQUEST` (400) and nothing is stored. An object left
pending by an upload whose session object was evicted during its put is
deleted before the next upload to that session reads its body (only an event
name and a count are logged). A read goes through the same viewer route as the local
surface: the asset key in the frame URL is an HMAC of the session and its
viewer epoch, compared in constant time, and the route re-checks the
reference, type, first bytes and budget, honours a single `Range`, and answers
with `no-store`, `nosniff`, `content-disposition: inline` and a sandboxing CSP.
Only a path the session itself uploaded reaches the bucket.

Lifetime follows viewer access. `disable`, `cancel` and expiry move the viewer
epoch, so every asset key stops working at once, and the object deletes every
file under the session's prefix in the same step. If that deletion fails, the
call still answers (access has already ended), only the error's name is
logged, and the object's alarm retries within 30 seconds; every alarm of a
session viewers can no longer open retries it. A finished session keeps its
files until its grace period ends, like its frame. The file index names the key
being written before an object is put, so a purge always finds it; an upload
that lands after the session stopped taking uploads deletes only its own new
object. A bucket lifecycle rule
([`apps/cloud/r2-live-media-lifecycle.json`](../apps/cloud/r2-live-media-lifecycle.json),
one day) is the backstop. No read URL outlives the session (at most
`LIVE_LIMITS.ttlSeconds` plus the grace period after a finish).

The budgets are lower than the local ones because the Durable Object holds an
upload in memory to check it. Larger chunked uploads and an upload through the
remote MCP tools are not built yet.

### Hosted media jobs

Opt-in with hosted media (#334): the routes answer only where `LIVE_MEDIA` is
bound. A job is an explicit, scoped piece of work on a file the session
uploaded: `probe`, `thumbnail` or `transcode`. Jobs run in the session's
Durable Object, never in the compiler and never inside an upload, and the
final page is still exactly `compile(spec)`
([`apps/cloud/src/live-media-jobs.ts`](../apps/cloud/src/live-media-jobs.ts)).

| Route | Auth | Limit |
| --- | --- | --- |
| `POST /v1/live/:id/jobs` `{ kind, input, output?, key?, atMs?, idempotencyKey?, wait? }` | bearer, `render`, owner only | `render` per subject; at most `MEDIA_JOB_LIMITS.sessionRunning` (2) running per session and `ownerRunning` (4) per owner across its sessions (429 `LIVE_LIMIT`, `retry-after: 1`) |
| `GET /v1/live/:id/jobs`, `GET /v1/live/:id/jobs/<jobId>` | bearer, owner only | `validate` per subject |
| `POST /v1/live/:id/jobs/<jobId>/cancel` | bearer, owner only | `validate` per subject |

A start answers 202 with the job record (`status: running`, its `stage`), or
200 with the finished record when `wait: true`; the same `idempotencyKey`
replays the record, and the key reused for a different job is `LIVE_CONFLICT`.
A session keeps its last 32 records.

- **Scope.** Only the session's owner can start, list, read or cancel a job
  (another subject gets the same 404 as a missing session), and a job id
  means nothing in another session. `input` must be a path the current
  revision references and this session uploaded; `output` (thumbnail and
  transcode) must be another referenced path, is stored through the same
  checks as an upload (type, first bytes, probe, per-session budgets) and
  under the session's own prefix, and is purged with it. Right before and
  right after the write the job re-checks that it was not stopped and that
  the current revision still references `output`; otherwise nothing is kept
  (a dropped path fails the job with `output-rejected`). A `thumbnail` reads
  a video or audio file and writes PNG, JPEG or WebP; a `transcode` writes a
  video or audio file. `key`, when given, is a block key a media report may
  name.
- **Budgets** (`MEDIA_JOB_BUDGETS`, per kind): input bytes (32 MiB), output
  bytes (none for a probe, 4 MiB for a thumbnail, 12 MiB for a transcode),
  input play time (10 minutes), header-probe steps (`AV_PROBE_STEPS`), wall
  time (15 s, 30 s, 120 s) and adapter CPU time (10 s, 60 s, checked against
  the usage the adapter reports). A timer aborts a job past its wall time.
  Each job leases its input bytes plus its output budget from the owner's
  in-flight bytes (`LiveOwnerObject`, the same 64 MiB uploads use), so an
  owner's uploads and jobs together never hold more than that in memory.
  The reservation counts against that 64 MiB budget for the whole job, so
  large transcodes effectively run one at a time per owner (32 MiB input plus
  12 MiB output each) even below the `ownerRunning` cap of 4: a start the
  byte budget cannot cover answers 429 `LIVE_LIMIT` (`retry-after: 1`) just
  like one over the job cap.
- **Cancellation.** `cancel` aborts the job's `AbortSignal` and answers the
  final record; an adapter that ignores the signal is abandoned, and its late
  result stores nothing. `cancel`, `disable`, expiry and `finish` stop every
  running job of the session (`failure.code: session-ended`). A job running
  when its object is evicted is recorded as failed (`interrupted`) the next
  time the session's jobs are read.
- **Failures** are typed: `failure` carries the media `reason` a report uses
  and a finer `code`: `unsupported`, `input-missing` (`unavailable`),
  `input-unreadable` (`unsupported`), `out-of-range` (`error`: a thumbnail
  `atMs` past the end of the input), `budget-bytes`, `budget-duration`,
  `budget-steps` (`too-large`), `budget-wall`, `budget-cpu` (`timeout`),
  `output-rejected`, `adapter-error`, `interrupted` (`error`), `cancelled`
  and `session-ended` (`cancelled`, with `status: cancelled`). Only a thrown
  adapter error is logged, by its error name and the job kind alone.
- **No ffmpeg.** The Workers runtime cannot run a media encoder, so thumbnail
  and transcode go through a `MediaJobAdapter`. The deployed default refuses
  every request with `unsupported` and says why; nothing reports a success it
  did not have. A deployment with a real media worker passes its own adapter
  (`LiveSessionObjectOptions.mediaAdapter`); the probe needs none and runs for
  real.

**Reporting.** A job with a `key` reports through `media.status` with the
existing states and stages (the contract only gains the job routes): while it
runs, `processing` with `probing` (reading the input) and then `transcoding`
or `thumbnailing` (while the adapter runs), keeping a size the writer
declared; when it ends, `ready` once the file the block waits for is stored
(the output, or for a probe the input), with the writer's declared size or
else the measured one, or `failed` with the failure's `reason`. These reports
come from the host, so they need no revision or idempotency key, and none is
sent for a session that is no longer active or for a block that left the
page. Declared `width`/`height` on final pages shipped with #336.

## Verification

The cross-cutting checks (#106) sit beside each feature's own suite:

| Matrix area | Where it is checked |
| --- | --- |
| The journey: a URL before content, commits, late media, finish, a verified offline file | `tests/browser/live-verification.spec.ts` (the journey test; the final file opened from `file://` makes no external request) |
| Opt-out precedence: every combination of saved, requested and policy, for both switches, on the resolver, the local registry and the hosted routes | `tests/unit/live-verification.test.ts` |
| No network from the local workflow: the CLI (checked in a child process with a guard proven to see a dial), the default MCP server, a `--live` session with remote media | `tests/unit/live-verification.test.ts` |
| Ordering, stable ids, duplicate suppression, stale and invalid commits over 120 random edits | `tests/unit/live-verification.test.ts` (seeded) |
| Reconnect, `Last-Event-ID`, snapshot fallback after the buffer lost the gap, multiple viewers | `tests/browser/live-verification.spec.ts`, `live-preview.spec.ts`, `tests/unit/live-registry.test.ts`, `cloud-live.test.ts` |
| A viewer learns no content, token or owner from events, snapshots, refusals or logs; tokens and cookies open only their own session; remote references are never fetched by the server | `tests/unit/live-verification.test.ts` |
| Hostile text, titles and alt text; an SVG with script on the asset route; the opaque-origin frame; cancel ending the shell, frame and files | `tests/browser/live-verification.spec.ts` |
| Keyboard use of the controls and bounded announcements (12 rapid commits make at most 2) | `tests/browser/live-verification.spec.ts` |
| Media lifecycle, motion, reduced motion, no JavaScript, print, 375/768/1440 in both schemes | `live-media.spec.ts`, `live-motion.spec.ts`, `live-reconcile.spec.ts` |
| Timing budgets (commit to visible, CLS, long tasks, frame gaps, heap, nodes, listeners, media time to visible, server heap per session) | `tests/browser/live-perf.spec.ts`, tagged `@perf`, run with `pnpm bench:live`, which rewrites the artifact only after a full passing run; results in [docs/artifacts/live-preview-perf.md](./artifacts/live-preview-perf.md) |
| The deployed hosted surface | [`scripts/live-smoke.mjs`](../scripts/live-smoke.mjs), following the [staging runbook](./live-staging-verification.md); the script's own test runs it against the in-memory Worker |

The `@perf` spec stays out of the default browser shards on purpose. Timings
on shared CI runners would either flake or need budgets too loose to mean
anything, so the default shards only gain the correctness checks (eight
browser tests, a few seconds in all). Its asserted budgets are stated test
goals on the recorded machine: unthrottled warm commit-to-visible p95 under
400 ms, CLS under 0.1, no missing revision, no whole frame for a text update,
and no listener growth with the number of updates. Throttled numbers are
recorded, not gated.

Not covered here:

- **Live-on vs live-off agent cost** (provider-counted tokens and calls): this
  needs a `live` arm in `benchmarks/agent-ab-harness.mjs` and paid model runs.
  Structurally, live adds the `start`, `update` and `finish` calls around the
  same spec work, and the tool definition costs about 1.1 kB only under
  `--live` (measured in #102).
- **Video subtitles**: the video block has no caption-track field. Its
  description and caption are always visible text.

## Determinism

The final page from `finish` is byte-identical to `compile(spec)` of the last
revision with the same options; tests assert the hash and bytes on both
surfaces. The motion-off preview variant, the `live=1` choreography variant
(`live=1&still=1` is its motion-off form) and the `patch` parts cut from it are
separate compiles used only in the preview frame; the keys, hashes, manifest and
reconcile runtime they carry never reach a final page.
