# Skills over MCP

Both MCP servers, `ak-render mcp` (stdio) and the hosted
`https://render.agentkit.best/mcp`, serve the `ak-render` skill over the MCP
Skills extension, `io.modelcontextprotocol/skills`. A client that implements
the extension can find and read the skill from the server it already uses, so
it does not need a separate `npx skills add` or plugin install to learn the
loop.

This is the first slice of the MCP Apps and Skills epic
([#131](https://github.com/bestagentkits/ak-render/issues/131)). It covers
serving skills only. Whether a host loads a served skill, and when, is the
host's decision.

## What is served

| Item | Value |
| --- | --- |
| Extension | `io.modelcontextprotocol/skills`, beta, specified against base revision `2026-07-28` ([specification](https://github.com/modelcontextprotocol/ext-skills/blob/main/specification/beta/skills.mdx), SEP-2640, Final on 2026-09-13) |
| Skill | `skill://ak-render/SKILL.md`: [`mcp-skills/ak-render/SKILL.md`](../mcp-skills/ak-render/SKILL.md) with the server's own section, [`local.md`](../mcp-skills/ak-render/local.md) or [`remote.md`](../mcp-skills/ak-render/remote.md) |
| Reference files | `skill://ak-render/references/{themes,recipes,errors,patch,charts,decks}.md`, byte for byte the files under [`skills/ak-render/references/`](../skills/ak-render/references/), read only when the skill points at one |
| Methods | `skills/list`, `skills/get`, `resources/list`, `resources/templates/list` (always empty), `resources/read` |
| Not offered | `resources/directory/read`: the capability does not set `directoryRead`, because every served skill carries a complete file manifest |

Every `Skill` entry lists each file of the skill with the SHA-256 digest and
the byte size of its raw bytes. A host checks what it reads against those
values. The `frontmatter` is the `SKILL.md` YAML frontmatter, unchanged. The
lists fit in one page, so a request that carries a `cursor` gets `-32602`. An
unknown skill or resource URI gets `-32602` too. Results carry `ttlMs: 300000`
and `cacheScope: "public"`.

## Negotiation and older clients

A modern request (`_meta` names `2026-07-28`) to `server/discover` gets:

```json
{
  "capabilities": {
    "tools": {},
    "resources": {},
    "extensions": { "io.modelcontextprotocol/skills": {} }
  }
}
```

The extension is defined only for revision `2026-07-28`. A client on an older
revision that opens with `initialize` sees the same `capabilities` as before
(`tools` only), and a request to one of the methods above gets
`-32601 method not found`, as it did before. The server's `instructions` point
at the skill only in the `server/discover` answer, so an `initialize` client is
never told to read what it cannot. These clients can still install
the skill with `npx skills add bestagentkits/ak-render` or a plugin (see the
[README](../README.md#install-the-agent-skill)).

On the hosted server the methods follow the same rules as `tools/list`. Where
OAuth is on, a request without a token gets the 401 that starts sign-in. They
take no spec and return static data, so they are not counted against a rate
limit.

## Sources

A client that reads a skill from a server has that server's tools, not
necessarily a shell, so the served `SKILL.md` is not the CLI skill:

- `mcp-skills/<name>/` holds the served `SKILL.md`, with one `{{surface}}`
  marker, and the `local.md` and `remote.md` sections that replace it. The
  hosted server's text never tells an agent to run a command.
- `skills/<name>/` is what `npx skills add` installs. Its reference files are
  also the served ones, so write them in terms of operation names that are both
  a CLI command and a tool. A skill without an `mcp-skills/` folder is served
  as it is.

`pnpm skills:generate` embeds both surfaces into
`src/mcp/skills/skills.generated.ts`, with each file's digest, size and parsed
frontmatter. The npm package and the Worker serve that module and never read
package files at runtime. `pnpm skills:check` fails when the module is stale.
`pnpm verify` runs it, and `tests/unit/mcp-skills-extension.test.ts` compares
the module with the files on disk in the unit lane.

The generator refuses a skill whose directory name differs from its
frontmatter `name`, a skill without a `description`, symbolic links, file types
other than `.md`, `.txt`, `.yaml`, `.yml` and `.json`, and skills over the
extension's limits (512 files or 16 MiB).

The capability manifest (`schema/mcp-capabilities.json`, manifest version 2)
lists each served skill's URI with a hash of its entry, so editing the skill
changes the hash a deployed build reports at `GET /v1/version`. Run
`pnpm skills:generate` and then `pnpm capabilities:generate` after editing the
skill.

The plugin copies under `plugins/` stay pinned to the package version they
install, as [claude-plugin.md](./claude-plugin.md) requires. They are separate
from the served skill.

## Verification

`tests/unit/mcp-skills-extension.test.ts` validates the replies against the
extension's published JSON Schema, which is vendored at
`fixtures/mcp/ext-skills-beta.schema.json` (Apache-2.0). The test also checks
the rules the schema cannot express: digests and sizes of the raw bytes, a
complete manifest, frontmatter that matches the file, `-32602` for unknown URIs,
unchanged legacy behaviour, the `Mcp-Name` header on `resources/read` and the
Worker's own variant.

No host has been confirmed to load the skill from this server yet. The
[extension client matrix](https://modelcontextprotocol.io/extensions/client-matrix)
lists the clients that report support. Live host checks are tracked in #292 and #295.
