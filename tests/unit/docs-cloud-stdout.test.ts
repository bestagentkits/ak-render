/** `docs cloud pull` and `export` to standard output, from a real process. */

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cloudWorker, TOKEN } from './support/cloud-docs-harness.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const dir = mkdtempSync(join(tmpdir(), 'ak-docs-cloud-stdout-'));
const built = resolve('test-results', 'docs-cloud-stdout-cli.mjs');
const SPEC = {
  version: 1,
  meta: { title: 'Note' },
  blocks: [{ type: 'text', id: 'intro', text: 'kept words' }],
};

describe.skipIf(process.platform === 'win32')('docs cloud to standard output', () => {
  let server: Server;
  let url = '';
  let id = '';

  beforeAll(async () => {
    buildSync({
      entryPoints: [resolve('src/cli.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      outfile: built,
      logLevel: 'error',
    });
    const worker = cloudWorker();
    id = (await worker
      .device()
      .create(SPEC, { idempotencyKey: 'stdout' })
      .then((made) => {
        if (!made.ok) throw new Error(made.message);
        return made.document.id;
      })) as string;
    // The in-memory Worker, reachable from the child over loopback.
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const answer = await worker.fetch(`https://render.example${request.url}`, {
        method: request.method as string,
        headers: request.headers as Record<string, string>,
        ...(chunks.length > 0 ? { body: Buffer.concat(chunks).toString() } : {}),
      });
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      response.end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
    rmSync(built, { force: true });
  });

  /** Run the CLI through a shell whose standard output appends to a log. */
  async function appended(args: string) {
    const log = join(dir, 'log');
    writeFileSync(log, 'earlier text\n');
    const child = spawn('sh', ['-c', `"${process.execPath}" "${built}" ${args} >> log`], {
      cwd: dir,
      env: { ...process.env, AK_RENDER_CLOUD_URL: url, AK_RENDER_API_KEY: TOKEN },
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (text) => {
      stderr += text;
    });
    const status = await new Promise((done) => child.on('close', done));
    expect(status, stderr).toBe(0);
    return { log: readFileSync(log, 'utf8'), stderr };
  }

  /** The earlier text, then the document and nothing else. */
  function expectDocument(log: string) {
    expect(log.startsWith('earlier text\n{\n')).toBe(true);
    expect(JSON.parse(log.slice('earlier text\n'.length))).toEqual(SPEC);
  }

  it.each(['', ' --overwrite', ' --json'])('pull%s keeps the log', async (options) => {
    const { log, stderr } = await appended(`docs cloud pull ${id} --out /dev/stdout${options}`);
    expectDocument(log);
    expect(stderr).not.toContain('cloud push');
    if (options === ' --json') expect(JSON.parse(stderr)).not.toHaveProperty('next');
    expect(stderr).toContain(options === ' --json' ? '"revision"' : 'wrote revision 1');
  });

  it('says nothing when standard error joins the output', async () => {
    const { log } = await appended(`docs cloud pull ${id} --out /dev/stdout 2>&1`);
    expectDocument(log);
  });

  it('reports a broken pipe once as JSON on stderr and exits 2', async () => {
    // The POSIX shell's `:` closes the pipe without reading or adding a diagnostic.
    const child = spawn(
      'sh',
      [
        '-c',
        `{ "${process.execPath}" "${built}" docs cloud pull ${id} --out /dev/stdout --json; echo $? > status; } | :`,
      ],
      {
        cwd: dir,
        env: { ...process.env, AK_RENDER_CLOUD_URL: url, AK_RENDER_API_KEY: TOKEN },
      },
    );
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (text) => {
      stderr += text;
    });
    await new Promise((done) => child.on('close', done));
    expect(readFileSync(join(dir, 'status'), 'utf8').trim()).toBe('2');
    expect(JSON.parse(stderr)).toMatchObject({
      ok: false,
      code: 'IO_ERROR',
      message: expect.stringContaining('EPIPE'),
    });
  });

  it('export appends the page and nothing else', async () => {
    const { log, stderr } = await appended(`docs cloud export ${id} --out /dev/stdout`);
    expect(log.toLowerCase().startsWith('earlier text\n<!doctype html>')).toBe(true);
    expect(log.trimEnd().endsWith('</html>')).toBe(true);
    expect(stderr).toContain('wrote the published copy');
  });
});
