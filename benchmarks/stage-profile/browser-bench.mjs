/**
 * Browser stages of the stage benchmark (`stage-bench.mjs --browser`): the
 * publication audit and the PNG and PDF export of one fixture, each sample in
 * a fresh child process with a hard timeout, so a stall shows up as a timed
 * out sample instead of a hung run.
 *
 * Memory: the child's own peak RSS (`process.resourceUsage().maxRSS`) and, on
 * Linux, the peak RSS of the child's whole process tree (Node plus Chromium),
 * polled from /proc every 50 ms. Elsewhere the tree figure is absent.
 *
 * Skips with a message, and records why, when no browser or driver is present.
 */

import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { describe } from '../agent-ab/stats.mjs';

export const BROWSER_OPERATIONS = ['audit-publication', 'export-png', 'export-pdf'];

const round = (value) => (value === undefined ? undefined : Math.round(value * 1000) / 1000);

/** Why the browser stages cannot run here, or undefined when they can. */
export async function browserUnavailable(exportModule) {
  if (!(await exportModule.driverAvailable())) return 'no Playwright driver installed';
  try {
    await exportModule.pickBrowser();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Child side: run one operation on one fixture and print its profile as JSON. */
export async function browserChild(lib, exportModule, { id, operation, text, scratch, timeoutMs }) {
  const profiler = lib.createStageProfiler({
    operation: 'stage-bench',
    memory: lib.nodeMemorySampler(),
  });
  if (operation === 'audit-publication') {
    // The agent path: the spec goes in, the audit compiles it and runs the page's runtime.
    const report = await profiler.timeAsync('audit', () =>
      lib.auditUi(text, { preset: 'publication', baseDir: scratch, timeoutMs }),
    );
    if (report.complete === false) throw new Error(`${id}: publication audit incomplete`);
  } else {
    const format = operation === 'export-pdf' ? 'pdf' : 'png';
    const result = profiler.time('compile', () => lib.compile(text, { source: id, profiler }));
    const receipt = await profiler.timeAsync('export', () =>
      exportModule.exportPage({
        html: result.html,
        format,
        out: `${scratch}/${id}.${format}`,
        baseDir: scratch,
        timeoutMs,
      }),
    );
    profiler.count('outputBytes', receipt.bytes);
  }
  return {
    report: profiler.report('ok'),
    nodeMaxRssBytes: process.resourceUsage().maxRSS * 1024,
  };
}

/** RSS of `root` and every descendant, from /proc. Undefined off Linux. */
function treeRssBytes(root) {
  if (process.platform !== 'linux') return undefined;
  const parent = new Map();
  const rss = new Map();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue;
    try {
      const status = readFileSync(`/proc/${entry}/status`, 'utf8');
      const ppid = /^PPid:\s+(\d+)/mu.exec(status)?.[1];
      const kb = /^VmRSS:\s+(\d+)/mu.exec(status)?.[1];
      if (ppid !== undefined) parent.set(Number(entry), Number(ppid));
      if (kb !== undefined) rss.set(Number(entry), Number(kb) * 1024);
    } catch {
      // The process exited between the listing and the read.
    }
  }
  const inTree = (pid) => {
    for (let current = pid, hops = 0; current > 1 && hops < 64; hops += 1) {
      if (current === root) return true;
      current = parent.get(current) ?? 0;
    }
    return false;
  };
  let total = 0;
  for (const [pid, bytes] of rss) if (inTree(pid)) total += bytes;
  return total;
}

/** Parent side: run one child sample under a hard timeout, polling tree RSS. */
function sample(command, args, hardTimeoutMs) {
  return new Promise((resolvePromise) => {
    const started = performance.now();
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let peakTree;
    let timedOut = false;
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const poll = setInterval(() => {
      const bytes = treeRssBytes(child.pid);
      if (bytes !== undefined) peakTree = Math.max(peakTree ?? 0, bytes);
    }, 50);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, hardTimeoutMs);
    child.on('close', (code) => {
      clearInterval(poll);
      clearTimeout(timer);
      const wallMs = performance.now() - started;
      if (timedOut || code !== 0) {
        resolvePromise({ ok: false, timedOut, wallMs, error: stderr.trim().split('\n').at(-1) });
        return;
      }
      resolvePromise({ ok: true, wallMs, peakTreeRssBytes: peakTree, ...JSON.parse(stdout) });
    });
  });
}

/** Run every browser operation `samples` times on one fixture and summarize. */
export async function runBrowserStages({ id, childArgs, samples, timeoutMs }) {
  const hardTimeoutMs = timeoutMs * 2 + 30_000;
  const operations = {};
  for (const operation of BROWSER_OPERATIONS) {
    const runs = [];
    for (let run = 0; run < samples; run += 1) {
      runs.push(await sample(process.execPath, childArgs(operation), hardTimeoutMs));
    }
    const done = runs.filter((entry) => entry.ok);
    const stageMs = (stage) =>
      done.map((entry) => entry.report.stages.find((record) => record.stage === stage)?.ms ?? 0);
    const main = operation === 'audit-publication' ? 'audit' : 'export';
    const stats = (values) => {
      const described = describe(values);
      return { n: described.n, p50: round(described.median), max: round(described.max) };
    };
    operations[operation] = {
      samples: runs.length,
      completed: done.length,
      timedOut: runs.filter((entry) => entry.timedOut).length,
      failures: runs.filter((entry) => !entry.ok && !entry.timedOut).map((entry) => entry.error),
      timeoutMs,
      hardTimeoutMs,
      [`${main}Ms`]: stats(stageMs(main)),
      ...(main === 'export' ? { compileMs: stats(stageMs('compile')) } : {}),
      wallMs: stats(done.map((entry) => entry.wallMs)),
      peakNodeRssBytes: Math.max(0, ...done.map((entry) => entry.nodeMaxRssBytes)),
      ...(done.some((entry) => entry.peakTreeRssBytes !== undefined)
        ? { peakTreeRssBytes: Math.max(0, ...done.map((entry) => entry.peakTreeRssBytes ?? 0)) }
        : {}),
      ...(main === 'export' ? { outputBytes: done.at(-1)?.report.counts.outputBytes } : {}),
    };
    console.log(`stage-bench: ${id} ${operation} done (${done.length}/${runs.length})`);
  }
  return { fixture: id, operations };
}
