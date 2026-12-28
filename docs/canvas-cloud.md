# Collaborate on a Canvas from local Studio

Cloud collaboration is an opt-in experiment (#264). The
[Cloud Docs Worker](./documents.md) enables document storage in production
and staging. Use `https://render.agentkit.best` as `AK_RENDER_CLOUD_URL` for
production. Workspace access also needs the
[membership service](./document-membership-contract.md). The tests use local
bindings and simulated membership.

The ordinary [Canvas Studio](./canvas-studio.md) opens local files with no
account and no Cloud connection. To share a design, choose a specific native
file and explicitly upload a copy. Check the **entire** source before doing
this. Hidden layers, embedded assets and preserved extension data travel too.
A shared design is independent of the original. Changes to either one never
update the other or refresh a [pinned frame](./canvas-bridge.md).

## Get the current CLI

The npm 0.8.0 release predates `canvas cloud`. Build the CLI from the main
branch with Node.js 20.11 or newer and pnpm 9.15.0.

```sh
git clone --branch main --depth 1 https://github.com/bestagentkits/ak-render.git
cd ak-render
pnpm install --frozen-lockfile
pnpm build
node dist/cli.js canvas cloud --help
```

In the examples below, replace `ak-render` with `node dist/cli.js` from
that directory. Set `AK_RENDER_CLOUD_URL=https://render.agentkit.best`
and supply your personal API key through your environment after the build.

## Start a collaboration

Set `AK_RENDER_CLOUD_URL` and a personal `AK_RENDER_API_KEY` in the environment
of the command. A configured `AK_RENDER_ACCESS_TOKEN` takes precedence. Delegated
tokens and MCP cannot open or edit Cloud Canvas documents. The address must
use HTTPS except for a loopback test server. Keep keys out of commands, logs
and the design folder.

```sh
ak-render canvas cloud push ./poster.akdesign
ak-render canvas cloud list
ak-render canvas cloud grant <id> <user-id> editor --yes
ak-render canvas cloud studio <id>
ak-render canvas cloud revoke <id> <user-id> --yes
```

Use the `doc_…` id printed by push. Share the id with the other person, who
opens it using their own key. A Personal list shows owned documents. For a
Workspace add `--workspace <workspace-id>` to **each** command including
`push`, `grant` and `studio`. Supplying a different scope or a Page or Deck id
refuses the operation. A new design starts restricted. These grants go to
people. They do not create [agent permissions](./canvas-agent.md), public
links or automatic new memberships.

- A viewer can open the source, read history and read comments.
- A reviewer may also select a layer, open Cloud and post a comment.
- An editor may also save designs and restore revisions.
- A manager may also grant and revoke access. Both commands require `--yes`.

Document roles give the recipient source access. The Workspace viewer export
policy governs the snapshot and pull controls for viewers and reviewers.
Removing access blocks subsequent requests. It cannot erase a design already
shown on someone else's machine or take back their downloads.

The Studio command starts a loopback server for one document. Open its private
address on that same machine and stop it with Ctrl+C. Use `--port <n>` to
choose a port. The page connects only to this local server. The server holds
the Cloud credential, authorizes requests through the Worker and exposes no
filesystem picker or agent operations. All commands accept `--json`.

## Save, compare and recover

Editing is local until **Save**. The Cloud button shows the revision you
opened, your role and changes in connectivity or access. The panel shows a
count of recently active users, comments with revision and layer ids, and
saved revisions with changed layer ids. **Refresh** updates that information.
It never applies someone else's changes.

Save sends the complete validated design with its base revision. When two
people save from the same base, only the first changed design can commit.
This rule also applies to changes on different layers. The second person can
see which layers moved on, **Download my copy** and explicitly **Load latest
revision**. Reapply the intended changes to that version after comparing the
copies. There is no automatic merge or background push.

During a disconnect keep the tab and server open. Edits and a local download
remain available to the editor. Retry after reconnecting. Browser drafts use
a separate namespace per Cloud origin, credential, Workspace and document.
Reopen in the same browser profile on the same loopback origin to retrieve
them. A draft from an older revision stays in conflict even if the current
design has identical content. When a new lock stops **Restore**, the current
revision stays intact. Choose **Download draft** in the draft notice for a
separate `-draft.akdesign` file. **Download my copy** still saves the design
currently open on the canvas. Access to a stored Cloud draft requires a fresh
check of editor or manager access. Reconnect to recover it. Drafts depend on
browser storage and can be lost. Keep a local file for durable recovery.

Use **Snapshot** to download a revision. With no unsaved changes, **Restore**
asks before making an earlier snapshot the new head and retains intervening
history. Existing locks still apply. To change protected content, unlock the
layer explicitly and save that change first. A restore cannot silently unlock
a layer.

```sh
ak-render canvas cloud pull <id> --out ./local-copy.akdesign
ak-render canvas cloud pull <id> --revision 2 --out ./before.akdesign
ak-render canvas cloud push ./local-copy.akdesign --to <id> --base 3
ak-render canvas cloud push ./local-copy.akdesign --new
```

Pull creates a new file and refuses to overwrite. `--to` requires the base
revision the file came from and keeps the design identity. Plain push uses
the file content as a retry key within the service's idempotency window.
`--new` explicitly requests another independent design, even for identical
content. A retry key may expire after 24 hours or when newer keys displace it.
When a response is lost, check history before making another copy.

## Service limits

- The Worker validates a native `.akdesign` source with embedded assets, at most
  2,000 nodes and 1 MiB per request including JSON overhead. The existing owner
  storage and history limits apply. Up to 100 changed ids appear per revision,
  with a separate indication of design-wide or additional changes.
- Each comment names an existing layer on the current revision. Comments
  use a separate record bounded at 1,000 characters each, 200 comments and
  96 KiB per document. They stay out of snapshots and exports.
- While visible, Studio checks activity every 10 seconds. The document object
  tracks at most 50 distinct recently active users in memory for 30 seconds.
  This advisory count can reset on eviction. It exposes no user list or cursor
  locations and takes no edit lock.
- The client opts in on create with `canvas: true` and on subsequent document
  operations with `?canvas=1`. The Worker checks authorization before serving
  the source, a revision, a comment or an activity update. Sharing uses direct
  grants. Canvas accepts only whole-design writes. To move a revision to
  another document, pull the native file and push a new copy.
- Before rolling a test deployment back to a Worker without Canvas support,
  pull any needed copies and turn off document routes. Older Workers do not
  understand the Canvas type or lock checks.

## Local verification

```sh
pnpm exec vitest run --maxWorkers 1 tests/unit/canvas-cloud.test.ts tests/unit/cloud-decks.test.ts
pnpm exec playwright test --workers=1 tests/browser/canvas-cloud.spec.ts
```

The unit tests exercise actual Worker routing, authorization, document
objects, CLI and loopback HTTP with in-memory storage bindings. Browser tests
use Chromium 153, the generated Studio runtime and a controlled Cloud transport.
They do not exercise a deployed Worker or a live Workspace account.
