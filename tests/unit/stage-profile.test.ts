import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { renderArtifact } from '../../apps/cloud/src/render.js';
// @ts-expect-error -- plain ESM benchmark module without type declarations
import { stressSpec } from '../../benchmarks/stage-profile/stress-fixture.mjs';
import { run } from '../../src/cli.js';
import { compose } from '../../src/compose/compose.js';
import { isRenderError } from '../../src/errors.js';
import { handleMcpMessage } from '../../src/mcp-server.js';
import {
  createStageProfiler,
  PROFILE_CACHES,
  PROFILE_COUNTS,
  PROFILE_STAGES,
  STAGE_PROFILE_SCHEMA,
  type StageProfileReport,
} from '../../src/profile/stage-profile.js';
import { compile } from '../../src/render/render.js';

const workspace = mkdtempSync(join(tmpdir(), 'ak-render-profile-'));
const MARKER = 'zq-secret-marker-7731';

/** A spec whose every user-controlled string carries the marker. */
const SECRET_SPEC = `version: 1
meta:
  title: ${MARKER} title
  description: ${MARKER} description
blocks:
  - type: hero
    title: ${MARKER} hero
    description: ${MARKER} body
  - type: callout
    tone: info
    title: ${MARKER} callout
    text: token sk-${MARKER} and https://${MARKER}.example
`;
writeFileSync(join(workspace, `${MARKER}.yaml`), SECRET_SPEC);

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function capture() {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: (text: string) => {
        stderr += text;
      },
    },
    out: () => stdout,
    err: () => stderr,
  };
}

/** Profile lines a command wrote to stderr. */
function profileLines(stderr: string): StageProfileReport[] {
  return stderr
    .split('\n')
    .filter((line) => line.includes(STAGE_PROFILE_SCHEMA))
    .map((line) => JSON.parse(line) as StageProfileReport);
}

/** Every key and string value in a report comes from a closed vocabulary. */
function expectContentFree(report: StageProfileReport): void {
  const text = JSON.stringify(report);
  expect(text).not.toContain(MARKER);
  expect(Object.keys(report).sort()).toEqual(
    expect.arrayContaining(['cache', 'counts', 'memory', 'requestId', 'schema', 'stages']),
  );
  for (const record of report.stages) expect(PROFILE_STAGES).toContain(record.stage);
  for (const name of Object.keys(report.counts)) expect(PROFILE_COUNTS).toContain(name);
  for (const name of Object.keys(report.cache)) expect(PROFILE_CACHES).toContain(name);
  for (const value of Object.values(report.counts)) expect(typeof value).toBe('number');
}

