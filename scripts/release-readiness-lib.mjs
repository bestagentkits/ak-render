/**
 * Compare the source's capability manifest with what a deployed Worker reports.
 *
 * Pure: no network, filesystem or git. `scripts/release-readiness.mjs` gathers
 * the inputs; tests pass fixtures. Every finding has a level:
 *
 *   error    unexplained drift; the release gate fails
 *   allowed  a known, intentional difference, named so it is never silent
 *   info     context (what was compared, where a client points)
 */

const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
const shortSha = (sha) => (typeof sha === 'string' ? sha.slice(0, 7) : String(sha));

/** Both official Worker aliases use the registered AgentKit OAuth audience. */
export function expectedOAuthResource(baseUrl) {
  if (
    baseUrl === 'https://ak-render-cloud.digitop.workers.dev' ||
    baseUrl === 'https://ak-render-cloud-staging.digitop.workers.dev'
  ) {
    return 'https://render.agentkit.best/mcp';
  }
  return `${baseUrl}/mcp`;
}

/** True when two commit ids name the same commit (either may be abbreviated). */
export function sameCommit(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a === '' || b === '') return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 7 && long.toLowerCase().startsWith(short.toLowerCase());
}

/**
 * How a live build that is not the source commit relates to it. "Lags" only
 * when the build is known to be an ancestor of the source; a build from another
 * line of history (for example a `dev` deploy compared with `main`) is named as
 * diverged, and an unknown relation claims neither.
 */
function describeBuild(build, sourceSha, ancestor, behind) {
  const live = `live build ${shortSha(build)}`;
  const source = `source ${shortSha(sourceSha)}`;
  if (ancestor === false) return `${live} is not an ancestor of ${source} (diverged)`;
  if (ancestor === true) {
    const lag = Number.isInteger(behind) ? ` (${behind} commits behind)` : '';
    return `${live} lags ${source}${lag}`;
  }
  return `${live} differs from ${source} (ancestry unknown)`;
}

/** Per-tool differences between two surface manifests, as error findings. */
export function diffTools(expected, live) {
  const findings = [];
  const liveByName = new Map(live.map((tool) => [tool.name, tool]));
  for (const tool of expected) {
    const served = liveByName.get(tool.name);
    if (served === undefined) continue;
    if (served.inputSchemaHash !== tool.inputSchemaHash) {
      findings.push(['schema-changed', `${tool.name}: input schema differs from source`]);
    }
    if (served.resultContract !== tool.resultContract) {
      findings.push([
        'result-contract-changed',
        `${tool.name}: result contract ${served.resultContract}, source ${tool.resultContract}`,
      ]);
    }
    if (served.auth !== tool.auth) {
      findings.push(['auth-changed', `${tool.name}: needs ${served.auth}, source ${tool.auth}`]);
    }
    if (JSON.stringify(served.annotations) !== JSON.stringify(tool.annotations)) {
      findings.push(['annotations-changed', `${tool.name}: hints differ from source`]);
    }
  }
  return findings.map(([code, message]) => ({ level: 'error', code, message }));
}

/**
 * Per-skill differences between two surface manifests, keyed by `uri`, as
 * error findings: a skill the source serves and live does not, one live serves
 * that the source dropped, and one whose `entryHash` (the hash of its
 * `skills/get` entry, so of its files) differs.
 */
export function diffSkills(expected, live) {
  const findings = [];
  const liveByUri = new Map(live.map((skill) => [skill.uri, skill]));
  const expectedUris = new Set(expected.map((skill) => skill.uri));
  const missing = expected.filter((skill) => !liveByUri.has(skill.uri)).map((s) => s.uri);
  const unexpected = live.filter((skill) => !expectedUris.has(skill.uri)).map((s) => s.uri);
  if (missing.length > 0) findings.push(['skill-missing', `not served: ${missing.join(', ')}`]);
  if (unexpected.length > 0) {
    findings.push(['skill-unexpected', `served but not in source: ${unexpected.join(', ')}`]);
  }
  for (const skill of expected) {
    const served = liveByUri.get(skill.uri);
    if (served !== undefined && served.entryHash !== skill.entryHash) {
      findings.push([
        'skill-changed',
        `${skill.uri}: entry ${String(served.entryHash).slice(0, 19)}…, source ${skill.entryHash.slice(0, 19)}…`,
      ]);
    }
  }
  return findings.map(([code, message]) => ({ level: 'error', code, message }));
}

