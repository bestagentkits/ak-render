/**
 * The local asset route must release every file it opens: an aborted range
 * request (a video seeking, or stopping after its metadata), `cancel`,
 * `disable` and `server.close()` each close the read stream. Counted through
 * /proc/self/fd, so it runs on Linux only.
 */

import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { type ClientRequest, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { type LocalLiveServer, startLocalLiveServer } from '../../src/live/live-local-server.js';

const FD_DIR = '/proc/self/fd';
const SIZE = 300 * 1024 * 1024;
const N = 12;

const dir = mkdtempSync(join(tmpdir(), 'ak-live-streams-'));
mkdirSync(join(dir, 'assets'));
const big = join(dir, 'assets', 'big.mp4');
// A sparse 300 MB file whose first bytes pass the mp4 type check.
const fd = openSync(big, 'w');
writeSync(fd, Buffer.from([0, 0, 0, 0x18, ...Buffer.from('ftypisom')]));
ftruncateSync(fd, SIZE);
closeSync(fd);
const target = realpathSync(big);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Open descriptors of this process that point at the big file. */
function openToFile(): number {
  let count = 0;
  for (const entry of readdirSync(FD_DIR)) {
    try {
      if (readlinkSync(join(FD_DIR, entry)) === target) count += 1;
    } catch {
      // closed while listing
    }
  }
  return count;
}

async function settle(expected: number, within = 1000): Promise<number> {
  const until = Date.now() + within;
  let count = openToFile();
  while (count !== expected && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    count = openToFile();
  }
  return count;
}

let server: LocalLiveServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function setup() {
  server = await startLocalLiveServer({ assetDir: dir });
  const reg = server.registry;
  const outcome = await reg.start('alice', { title: 'Streams' });
  if (!('sessionId' in outcome)) throw new Error('no session');
  const token = decodeURIComponent(outcome.previewUrl.split('#t=')[1] ?? '');
  const id = outcome.sessionId;
  reg.update('alice', {
    sessionId: id,
    baseRevision: 0,
    idempotencyKey: 'a',
    ops: [
      {
        op: 'add',
        path: '/blocks/-',
        value: {
          type: 'video',
          id: 'big',
          title: 'Big',
          src: 'assets/big.mp4',
          fallback: { description: 'A long recording.' },
        },
      },
    ],
  });
  const origin = server.origin;
  const snap = (await (
    await fetch(`${origin}/v1/live/${id}/snapshot`, { headers: { 'x-live-viewer': token } })
  ).json()) as { assets?: string };
  const url = `${origin}/v1/live/${id}/m/${snap.assets}/assets/big.mp4`;
  return { reg, id, url };
}

/** Start a range request and resolve once its first chunk arrived; the body is left paused. */
function openRange(url: string, start: number): Promise<ClientRequest> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { headers: { range: `bytes=${start}-` } }, (res) => {
      expect(res.statusCode).toBe(206);
      res.once('data', () => {
        res.pause();
        resolve(req);
      });
      res.on('error', () => {});
    });
    req.on('error', () => {});
    req.once('error', reject);
    req.end();
  });
}

describe.skipIf(!existsSync(FD_DIR))('local asset streams', () => {
  it('close the file when the viewer aborts a range request', async () => {
    const { url } = await setup();
    const requests: ClientRequest[] = [];
    for (let i = 0; i < N; i += 1) requests.push(await openRange(url, i * 1024 * 1024));
    expect(openToFile()).toBeGreaterThan(0);
    for (const req of requests) req.destroy();
    expect(await settle(0)).toBe(0);
    await server?.close();
    server = undefined;
    expect(await settle(0)).toBe(0);
  });

  it('close open streams on cancel and on disable', async () => {
    const { reg, id, url } = await setup();
    for (let i = 0; i < N; i += 1) await openRange(url, i * 4096);
    expect(openToFile()).toBeGreaterThan(0);
    expect(reg.cancel('alice', id)).toMatchObject({ ok: true });
    expect(await settle(0)).toBe(0);
    await server?.close();

    const next = await setup();
    for (let i = 0; i < N; i += 1) await openRange(next.url, i * 4096);
    expect(openToFile()).toBeGreaterThan(0);
    expect(next.reg.disable('alice', next.id)).toMatchObject({ ok: true });
    expect(await settle(0)).toBe(0);
  });

  it('close open streams on server.close()', async () => {
    const { url } = await setup();
    for (let i = 0; i < N; i += 1) await openRange(url, i * 4096);
    expect(openToFile()).toBeGreaterThan(0);
    await server?.close();
    server = undefined;
    expect(await settle(0)).toBe(0);
  });

  it('still serves a whole small range to the end', async () => {
    const { url } = await setup();
    const res = await fetch(url, { headers: { range: 'bytes=0-65535' } });
    expect(res.status).toBe(206);
    expect((await res.arrayBuffer()).byteLength).toBe(65536);
    expect(await settle(0)).toBe(0);
  });
});
