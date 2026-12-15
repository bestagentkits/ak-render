/**
 * Aggregation and artifact writing for the stage benchmark. Regression checks
 * are compare.mjs's: they need both compilers interleaved in one process.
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

const ms = (value) => (value === undefined ? '–' : value.toFixed(2));
const mb = (bytes) => (bytes === undefined ? '–' : (bytes / 2 ** 20).toFixed(1));

// Below 20 samples a p95 is the largest sample or next to it: label it so.
const MIN_P95_SAMPLES = 20;
const tailLabel = (n) => (n >= MIN_P95_SAMPLES ? 'p95' : `max (n=${n})`);
const tail = (stats) => (stats.n >= MIN_P95_SAMPLES ? stats.p95 : stats.max);

function stageTable(mode) {
  const rows = Object.entries(mode.stages).map(([stage, stats]) => {
    const share = mode.totalMs.p50 > 0 ? ((stats.p50 / mode.totalMs.p50) * 100).toFixed(1) : '–';
    return `| \`${stage}\` | ${ms(stats.p50)} | ${ms(tail(stats))} | ${share}% |`;
  });
  const header = `| Stage | p50 ms | ${tailLabel(mode.samples)} ms | share of p50 total |`;
  return [header, '|---|---|---|---|', ...rows].join('\n');
}

function browserTable(browser) {
  if (browser === undefined) return 'Browser stages: not run (pass `--browser`).';
  if (browser.skipped !== undefined) return `Browser stages: skipped (${browser.skipped}).`;
  const rows = Object.entries(browser.operations).map(([operation, entry]) => {
    const main = entry.auditMs ?? entry.exportMs;
    return `| ${operation} | ${entry.completed}/${entry.samples} | ${entry.timedOut} | ${ms(main.p50)} | ${ms(main.max)} | ${ms(entry.wallMs.max)} | ${entry.hardTimeoutMs} | ${mb(entry.peakNodeRssBytes)} | ${mb(entry.peakTreePssBytes)} | ${entry.tiles ?? '–'} |`;
  });
  return `## Browser stages: \`${browser.fixture}\`

Each sample is a fresh process: the publication audit takes the spec (it compiles
and runs the page), an export compiles and then drives the export browser. A
sample past the hard timeout is killed and counted as timed out. Tree PSS is
the proportional set size of Node plus Chromium, shared pages split between
the processes that map them, polled every 100 ms (Linux only). Tiles is the
number of bands a PNG export captured: past \`MAX_CAPTURE_PIXELS\` a tall page
is captured in bands and stitched, so the bitmap it holds stays bounded (DOM
and layout memory still grow with the page; see docs/3d.md, tall pages).

| Operation | Completed | Timed out | Stage p50 ms | Stage max ms | Process wall max ms | Hard timeout ms | Peak Node RSS MB | Peak tree PSS MB | Tiles |
|---|---|---|---|---|---|---|---|---|---|
${rows.join('\n')}
`;
}

export function markdown(artifact) {
  const env = artifact.environment;
  const sections = artifact.fixtures.map((entry) => {
    const counts = Object.entries(entry.counts)
      .map(([name, value]) => `${name} ${value}`)
      .join(', ');
    return `## \`${entry.fixture}\`

Counts: ${counts}. Deterministic: ${entry.determinism.matchesUnprofiled ? 'yes, every profiled sample matched the unprofiled bytes' : 'NO'}.

| Mode | Samples | Total p50 ms | Total tail ms | p50 95% CI | Peak heap MB | Peak RSS MB |
|---|---|---|---|---|---|---|
${['warm', 'cold']
  .map((name) => {
    const mode = entry[name];
    const ci = mode.totalMs.p50Ci95?.map(ms).join('–') ?? '–';
    return `| ${name} | ${mode.samples} | ${ms(mode.totalMs.p50)} | ${ms(tail(mode.totalMs))} ${tailLabel(mode.samples)} | ${ci} | ${mb(mode.peakHeapBytes)} | ${mb(mode.peakRssBytes)} |`;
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

Not measured here: the authenticated cloud store/share path (needs a cloud
smoke with credentials) and model time (\`pnpm bench:agent\`). A "tail" is the
p95 from ${MIN_P95_SAMPLES} samples up and is labelled as the maximum below that.

${sections.join('\n')}
${browserTable(artifact.browser)}`;
}

export function writeArtifact(outJson, artifact) {
  mkdirSync(dirname(outJson), { recursive: true });
  writeFileSync(outJson, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
  writeFileSync(outJson.replace(/\.json$/u, '.md'), markdown(artifact), 'utf8');
}