/**
 * Why the skills part of a mismatched contract differs. A live manifest of an
 * older version (v1 predates skills) has no `skills` list to diff, so the
 * finding names both versions instead of leaving the hash mismatch unexplained.
 */
function skillFindings(manifest, remote, capabilities, version) {
  const sourceSkills = remote.skills ?? [];
  const liveVersion = capabilities.capabilityManifestVersion ?? version.capabilityManifestVersion;
  const sourceVersion = manifest.manifestVersion;
  const versions = `live capability manifest v${liveVersion ?? 'unknown'}, source v${sourceVersion}`;
  const findings = [];
  if (!Array.isArray(capabilities.skills)) {
    const served = sourceSkills.map((skill) => skill.uri).join(', ') || 'none';
    findings.push({
      level: 'error',
      code: 'manifest-version',
      message: `${versions}: the live manifest lists no skills, source serves ${served}`,
    });
    return findings;
  }
  if (liveVersion !== undefined && liveVersion !== sourceVersion) {
    findings.push({ level: 'error', code: 'manifest-version', message: versions });
  }
  return [...findings, ...diffSkills(sourceSkills, capabilities.skills)];
}

/**
 * The readiness report.
 *
 * @param {object} input
 * @param {object} input.manifest      the source capability manifest
 * @param {boolean} [input.documents]  expect the document tool (default true for production)
 * @param {string} input.sourceSha     the commit being released
 * @param {string} [input.expectBuild] require the live build to be exactly this commit
 * @param {string} input.baseUrl       the endpoint the live answers came from
 * @param {object} input.live          { version, capabilities?, error? }
 * @param {boolean} [input.ancestor]  whether the live build is an ancestor of the source, if known
 * @param {number} [input.behind]      commits the live build is behind the source, if known;
 *                                     counted only when it is an ancestor
 */
