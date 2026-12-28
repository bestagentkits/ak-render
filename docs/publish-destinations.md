# Durable reports: publish destinations

A preview link is meant to expire: a remote `render` or private `publish`
lives one hour, a share 30 days. A daily newsletter or research report needs a
durable copy at a URL that stays put. A **destination** is that: an
operator-configured, versioned store that `publish` writes into, with a stable
canonical URL per logical path, immutable versions, rollback and revoke.
Previews and shares keep their TTLs exactly as before.

Nothing here touches the compiler. `render(spec)` and `compile` are
unchanged; a destination only stores the bytes `publish` already verified.

## Hosted reports

On `https://render.agentkit.best/mcp`, use the `publish` tool with
`"destination": "reports", "path": "weekly/summary"` and a page spec.
Each path retains the current version and up to ten previous versions.
Leave visibility private to keep
the report off the public web. Public visibility requires the owner's explicit
choice and both render and share permissions.

## The contract

`src/publish/destination/` is provider-neutral and free of Node built-ins.

- **Backend** (`destination-types.ts`, `DestinationBackend`): what a provider
  implements. Five primitives: `get` (body and etag), `put` with an optional
  `ifAbsent` or `ifMatch` precondition (a failed precondition is a value, not
  an exception), `delete`, `list`, and an optional `mirror` hook that receives
  a path's public view (current page and kept versions) or nothing when the
  path is private or revoked, with an optional `checkServed` that refuses
  (`STORE_MISMATCH`) before an alias moves when the mirror holds files this
  store did not write. A mirror writes, overwrites or deletes only files it
  recorded writing, and answers `STORE_MISMATCH` (with `aliasMoved: true`)
  when it meets one it did not. One `put` must be atomic.
- **Lifecycle** (`destination.ts`): shared by every provider, so none can get
  versioning, ownership or visibility subtly wrong.
  1. *prepare*: check the logical path, the policy and who owns the path;
     nothing is written on a refusal.
  2. *write*: store the page at `<path>/_v/<version>.html`, create-only. The
     version is the first 16 hex digits of the page's SHA-256, so the same
     content is always the same version and a key never holds other bytes (a
     torn earlier write is replaced by compare-and-swap).
  3. *verify*: read the version back and compare its SHA-256.
  4. *promote*: move `<path>/_alias.json` to that version with
     compare-and-swap on its etag, then read the alias back. A lost race
     retries on the newer alias (at most five times, then
     `PROMOTION_FAILED`, and the URL keeps serving the earlier version).
     A backend with a static mirror is refreshed after the alias moved; if
     that fails the answer is `MIRROR_FAILED`, which states that the alias
     moved and to which version, and running the same command again rewrites
     the mirror from the stored state.
  5. *receipt*: `publish` reads the version back once more, then returns
     `canonicalUrl`, `versionUrl`, `version`, `artifactHash`, `visibility`,
     `store` (`provider`, `destination`), `verifiedAt` and
     `retentionPolicy`, plus `previousVersion` when the alias moved. For a
     private path, `canonicalUrl` and `versionUrl` are where the page will be
     served once the path is made public; nothing answers there yet (the CLI's
     text receipt adds `(not served until made public)`).
- **Operations** (`destination-operations.ts`): `listVersions`, `rollback`
  (default: the previous version; the target is hash-checked before the alias
  moves), `setVisibility`, `revoke` (a superseded version, or the whole path:
  alias first so the URL stops at once, then every version and spec) and
  `resolvePublic` (what a public URL serves).
- **Publish port** (`destination-store.ts`): `createDestinationStore` adapts
  all of it to the `PublishStore` port, so a destination publish runs the same
  bounded workflow (phase ceilings, at most three store attempts, typed
  failures, idempotency keys) as any other.

