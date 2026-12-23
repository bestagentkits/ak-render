# Edit AK Cloud documents in the local Docs Studio

`ak-render docs cloud` is the [Docs Studio](./docs-studio.md) over documents kept
in [AK Cloud](./documents.md). The app still runs on your machine at
`127.0.0.1`; only the store behind it is Cloud. Nothing is uploaded unless you
run `push` or save a Cloud document you opened. Opening a local file never
uploads it.

## Set up

Set two environment variables. There is no option for the token, so it does not
end up in shell history or a process list.

| Variable | Value |
| --- | --- |
| `AK_RENDER_CLOUD_URL` | The Cloud address. HTTPS only, except to this machine. |
| `AK_RENDER_ACCESS_TOKEN` or `AK_RENDER_API_KEY` | Who you are. The first one set is used. |

```sh
ak-render docs cloud push notes.json   # upload a Page Spec you chose
ak-render docs cloud studio            # edit your Cloud documents
```

## Commands

```
ak-render docs cloud studio  [--port <n>]
ak-render docs cloud list
ak-render docs cloud push    <spec> [--new]
ak-render docs cloud pull    <id> --out <spec.json> [--overwrite]
ak-render docs cloud history <id>
ak-render docs cloud diff    <id> <from> [<to>]
ak-render docs cloud restore <id> <revision>
ak-render docs cloud export  <id> --out <file.html> [--editable] [--history all|none|<ids>] [--overwrite]
```

All take `--workspace <id>` and `--json`. Running `push` again with the same
content does not make a second document; `--new` does.

## When two devices edit the same document

A save names the revision it was edited from. If someone saved a newer one in
between, nothing is written and nothing is merged. Studio shows what they changed
and what you changed, and the editor asks:

- **Save as new** keeps both as two documents.
- **Overwrite** saves yours on top. Theirs stays in History and can be restored.
- **Cancel** leaves your edits as a draft. **Show theirs** opens the newer
  revision, then offers that draft back.

## Offline

Cloud documents need a connection to open and to save. If the connection drops
while you edit, the page says so, and what you type is kept as a draft in that
browser. Save again when you are back. To find the draft after closing Studio,
start it again on the same port (the default) and use the same browser.

## What is not stored

- `push` sends canonical JSON, so YAML comments and formatting are not kept.
- A spec that loads files from beside itself is refused, because those files
  would not be uploaded. Embed them as `data:` URLs or use `https` addresses.
- Creating, importing and renaming documents are not offered in the Cloud app.
  Create with `push`; change the title in the editor.

Access (who may read or write, Workspaces and revocation) is decided by Cloud
and described in [documents.md](./documents.md). The token stays in the local
process: the browser page never receives it.