export function compareReadiness({
  manifest,
  documents = true,
  sourceSha,
  expectBuild,
  baseUrl,
  live,
  ancestor,
  behind,
}) {
  const findings = [];
  const add = (level, code, message) => findings.push({ level, code, message });
  // Choose from the release policy, never from the live tool list. A missing
  // document tool must fail readiness even if the Worker reports a valid hash.
  const remote = documents ? manifest.surfaces.remoteDocuments : manifest.surfaces.remote;
  const version = live.version;

  if (version === undefined) {
    add(
      'error',
      'live-unreachable',
      `GET ${baseUrl}/v1/version failed: ${live.error ?? 'no answer'}`,
    );
  } else {
    if (version.name !== manifest.package.name) {
      add(
        'error',
        'package-mismatch',
        `live serves ${version.name}, source is ${manifest.package.name}`,
      );
    }
    if (version.version !== manifest.package.version) {
      add(
        'error',
        'version-mismatch',
        `live package ${version.version}, source ${manifest.package.version}`,
      );
    }
    const protocols = version.protocolVersions ?? [];
    if (!sameList(protocols, remote.protocolVersions)) {
      const added = remote.protocolVersions.filter((v) => !protocols.includes(v));
      const removed = protocols.filter((v) => !remote.protocolVersions.includes(v));
      add('error', 'protocol-revisions-changed', `source adds [${added}], drops [${removed}]`);
    }
    const liveTools = version.tools ?? [];
    const sourceTools = remote.tools.map((tool) => tool.name);
    const missing = sourceTools.filter((name) => !liveTools.includes(name));
    const unexpected = liveTools.filter((name) => !sourceTools.includes(name));
    if (missing.length > 0) add('error', 'tool-missing', `not served: ${missing.join(', ')}`);
    if (unexpected.length > 0) {
      add('error', 'tool-unexpected', `served but not in source: ${unexpected.join(', ')}`);
    }

    const hash = version.toolManifestHash;
    const contractEqual = hash === remote.hash;
    if (hash === undefined) {
      add(
        'error',
        'manifest-hash-missing',
        'live /v1/version has no toolManifestHash: the build predates the capability manifest, so schemas, grants and result contracts cannot be compared',
      );
    } else if (contractEqual) {
      add('info', 'contract-match', `remote tool contract ${hash.slice(0, 19)}… matches source`);
    } else {
      add(
        'error',
        'contract-mismatch',
        `live ${hash.slice(0, 19)}…, source ${remote.hash.slice(0, 19)}…`,
      );
      if (Array.isArray(live.capabilities?.tools)) {
        findings.push(...diffTools(remote.tools, live.capabilities.tools));
      }
      if (live.capabilities !== null && typeof live.capabilities === 'object') {
        findings.push(...skillFindings(manifest, remote, live.capabilities, version));
      }
    }

    const build = version.build;
    if (build === null || build === undefined || build === '') {
      add('error', 'build-unknown', 'live build is null: deployed from outside the workflow');
    } else if (expectBuild !== undefined && expectBuild !== '' && !sameCommit(build, expectBuild)) {
      add(
        'error',
        'build-mismatch',
        `live build ${shortSha(build)}, expected ${shortSha(expectBuild)}`,
      );
    } else if (sameCommit(build, sourceSha)) {
      add('info', 'build-current', `live build ${shortSha(build)} is the source commit`);
    } else {
      const relation = describeBuild(build, sourceSha, ancestor, behind);
      if (contractEqual) {
        add('allowed', 'build-lags-source', `${relation}, but serves the same tool contract`);
      } else {
        add('error', 'stale-build', relation);
      }
    }
  }

  for (const [id, client] of Object.entries(manifest.clients)) {
    for (const { tool, reason } of client.hidden ?? []) {
      add('allowed', 'client-subset-policy', `${id} hides ${tool}: ${reason}`);
    }
    if (client.surface === 'remote') {
      if (client.endpoint !== undefined && !client.endpoint.startsWith(`${baseUrl}/`)) {
        add(
          'info',
          'client-endpoint-elsewhere',
          `${id} points at ${client.endpoint}, not ${baseUrl}`,
        );
      } else if (version !== undefined) {
        const served = version.tools ?? [];
        const unavailable = (client.reviewedTools ?? []).filter((name) => !served.includes(name));
        if (unavailable.length > 0) {
          add(
            'error',
            'review-tool-unavailable',
            `${id} review cases need ${unavailable.join(', ')}`,
          );
        }
      }
    } else if (client.pinMatchesSource) {
      add(
        'info',
        'npm-pinned-client',
        `${id} runs ${client.package} from npm over stdio: a Worker deploy does not change it, and its listed tools reach it only with an npm release (pnpm test:plugin checks the published package)`,
      );
    } else {
      add(
        'allowed',
        'npm-pin-lags-source',
        `${id} pins ${client.package}; source is ${manifest.package.version}`,
      );
    }
  }

  const errors = findings.filter((finding) => finding.level === 'error').length;
  return {
    ok: errors === 0,
    source: { sha: sourceSha, package: manifest.package, remoteHash: remote.hash },
    live: {
      baseUrl,
      build: version?.build ?? null,
      toolManifestHash: version?.toolManifestHash ?? null,
    },
    findings,
  };
}

/** The report as text: one line per finding, errors first. */
export function formatReport(report) {
  const order = { error: 0, allowed: 1, info: 2 };
  const lines = [
    `release-readiness: source ${shortSha(report.source.sha)} (${report.source.package.name}@${report.source.package.version}), live ${report.live.baseUrl} build ${report.live.build === null ? 'unknown' : shortSha(report.live.build)}`,
    ...[...report.findings]
      .sort((a, b) => order[a.level] - order[b.level])
      .map(({ level, code, message }) => `${level.toUpperCase().padEnd(7)} ${code}: ${message}`),
  ];
  const errors = report.findings.filter((finding) => finding.level === 'error').length;
  lines.push(report.ok ? 'result: READY' : `result: DRIFT (${errors} unexplained)`);
  return `${lines.join('\n')}\n`;
}
