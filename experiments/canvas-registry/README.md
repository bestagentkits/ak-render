# A local registry for Canvas packages

This opt-in experiment runs from a source checkout. It extends the
[shared library commands](../../docs/canvas-libraries.md) with review, caller-scoped
discovery and exact install pins. The community catalog serves all registered accounts
on this installation. The main CLI, Studio, plugins and Worker do not load this code.

## Reproduce the evidence

Use Node 22.24 or newer with the built-in `node:sqlite` module. Node 22 prints an
experimental SQLite warning on stderr. Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
cd experiments/canvas-registry
pnpm test
node example.mjs > /tmp/ak-registry-example.json
diff -u results/example.json /tmp/ak-registry-example.json
```

[The example](example.mjs) launches the CLI for every step in a disposable directory.
It uses two [Shop releases](../../fixtures/canvas/libraries/shop/), adding the
`studio.` namespace and author and source fields. An organization reader can find
both releases and a [community extension](fixture/extension.json). A nonmember finds
only the extension. After disconnecting the package directory the reader updates
a price card, changes an accent and rolls back. The price disappears, the Vietnamese
override and accent remain. The [recorded result](results/example.json) includes
the two different SHA-256 hashes of each library, the roles involved, a revoked
pin and a fresh query from the same caller after membership removal.

## Run a private catalog

Use a trusted host account and local paths under a private directory. Each invocation
takes **store, profile, action, arguments**. The caller is identified by possession
of the profile file. Treat each profile as a private credential. Never send the file
or its contents to a model, include it in a package or commit it. This shell example
simulates separate callers on one host.

```sh
work=$(mktemp -d)
catalog() {
  profile=$1
  shift
  node cli.mjs "$work/store" "$work/$profile" "$@"
}
catalog owner init owner
catalog owner person mai user "$work/mai"
catalog owner person lan user "$work/lan"
catalog owner person hue curator "$work/hue"
catalog owner org studio
catalog owner member studio mai publisher
catalog owner member studio lan reviewer
node --input-type=module -e "import {shop} from './fixture/lab.mjs'; console.log(JSON.stringify(shop(1)))" > "$work/shop.json"
catalog mai submit private lan "$work/shop.json"
catalog lan inspect studio.shop@1 "$work/for-review.json"
```

Inspect the entire review file, including any resources, dependency declarations,
licenses and attribution. Use the exact `digest` from the review for the decision.
Read each preview before passing its `receipt` to apply. Replace the example values
below with the reviewed hashes.

```sh
catalog lan approve studio.shop@1 "$SHOP_DIGEST"
catalog mai recommend "Shop card"
catalog mai install studio.shop@1 "$SHOP_DIGEST"
catalog mai preview studio.shop@1 fixture/board.akdesign
catalog mai apply studio.shop@1 fixture/board.akdesign "$SHOP_RECEIPT" "$work/shop.akdesign"

catalog mai submit community hue fixture/extension.json
catalog hue inspect mai.palette@1 "$work/review-palette.json"
catalog hue approve mai.palette@1 "$PALETTE_DIGEST"
catalog lan grant mai.palette@1 "$PALETTE_DIGEST" shape.recolor
catalog lan install mai.palette@1 "$PALETTE_DIGEST"
catalog lan preview mai.palette@1 fixture/board.akdesign shape.recolor accent '#128879'
catalog lan apply mai.palette@1 fixture/board.akdesign "$PALETTE_RECEIPT" "$work/painted.akdesign" shape.recolor accent '#128879'
catalog lan withdraw mai.palette@1
```

## Decisions and limits

- `init ADMIN` creates a new directory and profile. Only the administrator can
  `person ID user|curator NEW_PROFILE`, `org ID` or
  `member ORG PERSON reader|publisher|reviewer|remove`. Accounts and organizations
  share a namespace. Identifiers and package slugs are 2–15 lowercase letters,
  digits or hyphens beginning with a letter.
- `submit private|community REVIEWER FILE` reserves `owner.slug@release`.
  Only the owner or an organization publisher can submit. A personal private
  package is visible to its owner. Organization readers, reviewers and publishers
  can see approved private packages in their organization. A pending submission is
  available to its publisher and named reviewer. Private organization reviews need
  the organization's reviewer role. Personal and community reviews need a curator
  or administrator. The publisher cannot review their own submission.
- `inspect REF [NEW_FILE]` checks the submitted bytes and optionally copies them.
  `approve REF DIGEST` rechecks the bytes, publisher and reviewer.
  `reject REF DIGEST` is terminal. All releases keep their number forever.
  Use a fresh package name to change visibility or kind. Each release must
  declare its author, source, license holder and SPDX identifier. These are
  publisher claims. A reviewer must check rights, identifier and provenance.
  A digest detects changes to reviewed content. It does not certify authorship.
- `recommend [TEXT]` matches all query words across name, identifier, kind,
  component IDs and capabilities. It returns at most 20 approved listings in
  name and descending release order. For an agent, the trusted host binds
  `forCaller(store, profile)` from [discovery.mjs](discovery.mjs) once and exposes
  only the resulting text query via a read-only tool. Every call filters by
  current membership before matching. Treat listing text as untrusted data.
- `pins` lists the caller's selections. `install REF DIGEST` pins a release and
  copies the exact bytes to that account's cache. To upgrade, install a higher
  numbered release. `rollback REF DIGEST` restores only the preceding cached pin
  and clears the rollback slot. Each use rechecks the release, permission, grant
  if needed and cache digest. Pins change which package the CLI can use.
  Updating a document is a separate preview and apply step. The existing
  library planner checks document pins, locks, conflicts, overrides and history.
- Extensions contain data only. `grant REF DIGEST CAPABILITIES` is a human CLI
  operation. Supply exactly the comma-separated declarations before installing
  each release. `summary REF DESIGN` requires `document.summary` and returns
  counts. `shape.recolor` permits only the built-in edit of one unlocked
  solid shape outside component definitions. Every change goes through Canvas
  commands with lock changes disabled. A receipt binds the caller, release, input
  bytes, edit and output. Apply always requires a new file. No extension code,
  grants or plugin references are stored in portable designs.
- `withdraw REF` forgets the caller's extension grant and cached release.
  `revoke REF DIGEST` permanently removes an approved release from discovery
  and use. The current publisher, authorized assigned reviewer or administrator
  can revoke it. Removing membership clears private pins, caches and grants for
  that organization. Revocation covers future registry operations, including
  offline cache use. Copies already exported or embedded in documents survive.
- Offline means that the package source directory may be absent. The local
  authoritative SQLite store must remain available for permission and revocation
  checks. There is no remote service, synchronization, identity provider,
  executable extension loader or OS sandbox. Restrict filesystem and shell access
  to the trusted host. Anyone with that access can bypass CLI policies.
  Limits are 256 releases, 4 MiB per package, 64 KiB of listing metadata,
  and 16 MiB per design. Inputs are local UTF-8 files.
