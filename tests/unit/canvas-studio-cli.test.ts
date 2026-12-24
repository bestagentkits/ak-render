/** The port `canvas studio` asks for. The server is replaced, so nothing listens. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';
import { studioCommand } from '../../src/canvas/cli/studio.js';

const asked = vi.hoisted(() => [] as Array<number | undefined>);
vi.mock('../../src/canvas/studio/studio-server.js', () => ({
  startCanvasStudio: async (options: { port?: number }) => {
    asked.push(options.port);
    return { url: 'http://127.0.0.1/', port: options.port, close: async () => {} };
  },
}));

const base = mkdtempSync(join(tmpdir(), 'ak-studio-port-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

it('gives a folder one port, however it is reached', async () => {
  const real = join(base, 'designs');
  mkdirSync(real);
  symlinkSync(real, join(base, 'link'), 'junction');
  const io = { stdout: () => {}, stderr: () => {} };
  for (const path of [real, join(base, 'link')])
    expect(await studioCommand([path], io, { json: false })).toBe(0);
  expect(asked[1]).toBe(asked[0]);
});
