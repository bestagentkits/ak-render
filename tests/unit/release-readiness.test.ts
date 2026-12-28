/**
 * Release readiness compares the source capability manifest with a live
 * deploy's answers. These fixtures stand in for the live endpoint, so nothing
 * here touches the network.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import * as readiness from '../../scripts/release-readiness-lib.mjs';

const { compareReadiness, formatReport, sameCommit } = readiness;

it('checks the canonical OAuth audience only for the official Worker aliases', () => {
  const canonical = 'https://render.agentkit.best/mcp';
  for (const alias of ['ak-render-cloud', 'ak-render-cloud-staging']) {
    expect(readiness.expectedOAuthResource(`https://${alias}.digitop.workers.dev`)).toBe(canonical);
  }
  const other = 'https://ak-render-cloud.example.workers.dev';
  expect(readiness.expectedOAuthResource(other)).toBe(`${other}/mcp`);
  expect(readiness.expectedOAuthResource('https://render.agentkit.best')).toBe(canonical);
});

interface Tool {
  name: string;
  inputSchemaHash: string;
  resultContract: number;
  auth: string;
  annotations: Record<string, boolean>;
}
interface Skill {
  uri: string;
  entryHash: string;
}
interface Surface {
  hash: string;
  protocolVersions: string[];
  tools: Tool[];
  skills: Skill[];
}
interface Manifest {
  manifestVersion: number;
  package: { name: string; version: string };
  surfaces: {
    remote: Surface;
    remoteDocuments: Surface;
  };
  clients: Record<string, Record<string, unknown>>;
}
interface Finding {
  level: 'error' | 'allowed' | 'info';
  code: string;
  message: string;
}

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const manifest = JSON.parse(read('../../schema/mcp-capabilities.json')) as Manifest;
const production = JSON.parse(read('./support/readiness-production-2026-12-14.json')) as {
  version: Record<string, unknown>;
};

/**
 * The source as it stood when the production answer was recorded: the tools
 * that build served. A tool added since is a later change, not part of the
 * drift that fixture records.
 */
const recordedTools = (production.version as { tools: string[] }).tools;
const recorded = (names: unknown) =>
  Array.isArray(names) ? names.filter((name) => recordedTools.includes(name)) : names;
const recordedSource: Manifest = {
  ...manifest,
  // The package version the source carried then; a later release bump is not drift.
  package: { ...manifest.package, version: String(production.version.version) },
  clients: Object.fromEntries(
    Object.entries(manifest.clients).map(([id, client]) => [
      id,
      { ...client, tools: recorded(client.tools), reviewedTools: recorded(client.reviewedTools) },
    ]),
  ),
  surfaces: {
    ...manifest.surfaces,
    remote: {
      ...manifest.surfaces.remote,
      tools: manifest.surfaces.remote.tools.filter((tool) => recordedTools.includes(tool.name)),
    },
  },
};

const SOURCE = '7825125d8b3c0e1f2a4b6c8d0e2f4a6b8c0d2e4f';
const OLD = 'f4b70ad201e49b477461a03e6e82c00f3748d270';
const BASE_URL = 'https://render.agentkit.best';
const remote = manifest.surfaces.remoteDocuments;

/** What a Worker built from this source reports. */
function current(build = SOURCE, surface = remote) {
  return {
    version: {
      name: manifest.package.name,
      version: manifest.package.version,
      build,
      protocolVersions: surface.protocolVersions,
      tools: surface.tools.map((tool) => tool.name),
      capabilityManifestVersion: manifest.manifestVersion,
      toolManifestHash: surface.hash,
    },
    capabilities: {
      capabilityManifestVersion: manifest.manifestVersion,
      ...surface,
    } as Record<string, unknown> & Surface,
  };
}

function check(live: unknown, extra: Record<string, unknown> = {}, source: Manifest = manifest) {
  const report = compareReadiness({
    manifest: source,
    sourceSha: SOURCE,
    baseUrl: BASE_URL,
    live,
    ...extra,
  }) as { ok: boolean; findings: Finding[] };
  const codes = (level: Finding['level']) =>
    report.findings.filter((finding) => finding.level === level).map((finding) => finding.code);
  return { report, errors: codes('error'), allowed: codes('allowed'), info: codes('info') };
}

