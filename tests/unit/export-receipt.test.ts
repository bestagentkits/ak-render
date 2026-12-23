import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/export/page-export.js', async (actual) => ({
  ...(await actual<typeof import('../../src/export/page-export.js')>()),
  exportPage: async ({ out, format }: { out: string; format: string }) => ({
    out,
    format,
    bytes: 1,
    ms: 1,
    scenes: 0,
    renderer: '',
    browser: { source: 'flag', path: 'x', version: '0' },
    missingAssets: 0,
    blockedRequests: 0,
  }),
}));

const { run } = await import('../../src/cli.js');

// Every case writes to /dev/stdout, which Windows does not have.
describe.skipIf(process.platform === 'win32')('a PNG or PDF written to standard output', () => {
  it.each(['png', 'pdf'])('%s: the receipt does not follow the file data', async (format) => {
    for (const extra of [[], ['--json']]) {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const code = await run(
        ['export', '-', '--format', format, '--out', '/dev/stdout', ...extra],
        {
          stdout: (text) => stdout.push(text),
          stderr: (text) => stderr.push(text),
          stdin: () => '{"version":1,"meta":{"title":"T"},"blocks":[{"type":"text","text":"a"}]}',
        },
      );
      expect(code, stderr.join('')).toBe(0);
      expect(stdout).toEqual([]);
      expect(stderr.join('')).toContain('/dev/stdout');
    }
  });
});
