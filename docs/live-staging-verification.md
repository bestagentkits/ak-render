# Live preview: staging verification runbook

The hosted live surface (`/v1/live`, [hosted surface](./live-preview.md#hosted-surface))
is covered in CI only through an in-memory Worker that runs the real
`LiveSessionObject` and `LiveOwnerObject`
([`tests/unit/support/cloud-live-harness.ts`](../tests/unit/support/cloud-live-harness.ts)).
Several behaviours depend on the real platform and can only be checked on a
deployed Worker:

- whether Cloudflare streams Server-Sent Events without buffering;
- Durable Object placement, eviction and alarms;
- what the runtime does with an unread body, such as a `HEAD` response;
- the `Secure` cookie over https, and HTTP/2 between the browser and the edge;
- R2 readback of the final page, and the real rate-limit bindings.

This runbook covers that check. Deploying is an owner action. Nothing here
deploys to production. The smoke script accepts only a loopback host or a
`*-staging` Worker on `workers.dev` (a trailing dot is ignored), so both the
production host and the production Worker's own `workers.dev` address are
refused unless `ALLOW_PRODUCTION=1` is set on purpose.

## 1. Owner: a staging Worker with live turned on

The committed [`apps/cloud/wrangler.jsonc`](../apps/cloud/wrangler.jsonc)
binds production routes. A staging deploy must not use them. Use a named
environment that runs only on `workers.dev`, with its own bucket and Durable
Objects. For example, add this to the config under review and remove it again
afterwards if it should not stay:

```jsonc
"env": {
  "staging": {
    "name": "ak-render-cloud-staging",
    "workers_dev": true,
    "routes": [],
    "r2_buckets": [{ "binding": "RENDER_SHARES", "bucket_name": "ak-render-shares-staging" }],
    "durable_objects": {
      "bindings": [
        { "name": "LIVE_SESSIONS", "class_name": "LiveSessionObject" },
        { "name": "LIVE_OWNERS", "class_name": "LiveOwnerObject" }
      ]
    }
    // Optional, to check hosted media (#304): a private bucket of its own.
    // "r2_buckets": [ …, { "binding": "LIVE_MEDIA", "bucket_name": "ak-render-live-media-staging" } ],
    // ratelimits, browser and vars are not inherited by an environment:
    // copy them from the top level, with their own namespace_id values.
  }
}
```

Then deploy it, with the same pinned Wrangler as the deploy workflow:

```bash
npx wrangler@4.147.0 r2 bucket create ak-render-shares-staging
openssl rand -base64 48 | npx wrangler@4.147.0 secret put LIVE_SIGNING_KEY \
  --config apps/cloud/wrangler.jsonc --env staging
# plus every other secret the Worker needs (see apps/cloud/README.md#deployment)
npx wrangler@4.147.0 deploy --config apps/cloud/wrangler.jsonc --env staging
```

For hosted media, also create its bucket and its lifecycle backstop:

```bash
npx wrangler@4.147.0 r2 bucket create ak-render-live-media-staging
npx wrangler@4.147.0 r2 bucket lifecycle set ak-render-live-media-staging \
  --file apps/cloud/r2-live-media-lifecycle.json --force
```

Then check by hand (the smoke script does not upload yet): commit an image
block at `assets/shot.png`, `PUT` a PNG to `/v1/live/<id>/media/assets/shot.png`
with the bearer and a `content-length`, report it `ready`, and confirm the
browser preview shows it; then `disable` and confirm the file URL answers 404
and the bucket prefix `live-media/<id>/` is empty.

Media jobs (#334), by hand on the same session: commit a video block at
`assets/clip.webm` (with an id, say `clip`), `PUT` a WebM there, then
`POST /v1/live/<id>/jobs` with `{ "kind": "probe", "input": "assets/clip.webm",
"key": "clip", "wait": true }` and confirm the record says `succeeded` with the
file's `durationMs` and the block's media state is `ready`. A `transcode` or
`thumbnail` job must answer `failed` with `failure.code: "unsupported"` (this
Worker runs no encoder), and the block `failed` with reason `unsupported`.
Another bearer gets 404 on every jobs route of the session.

Without `LIVE_SIGNING_KEY` every live route answers `LIVE_UNAVAILABLE` and the
smoke script fails its first start. That is the expected result for a deploy
that has not been turned on.

## 2. Run the smoke script

You need an AgentKit bearer with an active entitlement (`TOKEN`). For the
tenant checks you also need a second account's bearer (`TOKEN_B`). Run the
script with no live sessions open for that account, because the cap check
counts from zero. `<account>` is the account's current `workers.dev`
subdomain. `wrangler deploy` prints the full address; do not copy it from an
older record, because a subdomain that was given up can belong to someone else:

```bash
pnpm build
BASE_URL=https://ak-render-cloud-staging.<account>.workers.dev \
TOKEN=… TOKEN_B=… CHECK_CAPS=1 JSON=1 \
  node scripts/live-smoke.mjs
```

[`scripts/live-smoke.mjs`](../scripts/live-smoke.mjs) prints one `ok` or
`FAIL` line per check, then the measurements, and exits 1 on any failure. Its
header lists every check. It never prints a token: a failed check logs only
safe fields (status, `live`, `source`, `code`), and any `#t=` fragment is
masked. It cancels, disables or finishes every session it starts. It saves
`live: false` as a preference and then puts the previous value back, and it
skips that check when it cannot read the current preference, so it never
clears one it did not see. `tests/unit/live-smoke-script.test.ts` runs
the same script against the in-memory Worker in CI, so on staging a failure
points at the deployment, not at the script.

Record the following on #106 (or its successor). Write no tokens, hosts beyond
the staging name, or account ids:

- the commit deployed (`GET /v1/version` → `build`);
- the full `ok`/`FAIL` list;
- `measurements`: `startMs`, `commitToEventMs` (commit to the event on an open
  stream, one value per commit) and `finishMs`.

## 3. What a failure means

| Failing check | Likely cause |
| --- | --- |
| `start answers a preview URL …` with 503 | `LIVE_SIGNING_KEY` missing or shorter than 32 characters, or a Durable Object binding missing |
| `commit N reaches the open stream`, or `commitToEventMs` near the 15 s ping interval | The edge buffers the event stream. Check that the response keeps `content-type: text/event-stream` and `cache-control: no-store`, and that no transform rule applies to `/v1/live/*` |
| `HEAD on the event stream holds no viewer slot` | The runtime keeps an unread `HEAD` body open. Fixed in the shared viewer code by #308 / PR #309; deploy a build that has it |
| `viewer 17 of a session gets 429 LIVE_LIMIT` | A stream slot is not returned when a viewer disconnects |
| `the per-owner cap refuses start 9` | `LIVE_OWNERS` is not bound, or the account already had open sessions |
| `the stored page is byte-identical …` | R2 readback or the artifact route changed the bytes. The final page must be exactly `compile(spec)` |
| tenant checks | The subject derived from the bearer is not what scopes the session |

## 4. Browser checks on the same deployment

The script speaks HTTP like a non-browser client, so a short manual pass in a
current Chromium and Firefox completes the picture. Open the `previewUrl` of a
session you drive with the script's `BLOCKS` or your own `update` calls:

1. The address bar loses `#t=…` at once, and a reload still works (cookie).
2. Three commits appear without a reload, and the status reads Live.
3. Open six or more tabs of the same preview. Over HTTP/2 all of them stay
   Live; locally (HTTP/1.1) about five do.
4. Turn the network off for 30 seconds and on again. The status reads
   Reconnecting, then Live, and the latest revision shows.
5. `disable` the session. Every tab shows "Live preview ended", and a reload
   shows "Preview unavailable".

## 5. Clean up

Delete the staging Worker, its bucket and its secrets when the run is done
(`npx wrangler@4.147.0 delete --env staging`). Rotating `LIVE_SIGNING_KEY` on
its own ends every open staging preview link and nothing else.