describe('stage profiler', () => {
  it('aggregates repeated stages and lists an enclosing stage first', () => {
    let clock = 0;
    const profiler = createStageProfiler({ now: () => clock });
    profiler.time('parse', () => {
      clock += 2;
    });
    profiler.time('compile', () => {
      clock += 1;
      profiler.time('compile.body', () => {
        clock += 4;
      });
    });
    profiler.time('parse', () => {
      clock += 4;
    });
    const report = profiler.report();
    expect(report.status).toBe('ok');
    expect(report.totalMs).toBe(11);
    expect(report.stages).toEqual([
      { stage: 'parse', calls: 2, ms: 6, maxMs: 4 },
      { stage: 'compile', calls: 1, ms: 5, maxMs: 5 },
      { stage: 'compile.body', calls: 1, ms: 4, maxMs: 4 },
    ]);
    expect(report.memory).toEqual({ source: 'unavailable' });
  });

  it('names the innermost stage that threw', () => {
    const profiler = createStageProfiler();
    expect(() =>
      profiler.time('compile', () =>
        profiler.time('compile.body', () => {
          throw new Error('boom');
        }),
      ),
    ).toThrow('boom');
    const report = profiler.report();
    expect(report.status).toBe('failed');
    expect(report.failedStage).toBe('compile.body');
  });

  it('times async stages and records a rejected one', async () => {
    const profiler = createStageProfiler();
    await profiler.timeAsync('store', async () => 1);
    await expect(
      profiler.timeAsync('share', async () => {
        throw new Error('denied');
      }),
    ).rejects.toThrow('denied');
    expect(profiler.report().failedStage).toBe('share');
  });

  it('refuses names, ids and values outside its vocabulary', () => {
    const profiler = createStageProfiler({
      requestId: `${MARKER} with spaces`,
      operation: `Render ${MARKER}`,
    });
    profiler.time(MARKER as never, () => undefined);
    profiler.count(MARKER as never, 3);
    profiler.count('inputNodes', Number.NaN);
    profiler.count('outputBytes', -1);
    profiler.cache(MARKER as never, true);
    const report = profiler.report();
    expect(report.requestId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(report.operation).toBeUndefined();
    expect(report.stages).toEqual([]);
    expect(report.counts).toEqual({});
    expect(report.cache).toEqual({});
    expectContentFree(report);
  });

  it('keeps a well-formed request id and reports peak memory from the sampler', () => {
    let heap = 10;
    const profiler = createStageProfiler({
      requestId: 'req-0123',
      memory: () => {
        heap += 5;
        return { heapBytes: heap, rssBytes: 100 };
      },
    });
    profiler.time('parse', () => undefined);
    const report = profiler.report();
    expect(report.requestId).toBe('req-0123');
    expect(report.memory.source).toBe('node-heap');
    expect(report.memory.peakHeapBytes).toBeGreaterThanOrEqual(20);
    expect(report.memory.peakRssBytes).toBe(100);
  });
});

describe('profiling never changes the output', () => {
  const fixtures = ['brainstorm.yaml', 'all-components.yaml', 'charts-v2.yaml', 'data-tables.yaml'];
  for (const fixture of fixtures) {
    it(`compiles ${fixture} to the same bytes with and without a profiler`, () => {
      const text = readFileSync(join('fixtures/pages', fixture), 'utf8');
      const plain = compile(text, { source: fixture });
      const profiler = createStageProfiler();
      const profiled = compile(text, { source: fixture, profiler });
      expect(profiled.html).toBe(plain.html);
      expect(profiled.hash).toBe(plain.hash);
      expect(profiled.warnings).toEqual(plain.warnings);
      const stages = profiler.report().stages.map((record) => record.stage);
      expect(stages).toEqual(
        expect.arrayContaining(['parse', 'compile.normalize', 'compile.body', 'compile.verify']),
      );
    });
  }

  it('compiles the 68-block stress fixture to the same bytes', () => {
    const spec = stressSpec();
    const profiler = createStageProfiler();
    expect(compile(spec, { profiler }).hash).toBe(compile(spec).hash);
    expect(profiler.report().counts.inputNodes).toBe(69);
  });

  it('composes to the same bytes and times the compose stage', () => {
    const input = readFileSync('fixtures/compose/investment-report.input.yaml', 'utf8');
    const profiler = createStageProfiler();
    const profiled = compose(input, { profiler });
    expect(profiled.result?.hash).toBe(compose(input).result?.hash);
    const stages = profiler.report().stages.map((record) => record.stage);
    expect(stages.slice(0, 2)).toEqual(['compose', 'compile']);
  });

  const failing: [string, string][] = [
    ['malformed YAML', 'version: 1\nmeta: [unclosed\n'],
    ['malformed JSON', '{"version": 1,'],
    ['a document that is a bare string', '"{\\"version\\": 1}"'],
    ['an invalid block', 'version: 1\nmeta:\n  title: x\nblocks:\n  - type: nope\n'],
  ];
  for (const [label, text] of failing) {
    it(`reports ${label} exactly as an unprofiled compile does`, () => {
      const errorOf = (options: Parameters<typeof compile>[1]) => {
        try {
          compile(text, options);
        } catch (error) {
          if (isRenderError(error)) return { ...error, message: error.message, code: error.code };
          throw error;
        }
        throw new Error('expected a failure');
      };
      expect(errorOf({ profiler: createStageProfiler() })).toEqual(errorOf({}));
    });
  }
});

describe('CLI profiling is opt-in', () => {
  const file = join(workspace, `${MARKER}.yaml`);

  it('writes no profile without --profile or AK_RENDER_PROFILE', () => {
    vi.stubEnv('AK_RENDER_PROFILE', '');
    const c = capture();
    expect(run([file, '--out', join(workspace, 'plain.html')], c.io)).toBe(0);
    expect(profileLines(c.err())).toEqual([]);
  });

  it('writes one content-free profile line on stderr with --profile', () => {
    const c = capture();
    const out = join(workspace, 'profiled.html');
    expect(run([file, '--out', out, '--profile'], c.io)).toBe(0);
    const [report, ...rest] = profileLines(c.err());
    expect(rest).toEqual([]);
    if (report === undefined) throw new Error('no profile');
    expect(report.operation).toBe('compile');
    expect(report.status).toBe('ok');
    expect(report.stages.map((record) => record.stage)).toEqual(
      expect.arrayContaining(['read', 'parse', 'compile', 'compile.verify', 'handoff']),
    );
    expect(report.memory.source).toBe('node-heap');
    expectContentFree(report);
    expect(readFileSync(out, 'utf8')).toBe(compile(SECRET_SPEC, { source: file }).html);
    expect(c.out()).not.toContain(STAGE_PROFILE_SCHEMA);
  });

  it('turns on through AK_RENDER_PROFILE and names the stage a failure stopped in', () => {
    vi.stubEnv('AK_RENDER_PROFILE', '1');
    const bad = join(workspace, 'bad.yaml');
    writeFileSync(bad, 'version: 1\nmeta:\n  title: x\nblocks:\n  - type: nope\n');
    const c = capture();
    expect(run(['compile', bad], c.io)).toBe(1);
    const [report] = profileLines(c.err());
    expect(report?.status).toBe('failed');
    expect(report?.failedStage).toBe('compile');
  });

  it('profiles validate and repair as their own stages', () => {
    const c = capture();
    expect(run(['validate', file, '--profile'], c.io)).toBe(0);
    expect(run(['repair', file, '--profile', '--json'], c.io)).toBe(0);
    const reports = profileLines(c.err());
    expect(reports.map((report) => report.operation)).toEqual(['validate', 'repair']);
    expect(reports[0]?.stages.map((record) => record.stage)).toContain('validate');
    expect(reports[1]?.stages.map((record) => record.stage)).toContain('repair');
    for (const report of reports) expectContentFree(report);
  });
});

describe('local MCP profiling', () => {
  const call = (context: Parameters<typeof handleMcpMessage>[1]) =>
    handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'render', arguments: { spec: SECRET_SPEC, out: 'mcp.html' } },
      },
      context,
    );

  it('reports one content-free profile per tool call when a sink is set', async () => {
    const reports: StageProfileReport[] = [];
    await call({ cwd: workspace, home: workspace, profile: (report) => reports.push(report) });
    expect(reports).toHaveLength(1);
    expect(reports[0]?.operation).toBe('render');
    expect(reports[0]?.stages.map((record) => record.stage)).toEqual(
      expect.arrayContaining(['compile', 'compile.body', 'handoff']),
    );
    expectContentFree(reports[0] as StageProfileReport);
    expect(readFileSync(join(workspace, 'mcp.html'), 'utf8')).toBe(compile(SECRET_SPEC).html);
  });

  it('profiles nothing without a sink', async () => {
    const response = await call({ cwd: workspace, home: workspace });
    expect(response?.result).toBeDefined();
  });
});

