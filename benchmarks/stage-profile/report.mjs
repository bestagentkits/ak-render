/**
 * Aggregation, regression check and artifact writing for the stage benchmark.
 * Statistics come from the A/B harness's seeded `stats.mjs`, so the same raw
 * samples always yield the same report.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { dirname } from 'node:path';
import { describe } from '../agent-ab/stats.mjs';

const round = (value) => (value === undefined ? undefined : Math.round(value * 1000) / 1000);

function summary(values) {
  const described = describe(values);
  return {
    n: described.n,
    p50: round(described.median),
    p95: round(described.p95),
    mean: round(described.mean),
    min: round(described.min),
    max: round(described.max),
    p50Ci95: described.medianCi95?.map(round),
  };
}

/** Per-stage and total statistics for one mode's samples. */
function modeSummary(samples) {
  const stages = new Map();
  for (const { report } of samples) {
    for (const record of report.stages) {
      if (!stages.has(record.stage)) stages.set(record.stage, []);
      stages.get(record.stage).push(record.ms);
    }
  }
  const heap = samples.map((sample) => sample.report.memory.peakHeapBytes ?? 0);
  const rss = samples.map((sample) => sample.report.memory.peakRssBytes ?? 0);
  return {
    samples: samples.length,
    totalMs: summary(samples.map((sample) => sample.report.totalMs)),
    stages: Object.fromEntries([...stages].map(([stage, values]) => [stage, summary(values)])),
    peakHeapBytes: Math.max(...heap),
    peakRssBytes: Math.max(...rss),
    ...(samples[0]?.moduleLoadMs === undefined
      ? {}
      : { moduleLoadMs: summary(samples.map((sample) => sample.moduleLoadMs)) }),
  };
}

export function aggregate(id, referenceHash, { warm, cold }) {
  const hashes = new Set([...warm, ...cold].map((sample) => sample.hash));
  const last = warm.at(-1)?.report;
  return {
    fixture: id,
    counts: last?.counts ?? {},
    cache: last?.cache ?? {},
    determinism: {
      distinctHashes: hashes.size,
      matchesUnprofiled: hashes.size === 1 && hashes.has(referenceHash),
      hash: referenceHash,
    },
    warm: modeSummary(warm),
    cold: modeSummary(cold),
    raw: {
      warmTotalMs: warm.map((sample) => sample.report.totalMs),
      coldTotalMs: cold.map((sample) => sample.report.totalMs),
      warmStages: warm.map((sample) =>
        Object.fromEntries(sample.report.stages.map((record) => [record.stage, record.ms])),
      ),
    },
  };
}

function gitRevision(root) {
  try {
    return execFileSync(
      'git',
      ['-C', root, 'describe', '--always', '--dirty', '--abbrev=9', '--exclude=*'],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
  } catch {
    return 'unknown';
  }
}

/** The controlled profile a run was measured under. */
export function environment(root, sampling) {
  const cores = cpus();
  return {
    renderRevision: gitRevision(root),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    cpu: cores[0]?.model ?? 'unknown',
    cpuCount: cores.length,
    totalMemoryBytes: totalmem(),
    sampling,
    note: 'Wall time from performance.now(); memory is the peak of heap and RSS sampled at stage boundaries, not a continuous peak.',
  };
}

/**
 * A regression is a fixture whose warm total median got slower by more than
 * 10% with non-overlapping 95% bootstrap intervals of the median: noise on a
 * shared machine moves the point estimate, rarely both intervals apart.
 */
export function regressions(baseline, current, threshold = 0.1) {
  const found = [];
  for (const entry of current.fixtures) {
    const before = baseline.fixtures?.find((candidate) => candidate.fixture === entry.fixture);
    if (before === undefined) continue;
    const was = before.warm.totalMs;
    const now = entry.warm.totalMs;
    if (was.p50Ci95 === undefined || now.p50Ci95 === undefined) continue;
    if (now.p50 > was.p50 * (1 + threshold) && now.p50Ci95[0] > was.p50Ci95[1]) {
      found.push({ fixture: entry.fixture, baselineP50: was.p50, p50: now.p50 });
    }
  }
  return found;
}

const ms = (value) => (value === undefined ? '–' : value.toFixed(2));

function stageTable(mode) {
  const rows = Object.entries(mode.stages).map(([stage, stats]) => {
    const share = mode.totalMs.p50 > 0 ? ((stats.p50 / mode.totalMs.p50) * 100).toFixed(1) : '–';
    return `| \`${stage}\` | ${ms(stats.p50)} | ${ms(stats.p95)} | ${share}% |`;
  });
  return ['| Stage | p50 ms | p95 ms | share of p50 total |', '|---|---|---|---|', ...rows].join(
    '\n',
  );
}

function markdown(artifact) {
  const env = artifact.environment;
  const sections = artifact.fixtures.map((entry) => {
    const counts = Object.entries(entry.counts)
      .map(([name, value]) => `${name} ${value}`)
      .join(', ');
    return `## \`${entry.fixture}\`

Counts: ${counts}. Deterministic: ${entry.determinism.matchesUnprofiled ? 'yes, every profiled sample matched the unprofiled bytes' : 'NO'}.

| Mode | Samples | Total p50 ms | Total p95 ms | p50 95% CI | Peak heap MB | Peak RSS MB |
|---|---|---|---|---|---|---|
${['warm', 'cold']
  .map((name) => {
    const mode = entry[name];
    const ci = mode.totalMs.p50Ci95?.map(ms).join('–') ?? '–';
    return `| ${name} | ${mode.samples} | ${ms(mode.totalMs.p50)} | ${ms(mode.totalMs.p95)} | ${ci} | ${(mode.peakHeapBytes / 2 ** 20).toFixed(1)} | ${(mode.peakRssBytes / 2 ** 20).toFixed(1)} |`;
  })
  .join('\n')}
${entry.cold.moduleLoadMs === undefined ? '' : `\nCold module load (before the first stage): p50 ${ms(entry.cold.moduleLoadMs.p50)} ms.\n`}
Warm stages:

${stageTable(entry.warm)}

Cold stages:

${stageTable(entry.cold)}
`;
  });
  return `# Stage profile benchmark

Generated by \`${artifact.producer}\` on ${artifact.measuredAt} against
\`${artifact.compiler.name}@${artifact.compiler.version}\` (revision \`${env.renderRevision}\`),
Node ${env.node} on ${env.platform}, ${env.cpuCount}× ${env.cpu}. Sampling:
${env.sampling.warmup} warm-up runs, ${env.sampling.samples} warm samples, ${env.sampling.cold} cold processes per fixture.
${env.note} Raw samples are in the JSON next to this file. The diagnosis of
these numbers is in \`docs/artifacts/stage-profile-diagnosis.md\`.

Stages nest: \`compile.*\` run inside \`compile\`, and \`parse\` inside \`compile\`
when the spec arrives as text, so the shares do not add up to 100%.
\`validate\` parses the text again on its own, as the separate tool call does.

Not measured here: the publication browser audit (\`audit-ui --preset
publication\`, \`pnpm bench:browser\`), the cloud store/share path (needs an
authenticated cloud smoke) and model time (\`pnpm bench:agent\`).

${sections.join('\n')}`;
}

export function writeArtifact(outJson, artifact) {
  mkdirSync(dirname(outJson), { recursive: true });
  writeFileSync(outJson, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  writeFileSync(outJson.replace(/\.json$/u, '.md'), markdown(artifact), 'utf8');
}
