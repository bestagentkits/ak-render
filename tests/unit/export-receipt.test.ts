import { describe, expect, it, vi } from 'vitest';

const faults = { merged: false, write: false };

vi.mock('../../src/write-whole.js', async (actual) => {
  const real = await actual<typeof import('../../src/write-whole.js')>();
  return {
    ...real,
    takesStandardError: (out: string) => faults.merged || real.takesStandardError(out),
  };
});
vi.mock('../../src/render/render.js', async (actual) => {
  const real = await actual<typeof import('../../src/render/render.js')>();
  return {
    ...real,
    compile: (...args: Parameters<typeof real.compile>) => ({
      ...real.compile(...args),
      warnings: [{ path: '$', message: 'careful' }],
    }),
  };
});
vi.mock('../../src/export/page-export.js', async (actual) => ({
  ...(await actual<typeof import('../../src/export/page-export.js')>()),
  exportPage: async ({ out, format }: { out: string; format: string }) =>
    faults.write
      ? Promise.reject(new ExportError('write-failed', `could not write ${out}`))
      : {
          out,
          format,
          bytes: 1,
          ms: 1,
          scenes: 0,
          renderer: '',
          browser: { source: 'flag', path: 'x', version: '0' },
          missingAssets: 0,
          blockedRequests: 0,
        },
}));

const { run } = await import('../../src/cli.js');
const { ExportError } = await import('../../src/export/export-errors.js');

async function exported(format: string, ...extra: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await run(['export', '-', '--format', format, '--out', '/dev/stdout', ...extra], {
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
    stdin: () => '{"version":1,"meta":{"title":"T"},"blocks":[{"type":"text","text":"a"}]}',
  });
  return { code, stdout: stdout.join(''), stderr: stderr.join('') };
}

// Every case writes to /dev/stdout, which Windows does not have.
describe.skipIf(process.platform === 'win32')('a PNG or PDF written to standard output', () => {
  it.each(['png', 'pdf'])('%s: the receipt does not follow the file data', async (format) => {
    for (const extra of [[], ['--json']]) {
      const said = await exported(format, ...extra);
      expect(said.code, said.stderr).toBe(0);
      expect(said.stdout).toBe('');
      expect(said.stderr).toContain('/dev/stdout');
      expect(said.stderr).toContain('careful');
      if (extra.includes('--json')) {
        expect(JSON.parse(said.stderr).warnings).toEqual([{ path: '$', message: 'careful' }]);
      }
    }
  });

  it('puts the warning in a named PDF receipt on a joined stream', async () => {
    let joined = '';
    const append = (text: string) => {
      joined += text;
    };
    const code = await run(['export', '-', '--format', 'pdf', '--out', 'named.pdf', '--json'], {
      merged: true,
      stdout: append,
      stderr: append,
      stdin: () => '{"version":1,"meta":{"title":"T"},"blocks":[{"type":"text","text":"a"}]}',
    });
    expect(code).toBe(0);
    expect(JSON.parse(joined).warnings).toEqual([{ path: '$', message: 'careful' }]);
  });

  it.each(['png', 'pdf'])('%s: says nothing where standard error joins it', async (format) => {
    faults.merged = true;
    try {
      expect(await exported(format)).toEqual({ code: 0, stdout: '', stderr: '' });
    } finally {
      faults.merged = false;
    }
  });

  it.each(['png', 'pdf'])('%s: a failed write is refused on standard error', async (format) => {
    faults.write = true;
    try {
      const said = await exported(format, '--json');
      expect(said.stdout).toBe('');
      expect(said.code).toBe(2);
      expect(said.stderr).toContain('"code": "write-failed"');
    } finally {
      faults.write = false;
    }
  });
});