One contract suite, `tests/unit/publish-destination-contract.test.ts`, runs
against every backend: upload failure, partial write, interrupted and raced
promotion, concurrent publishes, rollback, revoke, private/public transitions,
tenant isolation, path traversal, refused targets, retention and opt-in spec
storage. A new provider adds one line to its `BACKENDS` table.

### Rules every provider inherits

- **Targets are allowlisted.** A caller names a destination; the bucket,
  base URL, credential and policy come from operator configuration only. No
  request carries a URL, so there is nothing to forge (no SSRF) and nothing
  is fetched.
- **Paths are a strict grammar.** 1 to 8 segments of lowercase letters,
  digits, `-` and `.`, each starting with a letter or digit, at most 200
  characters. `..`, `.`, absolute paths, `\`, `%`, empty segments, `_`
  segments (reserved for versions and aliases) and `index.html` segments
  (reserved for the page a path serves) are refused, never normalised.
- **Tenants never meet.** Every subject writes under its own namespace (24
  hex digits of a SHA-256 over the subject), and the alias records its owner:
  a path owned by someone else is refused for writes and answers like a
  missing one for reads. A single-owner destination (`owner` set) drops the
  namespace from URLs and refuses every other subject before writing.
- **Private is never silently public.** Visibility defaults to `private` on
  every publish, a republish without `visibility: public` narrows a public
  path back to private (it never widens), and `public` is refused unless the
  destination's policy lists it.
- **Specs are opt-in.** The Page Spec is stored (`<version>.spec.json`) only
  with `retainSpec`. Receipts and operation answers carry URLs, versions and
  hashes, never page bytes, storage keys or credentials.

## Providers

| Provider | Where | Serves |
| --- | --- | --- |
| `r2` | Hosted Worker, objects under `report/<destination>/` in an allowlisted bucket binding | The Worker, at `/v1/reports/<destination>/…` or the destination's own `baseUrl` |
| `local` | A private store in the per-user state folder (or `--store <dir>`), outside the served folder (`ak-render publish --destination <dir> [--store <dir>]`) | Any static host the served folder is synced to |

A third provider (another object store, a git branch) implements
`DestinationBackend` and nothing else; Page Spec compilation is untouched.

### Local export

```bash
ak-render publish report.yaml --destination ./reports --path ai/2026-10-19 \
  --visibility public --base-url https://reports.example.com --json
ak-render destination versions --destination ./reports --path ai/2026-10-19
ak-render destination rollback --destination ./reports --path ai/2026-10-19 [version]
ak-render destination visibility private --destination ./reports --path ai/2026-10-19
ak-render destination revoke --destination ./reports --path ai/2026-10-19 [version]
```

A local export uses two folders that never nest:

- **The store** (`--store <dir>`, default a per-user state folder, below)
  holds everything: `<path>/_alias.json`, `<path>/_v/<version>.html` for
  every version, and idempotency records. It is never served: back it up, but
  never sync it to a host.
- **The served folder** (`--destination <dir>`) holds only what public paths
  serve: `<path>/index.html` (the current version) and
  `<path>/_v/<version>.html` (kept versions, at their permalinks), each
  written by an atomic rename.

A private path writes nothing into the served folder, so syncing all of it to
any static host can never expose a private report, its alias or its version
id. Making a path public copies its public view in; making it private again,
or revoking it, removes those files (and the path's folders once they are
empty). `https://reports.example.com/ai/2026-10-19/` then follows every new
version and rollback. Pass the same `--store` (or none) to every command for
one export; a store inside the served folder, or one that contains it, is
refused. The check compares real paths (for a folder not created yet, its
nearest existing ancestor), so a symlink or junction cannot route the store
into the served folder.

Without `--store`, the store goes to the per-user state folder, under a name
derived from the served folder's real path, so a symlinked `--destination`
reaches the same store:

