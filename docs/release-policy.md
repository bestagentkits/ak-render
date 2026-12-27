# Release policy

`@bestagentkits/render` is published to the public npm registry. This document owns
how a version is chosen, how it is built, and what a version change promises.

## Compatibility contract

The package follows Semantic Versioning, with these specifics:

- **Patch** — bug fixes and fixture corrections that do not change the emitted
  HTML for a previously valid spec, or that fix output to match documented
  behavior.
- **Minor** — new blocks, widgets, actions, theme presets, catalog entries,
  CLI subcommands, or options; new spec fields accepted; new diagnostic codes.
  Existing valid specs must keep rendering, and their emitted bytes should only
  change when a bug fix or a documented determinism correction requires it.
- **Major** — removing or renaming a spec field, block type, action, option,
  CLI command, or export; changing emitted semantics for an unchanged spec in a
  way a consumer would observe; tightening validation so a previously valid
  spec is rejected.

Because output is deterministic, an emitted-bytes change is a real change: note
it in the release notes whenever a patch or minor alters output for a spec that
was valid before.

### Page Spec schema versions

The spec carries its own `version` field, independent of the package version.
Schema migrations are additive and shipped with the compiler; a spec that
declares an older supported version keeps working until that version reaches
its announced removal. Removing a schema version is a major release.

### Runtime targets

Node `>=20.11` on Linux, macOS, and Windows is the supported matrix for the
library and CLI. The emitted artifact targets evergreen browsers and does not
depend on a bundler, a server, or the network.

## Version source of truth

`package.json` `version` and `src/version.ts` `VERSION` must match; a unit test
enforces this. A release that updates one without the other fails CI.

## Pre-1.0 expectations

While the package is `0.x`, minor releases may still include changes that would
otherwise be major; each such change is called out explicitly in the changelog.
`0.x` is not a promise that the schema is final — it is a promise that breaking
changes are documented.

## Prereleases

Prereleases use SemVer prerelease identifiers. `latest` moves only on a
stable release.

- **Beta, automatic.** Every push to `dev` publishes `X.Y.Z-beta.N` under the
  `beta` dist-tag (`npm install @bestagentkits/render@beta`) from the `beta`
  job in `.github/workflows/release.yml`, after lint, typecheck, build, unit
  tests and the package smoke test pass. `scripts/beta-release.mjs` plans the
  version: `X.Y.Z` is the version prepared in `package.json` when it is ahead
  of every stable tag, otherwise the latest stable tag bumped by the
  conventional commits since it (`feat` bumps the minor; a breaking change
  bumps the minor while the package is `0.x` and the major from 1.0; anything
  else bumps the patch). The target never drops below a beta already cut
  after the latest stable release, and `N` continues from the tags and npm
  versions of that `X.Y.Z`. A commit that already has a beta (a re-run) reuses
  it and only completes its missing tag or release. The version changes only in the job's
  checkout, so nothing is committed back to `dev`. The job tags the commit
  `vX.Y.Z-beta.N` and creates a GitHub prerelease whose notes are generated from
  the conventional commits (merge commits left out) since the previous beta (or the latest stable
  release). Run `node scripts/beta-release.mjs` locally to preview the plan.
- **Next, manual.** A hand-pushed `vX.Y.Z-next.N` tag publishes under the
  `next` dist-tag through the stable job.

The `beta` dist-tag moves only on a `dev` push, so right after a stable
release it may still name an older beta until the next push to `dev`. npm
trusted publishing cannot move dist-tags, so the release jobs do not repoint
it.

Stable releases keep the curated `CHANGELOG.md`; generated beta notes do not
replace it.

## Release procedure

Before announcing the first stable Canvas Design and Graphics release, run
`pnpm canvas:matrix` on the exact candidate. Follow the [Canvas release
matrix](./canvas-matrix.md) and stop on any failed or blocked row.

Before a release announces a deck milestone, run
`pnpm deck:matrix --require <P1|P2|P3>`; see
[deck support](./deck-support.md#before-declaring-a-milestone).

1. Confirm `main` (or the release branch) is green in CI.
2. Update `CHANGELOG.md` and bump both version locations, plus the plugin
   manifests and pins (`plugin.json`, `mcp.json`,
   `plugins/ak-render/.claude-plugin/plugin.json`, and every
   `@bestagentkits/render@…` in `plugins/ak-render/`), and the version in
   `packaging/chatgpt/plugin.json` and
   `plugins/ak-render-cursor/.cursor-plugin/plugin.json` (unit tests and
   `pnpm plugin:cursor:check` keep them equal). Update the
   Claude plugin skill for any new command; see
   [claude-plugin.md](./claude-plugin.md). The root skill
   (`skills/ak-render/SKILL.md`) teaches the pinned version: fold its
   `## Newer than X.Y.Z` section into the main text, rename that heading and the
   link to it to the new version, and update the block count and preset list
   stated for the old one. The plugin manifest test fails until the heading and
   link match the new version. A new ChatGPT plugin ZIP comes from
   `pnpm plugin:chatgpt`; it needs a portal upload only when the listing, review
   cases or endpoint changed.
3. Build from a clean checkout: `pnpm install --frozen-lockfile && pnpm build`.
4. Verify the artifact as a consumer:
   `pnpm test:package` (packs, installs into a temp project, imports the
   library, runs the bin).
5. Publish with provenance enabled. The repository sets
   `publishConfig.provenance`, so publishing requires either an OIDC-capable CI
   environment (preferred) or an authenticated maintainer session.
6. Tag the released commit (`vX.Y.Z` or `vX.Y.Z-next.N`) and attach the
   changelog section as the release notes.
7. Verify the published tarball from a clean temporary project before announcing
   the release, and run `pnpm test:plugin` against the published version.

Steps 5 through 7 require registry credentials that the repository does not
hold. When credentials are unavailable, prepare the release (changelog, version
bump, workflow, dry-run pack) and record the exact blocked command and its
output; never describe an unpublished version as released.

## Deprecation

A deprecated block, action, option, or CLI command is announced in the changelog
at least one minor release before removal, must still work until removal, and
must emit a diagnostic when used in a spec that can be migrated. Silent
removal is not permitted.
