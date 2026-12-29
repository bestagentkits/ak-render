/**
 * The 3D benchmark's report: its types, the agent cost of each fixture and the
 * Markdown it writes. Apart from the spec so a unit test can hold the
 * committed artifacts to it without a browser.
 */

/** Frames sampled per viewport. */
export const FRAMES = 120;
export const EXPORT_RUNS = 5;
/** Agent calls a 3D page task takes: render the spec, export the still. Assumed, not measured. */
export const ROUND_TRIPS = 2;
/**
 * Fixtures whose runtime does not yet react to WebGL context loss. The bench
 * asserts the gap as it stands, so a fix fails here and must remove the entry.
 */
export const CONTEXT_LOSS_GAPS: Record<string, string> = {};

/** The live-model report the measured figures are read from. */
export const AGENT_REPORT = 'agent-ab-3d.json';
/**
 * The harness task (`benchmarks/agent-ab/tasks-3d.json`) that authors a page
 * with each fixture's widget. A fixture without one has no measurement.
 */
export const MEASURED_TASKS: Readonly<Record<string, string>> = {
  'bars-3d-dense': 'bars-3d',
  'network-3d-basic': 'network-3d',
  'globe-3d-routes': 'globe-3d-routes',
};

interface Spread {
  median: number;
  p95: number;
}

interface ArmSummary {
  runs: number;
  errors: number;
  totalTokens: Spread;
  modelTurns: Spread;
  orchestrationCalls: Spread;
  repairs: Spread;
}

/** The parts of the harness report this benchmark reads. */
export interface AgentReport {
  provider: string;
  model: string;
  compilerVersion: string;
  startedAt: string;
  byTask: Record<string, Record<string, ArmSummary>>;
}

interface MeasuredArm {
  runs: number;
  errors: number;
  totalTokens: Spread;
  /** Model turns: each is one round-trip to the model. */
  roundTrips: Spread;
  orchestrationCalls: Spread;
  repairs: Spread;
}

export type AgentCost = { specBytes: number; specTokensEstimate: number } & (
  | { roundTrips: number; source: 'assumed' }
  | {
      source: 'measured';
      report: string;
      task: string;
      model: string;
      compiler: string;
      date: string;
      arms: Record<string, MeasuredArm>;
    }
);

const spread = ({ median, p95 }: Spread): Spread => ({ median, p95: Math.round(p95 * 10) / 10 });

/** Measured where the report holds the fixture's task, else the labelled estimate. */
export function agentCost(fixture: string, specBytes: number, report: AgentReport): AgentCost {
  const size = { specBytes, specTokensEstimate: Math.round(specBytes / 4) };
  const task = MEASURED_TASKS[fixture];
  const measured = task === undefined ? undefined : report.byTask[task];
  if (task === undefined || measured === undefined) {
    return { ...size, roundTrips: ROUND_TRIPS, source: 'assumed' };
  }
  return {
    ...size,
    source: 'measured',
    report: `docs/artifacts/${AGENT_REPORT}`,
    task,
    model: `${report.provider} ${report.model}`,
    compiler: report.compilerVersion,
    date: report.startedAt.slice(0, 10),
    arms: Object.fromEntries(
      Object.entries(measured).map(([arm, run]) => [
        arm,
        {
          runs: run.runs,
          errors: run.errors,
          totalTokens: spread(run.totalTokens),
          roundTrips: spread(run.modelTurns),
          orchestrationCalls: spread(run.orchestrationCalls),
          repairs: spread(run.repairs),
        },
      ]),
    ),
  };
}

export interface ViewportRun {
  viewport: string;
  width: number;
  dpr: number;
  profile: string;
  frameMs: { p50: number; p95: number };
  renderMs: { p50: number; p95: number };
  calls: number;
  triangles: number;
  contextLoss: { lostState: string; restoredState: string };
  disposal: { cyclesLeak: boolean; emptyAfterUnmount: boolean; remountState: string };
}

export interface FixtureRun {
  fixture: string;
  htmlBytes: number;
  agent: AgentCost;
  viewports: ViewportRun[];
  export: {
    format: 'png';
    browser: string;
    runs: number;
    ok: number;
    ms: { p50: number; max: number };
    errors: { code: string; message: string }[];
  };
}

const thousands = (n: number) => n.toLocaleString('en-US');
const ms = (n: number) => n.toFixed(1);