| Platform | Default store |
| --- | --- |
| any, when `XDG_STATE_HOME` is set (absolute) | `$XDG_STATE_HOME/ak-render/destinations/<hash>` |
| Linux and others | `~/.local/state/ak-render/destinations/<hash>` |
| macOS | `~/Library/Application Support/ak-render/destinations/<hash>` |
| Windows | `%LOCALAPPDATA%\ak-render\destinations\<hash>` |

`<hash>` is the first 32 hex digits of the SHA-256 of the served folder's real
path; `defaultStoreDir(dir)` in the package API returns it. The store never
sits beside the served folder, so a host that serves the parent web root (for
example `public/` around `public/reports`) cannot reach a private alias or
version. Moving or renaming the served folder changes `<hash>`: pass the old
store with `--store`, or move it. If the state folder would itself fall inside
`--destination` (serving your home folder), `--store` is required.

The default store depends on the environment that runs the command (a cron
job without `XDG_STATE_HOME`, `sudo` changing `HOME`, another CI runner), and
people put their own pages in the served folder too. So the mirror follows one
rule: **it only ever writes, overwrites or deletes a served file that this
store itself recorded writing, with the same content hash.** The store keeps a
manifest per path, `<store>/<path>/.served.json`, listing each file it copied
in (`index.html`, `_v/<version>.html`) with its SHA-256. Nothing that names a
store is written into the served folder, so copying the folder (with or
without dotfiles), syncing it or rebuilding it changes nothing: only the bytes
on disk decide whether a file is still the store's own.

Before an alias moves, every file the mirror could touch at the path
(`<path>/index.html` and `<path>/_v/<version>.html`) must be in this store's
manifest with a matching hash. A page another store wrote, a hand-written
page, one of the store's own pages edited by hand afterwards, or a link or
folder in their place is refused with `STORE_MISMATCH` (not retryable), for a
private publish as much as a public one: nothing is written to either folder
and no served page or version permalink is overwritten or deleted. The
message names the conflicting files. The one exception is a path whose alias
this store already holds, when the result is private (`destination visibility
private`, a private publish, or a rollback on a private path): going private
only removes this store's own served files, so it goes through and leaves the
files it did not write exactly where they are. A private publish to a path
this store holds no alias for is still refused. Run the same command with
`--store <dir>` naming the store that wrote them, move the conflicting files
out of the served folder, or choose another `--path`. A path that holds no
such files is free for any store, and two stores may serve different paths of
one folder.

The mirror checks again under the store's lock, and once more right before
each file: a new file is created only if nothing appeared there meanwhile, an
existing one is replaced only while its hash is still the store's own. If
another store wins that race after this store's alias already moved, the
answer is `STORE_MISMATCH` with `details.aliasMoved: true`: the files this
call created are taken back, the other store's pages stay as they are, and
running the same command again would meet the same files. Drop this store's
alias with `ak-render destination revoke --destination <dir> --path <path>`
(same `--store`), which deletes only this store's alias, versions and the
served files it recorded writing; or move the conflicting files away and run
the command again. Revoking never refuses on another store's files, because it
never touches them.

A whole-path revoke clears the served files this store recorded writing
first, and only then deletes the alias and the versions. If clearing fails
(another command holding the path, permissions, disk space), the answer is
`MIRROR_FAILED` with `details.aliasMoved: false`: nothing was revoked, and
running the same `destination revoke` again finishes the job. If the alias is
already gone but the store still records served files at the path (a revoke
interrupted after the alias was deleted), `destination revoke` clears just
those files.

If the manifest `<path>/.served.json` in the store cannot be read, the mirror
cannot tell its own files from anyone else's, so every publish, visibility
change and revoke of that path is refused with `STORAGE_UNAVAILABLE`,
`retryable: false`, naming the manifest; retrying does not help. Restore the
file from a backup, or delete it from the store, remove the files this store
served at `<path>/` (`index.html` and `_v/`) by hand, and run the command
again.

### Hosted (remote MCP)

