# Media and network policy

A page is offline by default. `policy.network` defaults to `deny`, and under
`deny` nothing is fetched: a remote image, video, or audio reference becomes a
safe fallback with the text a reader needs — a poster, a description, and a link
— rather than a silent request.

**AK Render never emits an iframe.** That is a structural property of the
compiler, not a setting: `verifyDocument` fails the build if the emitted markup
contains one, and the forbidden-key scan rejects `iframe`, `embed`, `object`,
`srcdoc`, `rawHTML`, and the rest at the spec boundary. A provider reference
therefore becomes a link, never a frame, even when it is explicitly allowed.

## Opting in

```yaml
version: 1
meta:
  title: Media
policy:
  network:
    allow:
      - images
      - media
    providers:
      - youtube
blocks:
  - type: video
    id: clip
    title: Talk
    src: https://www.youtube.com/watch?v=…
    provider: youtube
    fallback:
      description: A conference talk.
```

`allow` names capabilities. The vocabulary is closed:

| Capability | Covers |
| --- | --- |
| `images` | `image`, `gallery` sources, a `video` block's `poster`, and social post avatars, images and posters |
| `media` | `video`, `audio` sources and social post videos |
| `fonts` | reserved; no fonts are fetched (bundled faces are inlined as `data:`) |

An unknown capability, an empty `allow` list, or an unknown key inside
`policy.network` is an error rather than a silently ignored opt-in.

## Embedded files

A spec can carry its own files instead of fetching them. The root `assets` map
holds each file as base64; an `image`, `gallery`, `video`, `audio` source or an
`attachment` refers to one as `asset:<id>`:

```yaml
assets:
  logo:
    type: image/png
    name: logo.png
    sha256: 3f2a…          # optional: SHA-256 of the decoded file, checked when present
    data: iVBORw0KGgo…
blocks:
  - type: image
    src: asset:logo
    alt: Company logo
```

The compiled page inlines the file as a `data:` URI, so it needs no network
and no `policy.network` opt-in. `media-src` in the page's policy allows `data:`
only when embedded audio or video is used (or the page is editable, so the
editor can preview a new file); `img-src` already allows `data:`.

Limits (`EMBEDDED_ASSET_LIMITS`, `src/spec/embedded-assets.ts`): 8 MiB per
file, 24 MiB and 32 files per spec, names up to 200 characters without a
path. The `assets` map does not count toward the 1 MB serialized spec limit.
Accepted types (`EMBEDDED_ASSET_TYPES`): PNG, JPEG, WebP, GIF and AVIF images;
MP3, M4A/AAC, OGG, WAV, WebM and FLAC audio; MP4, WebM and OGG video; PDF,
text, CSV, Markdown, JSON, RTF, ZIP and Office documents (attachments only).
SVG is refused: it can carry script.

Each file's content must match its declared type (its signature is checked),
and a reference must name a file of the right kind. Every problem is an error
at its path: an unsupported type, a forged or oversized file, a reference that
names no file, an image source that names a PDF. A file no block uses is a
warning; `pruneAssets` drops it.

## Provider allowlist

`providers` is a second, narrower gate. When it is present, remote media must
come from one of the named providers' hosts. A subdomain of a listed host
matches. [`src/spec/providers.ts`](../src/spec/providers.ts) owns the list:

| Provider | Page hosts | Asset hosts |
| --- | --- | --- |
| `youtube` | `youtube.com`, `youtu.be`, `youtube-nocookie.com` | `ytimg.com`, `yt3.ggpht.com` |
| `vimeo` | `vimeo.com` | |
| `spotify` | `open.spotify.com` | |
| `soundcloud` | `soundcloud.com` | |
| `x` | `x.com`, `twitter.com` | `twimg.com` |
| `threads` | `threads.net`, `threads.com` | `cdninstagram.com`, `fbcdn.net` |
| `bluesky` | `bsky.app` | none: `cdn.bsky.app` and `video.bsky.app` are already under `bsky.app` |
| `linkedin` | `linkedin.com` | `licdn.com` |
| `reddit` | `reddit.com`, `redd.it` | `redditmedia.com`, `redditstatic.com` |
| `hackernews` | `news.ycombinator.com` | |