function measuredSection(fixtures: FixtureRun[]): string[] {
  const rows: string[] = [];
  const origins = new Set<string>();
  const pair = ({ median, p95 }: Spread) => `${thousands(median)} / ${thousands(p95)}`;
  for (const { fixture, agent } of fixtures) {
    if (agent.source !== 'measured') continue;
    origins.add(
      `[${AGENT_REPORT}](./${AGENT_REPORT}): ${agent.model}, compiler ${agent.compiler}, ${agent.date}`,
    );
    for (const [name, arm] of Object.entries(agent.arms)) {
      rows.push(
        `| ${fixture} | ${agent.task} | ${name} | ${arm.runs} (${arm.errors}) | ${pair(arm.totalTokens)} | ${pair(arm.roundTrips)} | ${pair(arm.orchestrationCalls)} | ${pair(arm.repairs)} |`,
      );
    }
  }
  if (rows.length === 0) return [];
  return [
    '',
    '## Measured agent cost',
    '',
    `Provider-reported figures from live model runs (${[...origins].join('; ')}). Each task asks for a page built around the same widget with its own small dataset, so the figures are the cost of authoring such a page, not of writing this fixture's spec. Round-trips are model turns. The Round-trips column above lists the medians in the order of the arms here. The two arms are not a measured saving.`,
    '',
    '| Fixture | Task | Arm | Runs (errored) | Total tokens median / p95 | Round-trips median / p95 | Orchestration calls median / p95 | Repairs median / p95 |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ...rows,
  ];
}

export interface Artifact {
  meta: Record<string, string | boolean>;
  fixtures: FixtureRun[];
}

export function markdown(artifact: Artifact): string {
  const { meta } = artifact;
  const lines = [
    '# 3D benchmark',
    '',
    'Produced by `pnpm bench:3d:update` (`tests/browser/bench-3d.spec.ts`); `pnpm bench:3d` re-runs it',
    'and fails when draw calls or triangles drift from this baseline.',
    '',
    `- **Frame ms** is the gap between ${FRAMES} animation frames. It is vsync-capped (16.7 ms at 60 Hz), so it shows dropped frames, not headroom.`,
    '- **Render ms** is CPU submit time of `renderer.render` only; it excludes GPU work, which frame ms shows on a software GPU.',
    '- **Draws** and **triangles** come from `renderer.info`; they are not a GPU memory measurement.',
    '- **Profile** is the runtime quality tier and device pixel ratio: `low` (coarse pointer) has no shadows or antialiasing, so rows with different profiles are not comparable.',
    meta.softwareGpu
      ? '- **Software renderer.** This baseline ran on a software GPU (SwiftShader), headless; real hardware is faster. Compare runs on the same machine only.'
      : '- Hardware GPU.',
    '',
    Object.entries(meta)
      .map(([key, value]) => `- ${key}: ${value}`)
      .join('\n'),
    '',
    '| Fixture | Viewport | Profile | Frame p50 / p95 ms | Render p50 / p95 ms | Draws | Triangles | Context loss | 10-cycle leak |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |',
  ];
  for (const fixture of artifact.fixtures) {
    for (const run of fixture.viewports) {
      lines.push(
        `| ${fixture.fixture} | ${run.viewport} ${run.width} | ${run.profile} | ${ms(run.frameMs.p50)} / ${ms(run.frameMs.p95)} | ${ms(run.renderMs.p50)} / ${ms(run.renderMs.p95)} | ${thousands(run.calls)} | ${thousands(run.triangles)} | ${run.contextLoss.lostState} → ${run.contextLoss.restoredState} | ${run.disposal.cyclesLeak ? 'yes' : 'no'} |`,
      );
    }
  }
  lines.push(
    '',
    `Where the Source column says \`assumed\`, agent cost is not measured: spec tokens are bytes / 4 and a page task is ${ROUND_TRIPS} calls (render, export). Spec tokens are that estimate on every row. \`measured\` rows are detailed under Measured agent cost.`,
    '',
    `| Fixture | Spec bytes | Spec tokens (estimate) | Round-trips | Source | HTML bytes | PNG export ok | Export p50 ms | Export max ms (n=${EXPORT_RUNS}) |`,
    '| --- | ---: | ---: | ---: | --- | ---: | --- | ---: | ---: |',
  );
  for (const f of artifact.fixtures) {
    const { agent } = f;
    const roundTrips =
      agent.source === 'assumed'
        ? String(agent.roundTrips)
        : Object.values(agent.arms)
            .map((arm) => arm.roundTrips.median)
            .join(' / ');
    lines.push(
      `| ${f.fixture} | ${thousands(agent.specBytes)} | ${thousands(agent.specTokensEstimate)} | ${roundTrips} | ${agent.source} | ${thousands(f.htmlBytes)} | ${f.export.ok}/${f.export.runs} | ${ms(f.export.ms.p50)} | ${ms(f.export.ms.max)} |`,
    );
  }
  lines.push(...measuredSection(artifact.fixtures));
  lines.push('', 'Export time includes launching the browser.');
  const gaps = Object.entries(CONTEXT_LOSS_GAPS);
  if (gaps.length > 0) {
    lines.push(
      '',
      'Known gaps: a context loss state of `ready → ready` means the runtime ignores WebGL context loss.',
      '',
      ...gaps.map(([fixture, issue]) => `- ${fixture}: ${issue}`),
    );
  }
  return `${lines.join('\n')}\n`;
}