```json
{ "spec": "…", "destination": "daily", "path": "ai/2026-10-19", "visibility": "public" }
```

`publish` with `destination` and `path` writes a durable report; the
`destination` tool lists the configured destinations (`action: list`) and
manages the caller's paths (`versions`, `rollback`, `visibility`, `revoke`).
Configuration, scopes and routes are in
[apps/cloud/README.md](../apps/cloud/README.md#durable-reports). A private
hosted report is stored but served to nobody until its owner makes it public;
for a private look, publish it privately without a destination (the one-hour
artifact) or export locally.

## Operator walkthrough: stable report URLs on your own domain

1. **Bucket.** Create a private R2 bucket for reports (for example
   `ak-render-reports`) and bind it to the Worker as `REPORTS` in
   `wrangler.jsonc`. Do not give it a public r2.dev or custom domain: the
   Worker enforces visibility, revocation and expiry, a public bucket cannot.
   Reusing `RENDER_SHARES` works too (`"bucket": "RENDER_SHARES"`); its
   lifecycle rules touch only `artifact/` and `share/`, never `report/`.
2. **Destination.** Set the `PUBLISH_DESTINATIONS` var (configuration, not a
   secret):

   ```json
   { "daily": { "bucket": "REPORTS", "baseUrl": "https://reports.example.com",
                "visibilities": ["private", "public"], "keepVersions": 10 } }
   ```

   Omit `"public"` to allow private reports only. Add `"owner": "<subject>"`
   for a single-owner destination whose URLs carry no namespace segment
   (`https://reports.example.com/ai/2026-10-19/`). Add `"retentionDays": N` to
   make versions expire. A malformed value enables no destination.
3. **Domain.** Route the hostname to the Worker: a Workers Custom Domain or a
   route `reports.example.com/*` in `wrangler.jsonc`. Without `baseUrl`,
   reports are served at `https://<worker host>/v1/reports/<destination>/…`,
   which the existing `/v1/*` route already covers.
4. **Check.** Publish once with `visibility: public`, open `canonicalUrl`, and
   compare the served bytes' SHA-256 with the receipt's `artifactHash`.
   `destination` `versions` lists what is kept.

## Storage cost and retention trade-offs

- **Versions are whole pages.** Each version stores the full HTML (often
  100 KB to 2 MB with inlined fonts and runtime). A daily report kept forever
  is about 365 pages a year per path family; at R2's per-GB-month price that
  is cents, but it grows without bound unless something removes it.
- **`keepVersions`** bounds each path: on every promotion the superseded
  versions beyond the newest N are deleted. `0` keeps only the current
  version (no rollback). Rollback can only reach kept versions.
- **`retentionDays`** gives each version a lifetime; an expired version
  answers `410` at read time. Bytes stay until a revoke, a later pruning or a
  bucket lifecycle rule on `report/<destination>/` removes them: add such a
  rule (age slightly above `retentionDays`) when you set one.
- **Until revoked** (no `retentionDays`) is the durable default: the URL keeps
  working until its owner revokes it. Pick it for archives people link to;
  pick days for reports whose value fades.
- **Reads cost Worker requests.** Every view runs the Worker and reads two
  objects (alias and version) and checks the hash. Responses carry
  `cache-control: public, max-age=60` (alias) and `max-age=300` (version);
  a revoke or rollback is visible to fresh readers immediately and to cached
  ones within those windows.

## Limits and follow-ups

- Hosted conditional writes use R2's `onlyIf` (`etagDoesNotMatch: '*'` to
  create, `etagMatches` to swap). The unit tests run against an in-memory
  bucket with those semantics. They were checked against workerd's R2
  (Miniflare 4): a second create-only put to a key returns `null` and keeps
  the first body, and a swap with a superseded etag returns `null`. A first
  publish on a staging bucket remains the check for production R2.
- Private hosted reports have no owner preview link yet; `artifact-export`
  covers previews and shares only.