describe('Worker profiling', () => {
  const env = (profile?: string) =>
    ({ ...(profile === undefined ? {} : { AK_RENDER_PROFILE: profile }) }) as Parameters<
      typeof renderArtifact
    >[1];

  it('logs nothing when AK_RENDER_PROFILE is unset', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(renderArtifact({ spec: SECRET_SPEC }, env()).ok).toBe(true);
    expect(log).not.toHaveBeenCalled();
  });

  it('logs one redacted line keyed by the request id, and the same bytes', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const plain = renderArtifact({ spec: SECRET_SPEC }, env());
    const profiled = renderArtifact({ spec: SECRET_SPEC }, env('1'), 'req-abc');
    expect(profiled.ok && plain.ok && profiled.artifact.hash === plain.artifact.hash).toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).not.toContain(MARKER);
    const event = JSON.parse(line) as StageProfileReport & { event: string };
    expect(event.event).toBe('ak-render.stage-profile');
    expect(event.requestId).toBe('req-abc');
    expect(event.stages.map((record) => record.stage)).toEqual(
      expect.arrayContaining(['compile', 'budget']),
    );
  });

  it('names the failed stage and code on a spec that does not compile', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const outcome = renderArtifact(
      { spec: `version: 1\nmeta: {title: ${MARKER}}\nblocks: [{type: nope}]\n` },
      env('1'),
    );
    expect(outcome.ok).toBe(false);
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).not.toContain(MARKER);
    expect(JSON.parse(line)).toMatchObject({ status: 'failed', failedStage: 'compile' });
  });
});
