## This server: hosted

This server has no files and runs no shell: send the spec as text or as an
object, and don't tell the user to expect a local file. `render`, `publish`,
`compose`, `validate`, `patch`, the audits and `artifact-export` need the
user's AgentKit sign-in (OAuth or API key); if a call answers
`UNAUTHENTICATED`, ask the user to connect their account.

- **`render`** stores the page and returns `artifactUrl` and `expiresAt`. The
  URL is short-lived; `share: true` makes an expiring share link. `share`
  publishes a link others can open, so do it only when the user asks.
- **`publish`** does the whole loop and returns a receipt; trust it, not a
  valid spec. `visibility` is `private` (default), `share` or `public`.
  Reuse one `idempotencyKey` to retry without storing twice.
- **A durable report** (a stable URL that survives updates): call
  `destination` with `action: "list"`, then `publish` with `destination` and
  `path`. Each change is a new version; `destination` also has `versions`,
  `rollback`, `visibility` and `revoke`. Rollback, visibility and revoke change
  what a link serves: ask first.
- **`patch`** takes `spec` and returns the patched spec. Keep it and send it to
  `publish` or `render` again. To edit a page later, render with
  `retainSpec: true`, then `artifact-export` with `formats: ["spec"]` returns a
  download URL for it.
- **`artifact-export`** turns an `artifactUrl` into signed `html`, `png`,
  `pdf` or `spec` download URLs.
- Only built-in themes exist here.