Asset hosts are the CDNs a provider serves avatars, images and video files
from. They count only for a loaded file that names no provider, such as a
social post's avatar or media item: an unlabelled asset passes when its host
is one of a declared provider's page hosts or asset hosts. A block that names a
`provider` still needs one of that provider's page hosts.

Two rules follow, and both are tested:

- **A declared list narrows.** With `providers: [youtube]`, a direct CDN file
  outside YouTube's hosts is no longer allowed, because the page has said which
  hosts it trusts. A page of social posts must list every platform it quotes,
  or omit `providers` and rely on the capability gate alone. Mastodon and
  `other` posts have no provider entry, so their remote media loads only on a
  page without `providers`.
- **Matching is on the parsed hostname.** `https://youtube.com.evil.example/`
  does not match `youtube`, so a lookalike domain cannot inherit an allowlist
  entry by containing the provider's name.

A block may name its `provider`. That is a statement of intent, not a
promotion: the provider must also be in the page's allowlist and the capability
must be opted into, or the block falls back.

## What a reader sees

| State | Emitted |
| --- | --- |
| Local path | `<img>`, `<video controls>`, `<audio controls>` |
| Remote, `deny` | Fallback: description, note, link. No element, no request. |
| Remote, allowed | The media element, with the origin added to `img-src`/`media-src` in the CSP. |
| Provider, allowed | Poster and link, plus a note that the page links to the provider instead of embedding. |
| Provider, not allowed | The same fallback, with a note that the page denies network access. |

The Content Security Policy is derived from what the page actually uses: a page
that allows nothing emits `img-src data: file:` and `media-src file:` with no
remote origin at all. An origin enters `img-src` or `media-src` only when its
reference passes the same gate the renderer applies, provider allowlist
included, so a host the page did not allow never appears in the policy
([`src/spec/asset-references.ts`](../src/spec/asset-references.ts)).

A local path resolves against the directory the page is opened from, which is
the spec's directory when the page is written beside it. `compile`, `export`,
`validate` and `publish` on the CLI, and `validate`, `render`, `compose` and
`publish` on the local MCP server (against its working directory), warn at the
reference's JSON path when a local image or media file is not there, with
`details.fix` naming the remedy, so a broken image shows up before the page is
opened
([`src/spec/local-asset-references.ts`](../src/spec/local-asset-references.ts)).
The check only looks for the file; it never reads or inlines it, so the bytes
are the same either way. The hosted renderer has no files, so it checks
nothing. Models keep their own resolver, which already fails a missing file.

The check stays inside the spec directory, like the model and point-cloud
resolvers and the files `audit-ui` serves
([`src/assets/local-asset-check.ts`](../src/assets/local-asset-check.ts)). An
absolute path, a `..` segment (raw, with backslashes or percent-encoded such as
`%2e%2e/`) or a symlink whose target leaves the directory is never looked up:
it gets one fixed warning, "points outside the spec directory", whether or not
the file exists. The diagnostic therefore cannot tell a caller, such as an MCP
client, whether any file outside the directory exists. Copy such a file into
the spec directory and reference it by a relative path.

## In a live preview

