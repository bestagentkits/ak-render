# Edit AK Cloud documents in the local Docs Studio

`ak-render docs cloud` is the [Docs Studio](./docs-studio.md) over documents kept
in [AK Cloud](./documents.md). The app still runs on your machine at
`127.0.0.1`; only the store behind it is Cloud. Nothing is uploaded unless you
run `push`, save a Cloud document you opened or explicitly post a comment. Opening a local file never
uploads it.

## Set up

Set two environment variables. There is no option for the token, so it does not
end up in shell history or a process list.

| Variable | Value |
| --- | --- |
| `AK_RENDER_CLOUD_URL` | Use `https://render.agentkit.best` for production. HTTPS only, except to this machine. |
| `AK_RENDER_ACCESS_TOKEN` or `AK_RENDER_API_KEY` | Who you are. The first one set is used. |

```sh
ak-render docs cloud push notes.json   # upload a Page Spec you chose
ak-render docs cloud studio            # edit your Cloud documents
```

## Commands

```
ak-render docs cloud studio  [--port <n>]
ak-render docs cloud list
ak-render docs cloud push    <spec> [--new | --to <id> --base <revision>]
ak-render docs cloud pull    <id> --out <spec.json> [--overwrite]
ak-render docs cloud history <id>
ak-render docs cloud diff    <id> <from> [<to>]
ak-render docs cloud restore <id> <revision>
ak-render docs cloud export  <id> --out <file.html> [--editable] [--history all|none|<ids>] [--overwrite]
```

All take `--workspace <id>` and `--json`; `ak-render docs cloud --help` lists
each action's arguments. A plain `push` makes a new document. Running it again
with the same content does not make a second one; `--new` does. If that document
has since been deleted, `push` says so and creates nothing until you add
`--new`. If it has moved on to a newer revision, `push` writes nothing and
names `pull`. When `push --new` gets no answer, the document may exist already:
check `list` before running it again.

## Slide decks

Cloud Docs is experimental. Both production and staging support decks.
Studio runs on your computer. To edit a local deck, use `ak-render docs studio`
with its folder. To put a deck in Cloud, use the Cloud commands explicitly.

```sh
ak-render docs cloud push talk.yaml --workspace team-1
ak-render docs cloud studio --workspace team-1
```

The selected Workspace applies to every read and write, including a document
opened by id. For a Personal document shared directly with you, append
`#doc-…` with its Studio id to **your own** Studio URL and load the page.
Never share the URL printed by Studio. Each person runs their own instance.

Embed media before pushing. Cloud cannot read files beside the deck and a
download has to open offline, so the check includes widgets and hidden slides.
Keep each request below 1 MiB. All revisions of one document have the same kind.

- The role appears beside the revision. Managers and editors can edit, save,
  compare revisions under **History → Changes**, and restore an earlier
  version as a new one. To edit protected content, first unlock it and save
  that change separately. Restore cannot override a lock.
- **Review** follows the slide on screen. Reviewers, editors and managers can
  post a plain-text comment. Viewers can read the discussion. Choose **Refresh
  comments** to see new replies. Each comment names the slide, revision, author
  and time. Posting leaves the deck and its revision unchanged. An unsent
  comment stays in this tab when switching slides. Recoverable browser drafts
  cover edits to the deck, so copy any unsent comments before closing the tab.
- A viewer or reviewer sees the presentation in Studio. A **document grant**
  gives access to the source through the Docs API, including private slides
  and notes. Give someone only the published copy or an authenticated deck
  link if they should see just the presentation.
- **Export → Editable copy** for editors and managers carries the editor,
  source, notes and hidden slides. **Published copy** carries only the audience
  deck. The Workspace can disable exports for viewers and reviewers. Both
  downloads are self-contained HTML for a single saved revision without the
  discussion, account details or Cloud history. Use **Save as a new deck**
  in the editor to keep a separate Cloud copy.

```sh
ak-render docs cloud export <id> --out talk.html
ak-render docs cloud export <id> --editable --out private.html
```

## Update a document from the command line

```sh
ak-render docs cloud pull <id> --out notes.json   # prints the push command to use
# edit notes.json
ak-render docs cloud push notes.json --to <id> --base <revision>
```

`--base` is the revision you pulled. If a newer one was saved since, nothing is
written and both versions are kept: yours in your file, theirs in Cloud. Pull
the newer revision to another file, bring your changes into it, and push with the
command that `pull` prints.

Cloud treats block ids it can derive as no change. A push that only adds those
ids writes nothing and says so.

An `export` that asks for a revision which is missing or cannot be read writes no
file and names it.

## When two devices edit the same document

A save names the revision it was edited from. If someone saved a newer one in
between, nothing is written and nothing is merged. Studio shows what they changed
and what you changed, and the editor asks:

- **Save as new** keeps both as two documents. Studio asks for the new title.
- **Overwrite** saves yours on top. Theirs stays in History and can be restored.
- **Cancel** leaves your edits as a draft. **Show theirs** opens the newer
  revision, then offers that draft back.

When an action is refused (an open, save, restore, export or draft discard), the
reason stays on screen until you choose **Close** or another action replaces it.
It does not hide news of the open document, such as a newer revision.

## Offline

Cloud documents need a connection to open and to save. `docs cloud studio` does
not start without one: it says so and prints the command to run again. If the
connection drops while a document is open, the app says so and what you type is
kept as a draft in that browser; the message goes once Cloud answers again, and
you save again then. **Retry** appears when the list or the first page could not
be fetched.
To find the draft after closing Studio, start it again with the same key on the
same port (the default) and use the same browser.

If AK Cloud stops accepting your key while you edit, choose **Download my text**
before you start Studio with another one: drafts stay with the old key.

If a document is deleted, or your access ends, while it is open, choose
**Download my text** to keep what is in the editor.

## Drafts on a shared browser

Drafts are kept apart for each Cloud address and key, so one account is not
offered what another typed. A new key or access token starts a fresh set; the
old drafts stay in the browser until you choose **Discard Cloud drafts at this
address**. That covers the address Studio is open at, so drafts kept while it ran
on another port stay. A restored draft that was typed on an older revision saves as a
conflict, never over the newer one unasked.

## Upgrading and rolling back the Worker

Deck comments live under a separate key of each document. An earlier Worker
sees a reviewer as a viewer and refuses an audience deck link. Keep documents
disabled during a rollback to a Worker without deck support. It cannot edit
a deck or enforce deck locks.

Stored Page Specs have the same shape before and after this change, so a Worker
of either version reads, edits and restores what the other wrote, and a rollback
needs no data change. Two behaviours follow the Worker that handles the write. The
earlier one titles a document that has only `meta.title` as "Untitled" until it
is saved again by the newer one, and it records a save that only adds block ids
as a new revision.

## What is not stored

- `push` sends canonical JSON, so YAML comments and formatting are not kept.
- A spec that loads files from beside itself, 3D models and point clouds
  included, is refused because those files would not be uploaded. A page can
  use `data:` or `https` URLs. Deck media must be embedded.
- Creating, importing and renaming documents are not offered in the Cloud app.
  Create with `push`; change the title in the editor.

Access (who may read or write, Workspaces and revocation) is decided by Cloud
and described in [documents.md](./documents.md). The token stays in the local
process: the browser page never receives it.
