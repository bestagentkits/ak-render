/**
 * A signal at any moment before a frame export ends leaves neither file. The
 * browser is stood in for, and signals are raised inside the process, so this
 * runs the same on every system.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const moment = vi.hoisted(() => ({
  at: 'nothing' as string,
  raise(where: string) {
    if (moment.at === where) process.emit('SIGINT', 'SIGINT');
  },
}));

vi.mock('../../src/canvas/io/export-pdf.js', async (original) => ({
  ...(await original<typeof import('../../src/canvas/io/export-pdf.js')>()),
  drawPdf: async () => {
    moment.raise('drawing');
    return Buffer.from('%PDF-1.4 stand-in');
  },
}));
vi.mock('../../src/canvas/io/export-raster.js', async (original) => ({
  ...(await original<typeof import('../../src/canvas/io/export-raster.js')>()),
  drawRaster: async (_frame: unknown, options: { staged: string }) => {
    writeFileSync(options.staged, 'stand-in');
    moment.raise('drawing');
    return { width: 1, height: 1, tiles: 1 };
  },
}));
vi.mock('../../src/canvas/io/write-file.js', async (original) => {
  const real = await original<typeof import('../../src/canvas/io/write-file.js')>();
  return {
    ...real,
    placeStaged: (staged: string, path: string, force: boolean) => {
      const problem = real.placeStaged(staged, path, force);
      moment.raise(path.endsWith('.report.json') ? 'report placed' : 'file placed');
      return problem;
    },
  };
});

const { runExport } = await import('../../src/canvas/cli/export.js');
const { SHOWCASE } = await import('./canvas-export-fixtures.js');

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'canvas-cancel-'));
  writeFileSync(join(folder, 's.akdesign'), readFileSync(SHOWCASE));
});
afterEach(() => {
  moment.at = 'nothing';
  rmSync(folder, { recursive: true, force: true });
});

async function run(format: string, more: string[] = []) {
  let out = '';
  const code = await runExport(
    [join(folder, 's.akdesign'), ...more],
    { stdout: (s: string) => (out += s), stderr: () => undefined },
    { frame: 'page', format, json: true },
  );
  return { code, answer: JSON.parse(out) };
}

/** Raise the signal on the first turn of the event loop after the command listens. */
function raiseOnceListening(): () => void {
  let raised = false;
  const seen = (name: string | symbol) => {
    if (name !== 'SIGINT' || raised) return;
    raised = true;
    setImmediate(() => process.emit('SIGINT', 'SIGINT'));
  };
  process.on('newListener', seen);
  return () => process.removeListener('newListener', seen);
}

describe.each(['svg', 'png', 'jpeg', 'pdf', 'html'])('a signal during a %s export', (format) => {
  const output = `s.${format === 'jpeg' ? 'jpg' : format}`;
  const moments = ['listening', 'file placed', 'report placed'];
  if (!['svg', 'html'].includes(format)) moments.push('drawing');

  it.each(moments)('raised when %s ends it with neither file', async (when) => {
    moment.at = when;
    const stop = when === 'listening' ? raiseOnceListening() : () => undefined;
    try {
      const { code, answer } = await run(format);
      expect(answer.error?.code).toBe('CANCELLED');
      expect(code).toBe(1);
      expect(readdirSync(folder)).toEqual(['s.akdesign']);
      expect(process.listenerCount('SIGINT')).toBeLessThan(2);
    } finally {
      stop();
    }
  });

  it('puts the files --force was replacing back as they were', async () => {
    const report = `${output}.report.json`;
    for (const at of ['file placed', 'report placed']) {
      writeFileSync(join(folder, output), 'mine');
      writeFileSync(join(folder, report), 'my report');
      moment.at = at;
      const { code } = await run(format, ['--force']);
      expect(code).toBe(1);
      expect(readFileSync(join(folder, output), 'utf8')).toBe('mine');
      expect(readFileSync(join(folder, report), 'utf8')).toBe('my report');
      expect(readdirSync(folder).sort()).toEqual(
        ['s.akdesign', output, report].map((f) => basename(f)),
      );
    }
  });
});

const real = process.platform === 'win32' ? it.skip : it;
describe('a real signal', () => {
  // Windows has no POSIX signals to send to a process.
  real('sent while an SVG is being written ends it with neither file', async () => {
    const seen = (name: string | symbol) => {
      if (name !== 'SIGTERM') return;
      process.removeListener('newListener', seen);
      // Sent from inside the export's own work, so it is handled only if the loop turns.
      queueMicrotask(() => process.kill(process.pid, 'SIGTERM'));
    };
    process.on('newListener', seen);
    const { code, answer } = await run('svg');
    expect(answer.error?.code).toBe('CANCELLED');
    expect(code).toBe(1);
    expect(readdirSync(folder)).toEqual(['s.akdesign']);
  });
});