describe('release readiness', () => {
  it('reports the recorded production drift: a stale build without a manifest hash', () => {
    const { report, errors } = check(
      production,
      { documents: false, ancestor: true, behind: 209 },
      recordedSource,
    );
    expect(report.ok).toBe(false);
    expect(errors).toEqual(['manifest-hash-missing', 'stale-build']);
    expect(formatReport(report)).toContain('lags source 7825125 (209 commits behind)');
    expect(formatReport(report)).toMatch(/result: DRIFT \(2 unexplained\)\n$/u);
  });

  it('names a live build from another line of history as diverged, not lagging', () => {
    const diverged = check(
      production,
      { documents: false, ancestor: false, behind: 209 },
      recordedSource,
    );
    expect(diverged.errors).toEqual(['manifest-hash-missing', 'stale-build']);
    const stale = diverged.report.findings.find((finding) => finding.code === 'stale-build');
    expect(stale?.level).toBe('error');
    expect(stale?.message).toBe(
      'live build f4b70ad is not an ancestor of source 7825125 (diverged)',
    );
    expect(stale?.message).not.toContain('lags');
    expect(stale?.message).not.toContain('behind');

    const sameContract = check(current(OLD), { ancestor: false });
    expect(sameContract.allowed).toContain('build-lags-source');
    const allowed = sameContract.report.findings.find((f) => f.code === 'build-lags-source');
    expect(allowed?.message).toContain('(diverged), but serves the same tool contract');
    expect(allowed?.message).not.toContain('lags');
  });

  it('claims no lag and no commit count when the ancestry is unknown', () => {
    const unknown = check(production, { documents: false, behind: 209 }, recordedSource);
    const stale = unknown.report.findings.find((finding) => finding.code === 'stale-build');
    expect(stale?.level).toBe('error');
    expect(stale?.message).toBe(
      'live build f4b70ad differs from source 7825125 (ancestry unknown)',
    );
  });

  it('is ready when the live build is the source commit and serves its contract', () => {
    const { report, errors, info } = check(current(), { expectBuild: SOURCE });
    expect(errors).toEqual([]);
    expect(report.ok).toBe(true);
    expect(info).toContain('contract-match');
    expect(info).toContain('build-current');
    expect(formatReport(report)).toMatch(/result: READY\n$/u);
  });

  it('requires the production document tool unless explicitly checking a disabled deployment', () => {
    const disabled = current(SOURCE, manifest.surfaces.remote);
    const drift = check(disabled);
    expect(drift.errors).toEqual(['tool-missing', 'contract-mismatch']);
    expect(formatReport(drift.report)).toContain('not served: document');
    expect(check(disabled, { documents: false }).report.ok).toBe(true);
    expect(check(current(), { documents: false }).errors).toEqual([
      'tool-unexpected',
      'contract-mismatch',
    ]);
  });

  it('allows a lagging build that serves the same contract, unless a build is expected', () => {
    const lagging = check(current(OLD));
    expect(lagging.report.ok).toBe(true);
    expect(lagging.allowed).toContain('build-lags-source');
    expect(check(current(OLD), { expectBuild: SOURCE }).errors).toEqual(['build-mismatch']);
    expect(check(current(null as unknown as string)).errors).toEqual(['build-unknown']);
  });

  it('names missing tools and per-tool contract changes with a minimal diff', () => {
    const live = current(OLD);
    live.version.tools = live.version.tools.filter((name) => name !== 'artifact-export');
    live.version.toolManifestHash = 'sha256:0000000000000000000000000000000000000000000000';
    live.capabilities.tools = remote.tools.map((tool) =>
      tool.name === 'render'
        ? { ...tool, inputSchemaHash: 'sha256:old', auth: 'none' }
        : tool.name === 'validate'
          ? { ...tool, resultContract: 0 }
          : tool,
    );
    const { report, errors } = check(live);
    expect(errors).toEqual([
      'tool-missing',
      'contract-mismatch',
      'result-contract-changed',
      'schema-changed',
      'auth-changed',
      'stale-build',
    ]);
    const missing = report.findings.find((finding) => finding.code === 'tool-missing');
    expect(missing?.message).toBe('not served: artifact-export');
  });

  it('explains a skill-only contract mismatch instead of leaving the hash unexplained', () => {
    expect(remote.skills.length).toBeGreaterThan(0);
    const mismatched = () => {
      const live = current();
      live.version.toolManifestHash = 'sha256:1111111111111111111111111111111111111111111111';
      return live;
    };

    // A build from before skills: a v1 manifest with no skills list.
    const v1 = mismatched();
    v1.version.capabilityManifestVersion = 1;
    const { skills: _dropped, ...withoutSkills } = v1.capabilities;
    const before = check({
      ...v1,
      capabilities: { ...withoutSkills, capabilityManifestVersion: 1 },
    });
    expect(before.errors).toEqual(['contract-mismatch', 'manifest-version']);
    const version = before.report.findings.find((finding) => finding.code === 'manifest-version');
    expect(version?.message).toBe(
      `live capability manifest v1, source v${manifest.manifestVersion}: the live manifest lists no skills, source serves ${remote.skills.map((skill) => skill.uri).join(', ')}`,
    );

    // The same skill with other files: its entry hash differs.
    const edited = mismatched();
    edited.capabilities.skills = remote.skills.map((skill, index) =>
      index === 0 ? { ...skill, entryHash: `sha256:${'0'.repeat(64)}` } : skill,
    );
    const changed = check(edited);
    expect(changed.errors).toEqual(['contract-mismatch', 'skill-changed']);
    const finding = changed.report.findings.find((f) => f.code === 'skill-changed');
    expect(finding?.message).toContain(`${remote.skills[0]?.uri}: entry sha256:000000000000`);

    // Skills that match exactly add no skill finding, whatever else differs.
    const matching = check(mismatched());
    expect(matching.errors).toEqual(['contract-mismatch']);
    expect(
      matching.report.findings.filter((f) => /^(skill-|manifest-version)/u.test(f.code)),
    ).toEqual([]);
  });

  it('names skills served but missing from source, and source skills not served', () => {
    const live = current();
    live.version.toolManifestHash = 'sha256:1111111111111111111111111111111111111111111111';
    live.capabilities.skills = [{ uri: 'skill://legacy/SKILL.md', entryHash: 'sha256:x' }];
    const { report, errors } = check(live);
    expect(errors).toEqual(['contract-mismatch', 'skill-missing', 'skill-unexpected']);
    const missing = report.findings.find((finding) => finding.code === 'skill-missing');
    expect(missing?.message).toBe(
      `not served: ${remote.skills.map((skill) => skill.uri).join(', ')}`,
    );
  });

  it('flags unexpected tools, protocol revision changes and a package mismatch', () => {
    const live = current();
    live.version.tools = [...live.version.tools, 'legacy-tool'];
    live.version.protocolVersions = remote.protocolVersions.slice(1);
    live.version.version = '0.2.0';
    const { errors } = check(live);
    expect(errors).toEqual(['version-mismatch', 'protocol-revisions-changed', 'tool-unexpected']);
  });

  it('treats a hidden tool as policy and an unavailable review tool as drift', () => {
    const withPolicy = structuredClone(manifest);
    const chatgpt = withPolicy.clients['chatgpt-plugin'] as Record<string, unknown>;
    chatgpt.hidden = [{ tool: 'audit-ui', reason: 'not part of the directory review' }];
    expect(check(current(), {}, withPolicy).allowed).toContain('client-subset-policy');

    const live = current();
    live.version.tools = live.version.tools.filter((name) => name !== 'validate');
    expect(check(live).errors).toContain('review-tool-unavailable');
  });

  it('fails closed when the endpoint cannot be read', () => {
    const { report, errors } = check({ error: 'HTTP 503' });
    expect(report.ok).toBe(false);
    expect(errors).toEqual(['live-unreachable']);
  });

  it('matches abbreviated commit ids only on a 7+ character prefix', () => {
    expect(sameCommit('f4b70ad', OLD)).toBe(true);
    expect(sameCommit('f4b70a', OLD)).toBe(false);
    expect(sameCommit(OLD, SOURCE)).toBe(false);
    expect(sameCommit('', SOURCE)).toBe(false);
  });
});