A live preview ([live preview](./live-preview.md#media-lifecycle)) changes how
media is presented while an agent works, never which references load: the
same policy, provider allowlist and CSP apply to every frame. Pending,
processing, failed and blocked files show a panel with the alt text or
description in the element's own box; video never autoplays and waits for
`metadata` until its block is ready. The local live server serves the page's
referenced local files to its own preview frames only, from the working
directory, with the confinement and type checks described there; nothing is
uploaded, and the final page is unchanged. A hosted deployment that opts in to
[hosted media](./live-preview.md#hosted-media) serves the same referenced paths
from files the writer uploaded to a private, per-session bucket prefix, under
the same checks plus a size and duration probe; those files are deleted when
viewer access ends and never enter the final page. A single-file page never bundles a
video or audio file: it refers to it, so the file must travel beside the page.

## Declared size

`image` and `video` take optional `width` and `height`: whole pixels from 1
to 16384, given together. They become the element's `width` and `height`
attributes, so the browser knows the aspect ratio and reserves the box before
the file loads, and a small stylesheet lets the height follow the column width
instead of the attribute. A page that sets neither compiles to the same bytes
as before. One dimension alone is a `SPEC_VALIDATION_ERROR` at its own path
(`$.blocks[…].width`), because the box cannot be reserved without both. A
remote image or video that the policy blocks renders its fallback, which
carries no size.

Live previews keep their own sizing: a live media report's `width` and
`height` (see [live preview](live-preview.md#media-lifecycle)) still size the
frame while the file is pending.

## Social posts

`social-post` and `social-feed` draw static cards from supplied data. They emit
no frame, no platform script and no beacon. Each avatar and media file passes
the gate above on its own:

- A blocked avatar becomes the author's initials.
- A blocked image becomes its alt text with the reason it was not loaded.
- A blocked video becomes its label, the reason and a "Watch on" link to the
  post. A blocked `poster` is dropped rather than rejected, so a `deny` page of
  posts still validates.
- Under `deny` the cards make no request at all.

Threads media is served from signed Meta CDN URLs that expire; `validate` warns
on a `cdninstagram.com` or `fbcdn.net` URL carrying `oe=`. Copy such a file to
a local asset.

## Resolving a post URL

`ak-render resolve-post <url>` is an authoring-time helper, not part of the
compiler: `render`, `validate` and the MCP tools never call it, so compiling
stays offline and deterministic. It prints one `social-post` block as plain
spec data; counts carry `metrics.asOf` with the capture time.

| Platform | Source (no key) | Gives |
| --- | --- | --- |
| X | `publish.twitter.com/oembed` | author, handle, text, date (from the post id) |
| YouTube | `youtube.com/oembed` | title, channel, thumbnail |
| Bluesky | `public.api.bsky.app` `getPostThread` | author, avatar, text, date, images, counts, quoted post |
| Reddit | `www.reddit.com/comments/<id>.json` | title, body, author, date, image, score, comments |
| Hacker News | `hacker-news.firebaseio.com` | title, link, text, author, date, points, comments |

Threads, LinkedIn and other sites exit non-zero; write their fields by hand.

The post URL is only parsed, never fetched. Each platform maps it to one fixed
endpoint, and every request and redirect must be https, on that endpoint
allowlist and not a private host; each response is capped at 1 MB and the whole
resolve at 10 s
(`--timeout`). Returned HTML is reduced to text, never passed through, and every
returned string loses control characters (C0 except tab and newline, DEL and
C1) and lone surrogates, so the YAML or JSON it prints cannot drive the
terminal. A Bluesky post URL uses the author's handle only when it has AT
Protocol handle syntax, and otherwise the author's DID. Reddit
and X may refuse anonymous requests from some networks; the command then exits
1 with the HTTP status, and the post has to be written by hand.

## Rejected input

| Input | Result |
| --- | --- |
| `iframe`, `embed`, `object`, `srcdoc`, `rawHTML`, `style`, `script` as a spec key | `POLICY_VIOLATION` |
| `policy.network.allow: []` | `SPEC_VALIDATION_ERROR` |
| `policy.network.allow: [frames]` | `POLICY_VIOLATION` with the known capability list |
| `policy.network.providers: []` | `SPEC_VALIDATION_ERROR` |
| `policy.network.providers: [mytube]` | `POLICY_VIOLATION` with the known provider list |
| `policy.network.frames: true` | `SPEC_VALIDATION_ERROR` |
| A remote video `poster` the policy does not allow as an image | `POLICY_VIOLATION` at `$.blocks[…].poster`, naming the reason |

A `video` block's poster is the one remote reference that is rejected instead
of degraded: the fallback it would sit in already links to the video, so a
blocked poster has nothing left to show. Use a local poster file, or add
`images` to `allow`. A social post's poster is dropped instead, as described
above.

`fixtures/rejected/` holds the injection fixtures this is verified against.
