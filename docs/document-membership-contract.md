# Workspace membership contract

[Persistent documents](documents.md) need to know whether a user is a current
member of a Workspace. AgentKit owns that fact
([ADR 0006](./adr/0006-persistent-collaborative-documents.md), requirements R1,
R2 and R4). `ak-web` implements the lookup
([bestagentkits/ak-web#1032](https://github.com/bestagentkits/ak-web/pull/1032),
`docs/features/ak-render-workspace-membership.md` there). The
[Worker](../apps/cloud/src/workspace-membership.ts) uses this contract.

Production and staging both set `DOCUMENTS_ENABLED=1`. Production checks
membership at `https://agentkit.best/api/agentkit/workspaces` and staging
uses `https://staging.agentkit.best/api/agentkit/workspaces`. Verify access
with a real Workspace member after configuring each environment (#298).
Without a configured lookup, operations that need membership return
`DOC_UNAVAILABLE` with `reason: workspace_membership_unconfigured`.

A Workspace is an `ak-web` team (`teams.id`). `WORKSPACE_MEMBERSHIP_URL` is
`<ak-web origin>/api/agentkit/workspaces`, and `WORKSPACE_MEMBERSHIP_SECRET`
holds the value `ak-web` calls `AK_RENDER_MEMBERSHIP_SECRET`. Use different
values for staging and production.

## Endpoint

```text
GET {WORKSPACE_MEMBERSHIP_URL}/{workspaceId}/members/{userId}
authorization: Bearer {WORKSPACE_MEMBERSHIP_SECRET}
accept: application/json
```

- A service-to-service call: the secret identifies AK Render, not the user. It
  is at least 32 characters and kept as a Worker secret.
- `userId` is the id the entitlements endpoint and the OAuth `sub` claim give.
- `workspaceId` is 1 to 64 letters, digits, `-` or `_`.
- HTTPS only. Redirects are not followed. The timeout is 5 seconds.

A user who is not a current member, including a removed or suspended seat and a
Workspace that does not exist:

```json
{ "schemaVersion": 1, "member": false }
```

A current member:

```json
{ "schemaVersion": 1, "member": true,
  "roles": ["member", "admin"],
  "memberSince": "2026-11-02T09:00:00Z",
  "policy": { "memberRole": "viewer", "linkShares": false, "viewerExport": true,
              "personalExport": false, "adminMayDelete": false,
              "adminMayAppointManagers": false } }
```

| Field | Meaning | When absent |
| --- | --- | --- |
| `roles` | `admin` marks a Workspace Admin; other values are ignored. Required | the answer is unreadable |
| `memberSince` | Start of the **current** membership. Document grants and manager designations older than it are void, so leaving ends them for good. Required | the answer is unreadable |
| `policy.memberRole` | Role every member holds on a Workspace-visible document: `viewer` or `editor` | `viewer` |
| `policy.linkShares` | Restricted link shares may be made and opened | `false` |
| `policy.viewerExport` | Viewers may export | `true` |
| `policy.personalExport` | A manager may move a document to their Personal scope | `false` |
| `policy.adminMayDelete` | An Admin may delete a document they cannot read | `false` |
| `policy.adminMayAppointManagers` | An Admin may make another active member the manager of an orphaned document: one with no manager who is an active member ([rules](documents.md#access)). The appointee is a full manager and can grant the Admin access to the content | `false` |

`ak-web` sends **no `policy` object**, so every default above applies. In
particular, appointing a manager stays off until AgentKit sends
`adminMayAppointManagers: true`. A `policy` that is present but is not an
object, or holds a wrongly typed field, makes the whole answer unreadable.

Any status other than `200` (including `404`), a timeout or an unreadable body
means **unknown**, and unknown refuses. `ak-web` answers `401` for a wrong
secret, `429` with `Retry-After` past its limit and `503` when the secret is
unset or its database is down.

## Who is a member

As `ak-web` decides it:

- The team owner, with or without a seat, is a member with `admin`. A user on an
  `active` seat is a member. Pending, revoked, suspended, merged and legacy
  GitHub seats answer `member: false`.
- **Membership does not depend on payment.** After a refund or above paid
  capacity, the owner and `active` seats stay members; suspended seats do not.
- `memberSince` is never earlier than the user's latest departure from the team,
  owners included. An owner who releases or loses their own seat stays a member
  with a later `memberSince`, so their older grants and manager designations are
  void and must be given again.

`ak-web` records a departure on the seat row. If a removed seat is invited again
and another account accepts it, the first departure is forgotten; that matters
only if a later account merge makes the first user a member again.

## Lookups, cache and revocation time

The Worker resolves membership, never the document objects. It caches an answer,
member or not, for at most **60 seconds** per isolate; unknown answers are not
cached, and a lookup that gets no readable answer leaves a cached one to run
out. A removal, role change or policy change therefore takes effect on every
route and tool within 60 seconds, whatever the lifetime of the caller's token.

A change that can let more people see a document skips the cache, since it turns
on who is a member at that moment and a transfer cannot be taken back: transfer,
grant (also one that lowers a role), making a document Workspace-visible,
creating or confirming a link share, appointing a manager, and undeleting a
Workspace document, which brings it back for everyone who could see it. An
unknown answer refuses the change. Reads, writes, creating a document (also as
Workspace-visible: it holds only what its creator sends), restoring an earlier
revision, deleting, revoking a grant or a link share, and making a document
restricted keep the cache, so within those 60 seconds they
work during an outage or over the limit. A visibility request that changes
nothing keeps it too.

Each fresh change costs one lookup per membership it turns on, every time: one
for the caller in a Workspace document, one more for the member a grant or
appointment names, and one for each other listed manager or share creator it has
to check. Moving a document directly between two Workspaces is not supported.

`ak-web` allows 6,000 lookups a minute across all Workspaces. So that one user
cannot spend them, a request that needs a lookup is counted per user in the
`auth-ip` rate class (30 a minute per Cloudflare location), with fresh lookups
(key `membership-change:<user>`) counted apart from cached ones (key
`membership:<user>`), so changes cannot use up what revoking needs. One user can
therefore make about 15 grants or appointments a minute per location before they
are refused with `DOC_UNAVAILABLE` for the rest of it. After a `429` or `503`
the isolate waits for `Retry-After`, at most 61 seconds (1 second without the
header). A refused or waiting lookup is unknown, so it refuses.

## Also needed from AgentKit

- A Workspace document policy (the `policy` object), including whether an Admin
  may appoint managers.
- The `ak-render:docs.read`, `ak-render:docs.write` and `ak-render:docs.share`
  OAuth scopes (ADR 0006 R5). Documents use `render` and `share` meanwhile.
- A way to tell an interactive person from an agent client. Today the Worker
  refuses management actions to the MCP tool and to OAuth access tokens, but
  cannot tell an agent from a person when both use an API key over REST.
- Separate Workspace Admin and break-glass approver roles, and a security
  contact (R2, #300). Today only the team owner is an Admin.
- An audit sink for Workspace events. Events currently stay with the document.