describe('release-readiness CLI', () => {
  const script = fileURLToPath(new URL('../../scripts/release-readiness.mjs', import.meta.url));
  const run = (fixture: unknown, ...args: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'readiness-'));
    try {
      const path = join(dir, 'live.json');
      writeFileSync(path, JSON.stringify(fixture));
      return spawnSync(
        process.execPath,
        [script, '--fixture', path, '--source-sha', SOURCE, ...args],
        { encoding: 'utf8', env: { ...process.env, GITHUB_SHA: '' } },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('exits 1 on the recorded production drift and 0 on a matching fixture', () => {
    const drift = run(production);
    expect(drift.status, drift.stderr).toBe(1);
    expect(drift.stdout).toContain('ERROR   stale-build');
    const ready = run(current(), '--json');
    expect(ready.status).toBe(0);
    expect((JSON.parse(ready.stdout) as { ok: boolean }).ok).toBe(true);
  }, 30_000);

  it('refuses a non-https base URL', () => {
    const refused = run(current(), '--base-url', 'http://render.example.test');
    expect(refused.status).toBe(2);
  });

  it('can verify a deployment with documents deliberately switched off', () => {
    const disabled = current(SOURCE, manifest.surfaces.remote);
    const drift = run(disabled);
    expect(drift.status, drift.stderr).toBe(1);
    expect(drift.stdout).toContain('not served: document');
    const ready = run(disabled, '--no-documents');
    expect(ready.status, ready.stdout + ready.stderr).toBe(0);
  }, 30_000);
});
