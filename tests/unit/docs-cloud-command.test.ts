/** `ak-render docs cloud`, against the real documents Worker. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run } from '../../src/cli.js';
import { runDocsCloudCommand } from '../../src/cli-docs-cloud.js';
import { cloudWorker, ORIGIN, TOKEN } from './support/cloud-docs-harness.js';

// Real compiles and the real Worker: slow runners need more than the default.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const PERSON = { kind: 'person' } as const;
const note = (text: string) => ({
  version: 1,
  meta: { title: 'Note' },
  blocks: [{ type: 'text', id: 'intro', text }],
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('ak-render docs cloud', () => {
  async function cli(worker: ReturnType<typeof cloudWorker>, ...argv: string[]) {
    let stdout = '';
    let stderr = '';
    const exit = await runDocsCloudCommand(
      [...argv, '--json'],
      {
        stdout: (text: string) => {
          stdout += text;
        },
        stderr: (text: string) => {
          stderr += text;
        },
      },
      {
        variables: { AK_RENDER_CLOUD_URL: ORIGIN, AK_RENDER_API_KEY: TOKEN },
        fetch: worker.fetch,
      },
    );
    expect(stdout + stderr).not.toContain(TOKEN);
    const body = JSON.parse(stdout);
    return { ...body, stderr, exit };
  }

  it('pushes once however often it is run, then reads, restores and exports', async () => {
    const worker = cloudWorker();
    const folder = mkdtempSync(join(tmpdir(), 'ak-docs-cloud-'));
    try {
      const file = join(folder, 'notes.yaml');
      writeFileSync(file, `# comment\n${JSON.stringify(note('first'))}`);
      worker.network.fault = 'lost';
      expect(await cli(worker, 'push', file)).toMatchObject({ exit: 1, code: 'NETWORK' });
      worker.network.fault = undefined;
      const pushed = await cli(worker, 'push', file);
      expect(pushed, JSON.stringify(pushed)).toMatchObject({ exit: 0, revision: '1' });
      expect(pushed.stderr).toContain('comments');
      expect((await cli(worker, 'list')).documents).toHaveLength(1);

      writeFileSync(file, JSON.stringify(note('second')));
      expect((await cli(worker, 'push', file)).id).not.toBe(pushed.id);

      const spec = join(folder, 'pulled.json');
      expect(await cli(worker, 'pull', pushed.id, '--out', spec)).toMatchObject({ exit: 0 });
      expect(readFileSync(spec, 'utf8')).toContain('first');
      expect(await cli(worker, 'pull', pushed.id, '--out', spec)).toMatchObject({ exit: 2 });

      await worker.device().save({
        id: pushed.id,
        spec: note('changed'),
        baseRevision: '1',
        actor: PERSON,
      });
      expect((await cli(worker, 'diff', pushed.id, '1')).diff.same).toBe(false);
      expect(await cli(worker, 'restore', pushed.id, '1')).toMatchObject({ revision: '3' });
      expect((await cli(worker, 'history', pushed.id)).revisions).toHaveLength(3);

      const out = join(folder, 'page.html');
      expect(await cli(worker, 'export', pushed.id, '--out', out)).toMatchObject({ exit: 0 });
      const html = readFileSync(out, 'utf8');
      expect(html).not.toContain('ak-edit-source');
      expect(html).not.toContain(pushed.id.slice(4));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('names a local file instead of uploading around it', async () => {
    const worker = cloudWorker();
    const folder = mkdtempSync(join(tmpdir(), 'ak-docs-cloud-'));
    try {
      const file = join(folder, 'picture.json');
      writeFileSync(
        file,
        JSON.stringify({
          version: 1,
          meta: { title: 'Picture' },
          blocks: [{ type: 'image', src: 'assets/cover.png', alt: 'cover' }],
        }),
      );
      expect(await cli(worker, 'push', file)).toMatchObject({
        exit: 1,
        code: 'LOCAL_ASSETS',
        message: expect.stringContaining('assets/cover.png'),
      });
      expect(worker.sent).toHaveLength(0);
      expect(await cli(worker, 'push', file, '--token=abc')).toMatchObject({
        exit: 2,
        message: expect.stringMatching(
          /^unknown option --token\. Usage: ak-render docs cloud push /,
        ),
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('ak-render docs', () => {
  it('hands cloud to the Cloud commands, which take the token from the environment only', async () => {
    vi.stubEnv('AK_RENDER_CLOUD_URL', '');
    vi.stubEnv('AK_RENDER_ACCESS_TOKEN', '');
    vi.stubEnv('AK_RENDER_API_KEY', '');
    let out = '';
    const io = {
      stdout: (text: string) => {
        out += text;
      },
      stderr: (text: string) => {
        out += text;
      },
    };
    expect(await run(['docs', 'cloud', 'list', '--json'], io)).toBe(2);
    expect(JSON.parse(out)).toMatchObject({ ok: false, code: 'CONFIG' });
    out = '';
    await run(['docs', '--help'], io);
    expect(out).toContain('docs cloud');
  });
});
