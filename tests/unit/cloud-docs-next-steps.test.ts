/**
 * What `docs cloud` says when a command did not do what it looks like, or
 * could not: each names what happened and a next step that works. Against the
 * real documents Worker.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDocsCloudCommand } from '../../src/cli-docs-cloud.js';
import { createCloudDocumentsClient } from '../../src/cloud/cloud-documents-client.js';
import { assignBlockIds } from '../../src/document/block-ids.js';
import {
  createMemoryBackend,
  createSnapshot,
  restoreSnapshot,
  snapshotBasis,
} from '../../src/document/local-history.js';
import { cloudWorker, ORIGIN, TOKEN } from './support/cloud-docs-harness.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const note = (one = 'uno', two = 'dos') => ({
  version: 1,
  meta: { title: 'Note' },
  blocks: [
    { type: 'text', text: one },
    { type: 'text', text: two },
  ],
});

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'ak docs next-'));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

type Worker = ReturnType<typeof cloudWorker>;

async function command(worker: Worker, argv: readonly string[]) {
  let stdout = '';
  let stderr = '';
  const exit = await runDocsCloudCommand(
    argv,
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
  return { exit, stdout, stderr };
}

const json = async (worker: Worker, ...argv: string[]) => {
  const answer = await command(worker, [...argv, '--json']);
  return { ...JSON.parse(answer.stdout), exit: answer.exit };
};

const file = (name: string, spec: unknown) => {
  const path = join(folder, name);
  writeFileSync(path, JSON.stringify(spec));
  return path;
};

describe('a push sent again after the document moved on', () => {
  it('writes nothing, says which revision is newest and names pull', async () => {
    const worker = cloudWorker();
    const first = file('one.json', note());
    const second = file('two.json', note('changed'));
    const { id } = await json(worker, 'push', first);
    await json(worker, 'push', second, '--to', id, '--base', '1');
    await json(worker, 'restore', id, '1');

    const again = await json(worker, 'push', second, '--to', id, '--base', '1');
    expect(again).toMatchObject({ ok: false, exit: 1 });
    expect(again.message).toContain('newest is revision 3');
    expect(again.message).toContain('nothing was written');
    expect(again.remediation.command).toContain(`docs cloud pull ${id} --out `);

    const create = await json(worker, 'push', first);
    expect(create).toMatchObject({ ok: false, exit: 1 });
    expect(create.message).toContain('newest is revision 3');
    expect(create.remediation.command).toContain(`docs cloud pull ${id} --out `);
    expect((await json(worker, 'history', id)).revisions).toHaveLength(3);
  });
});

describe('push --new with no answer', () => {
  it('says the document may already exist and names list', async () => {
    const worker = cloudWorker();
    worker.network.fault = 'lost';
    const answer = await json(worker, 'push', file('n.json', note()), '--new');
    expect(answer).toMatchObject({ ok: false, exit: 1 });
    expect(answer.message).toContain('may already exist');
    expect(answer.remediation.command).toBe('ak-render docs cloud list');
  });
});

describe('a push that only adds the ids Cloud derives', () => {
  it('says only block ids differ and they were not stored', async () => {
    const worker = cloudWorker();
    const { id } = await json(worker, 'push', file('plain.json', note()));
    const pinned = file('pinned.json', assignBlockIds(note() as never));
    const answer = await command(worker, ['push', pinned, '--to', id, '--base', '1']);
    expect(answer.exit).toBe(0);
    expect(answer.stdout).toContain('only block ids differ');
    expect(answer.stdout).toContain('not stored');
  });
});

describe('a push of what the document already holds', () => {
  const held = async (worker: Worker, path: string, id: string, base: string) => {
    const answer = await command(worker, ['push', path, '--to', id, '--base', base]);
    expect(answer.exit).toBe(0);
    expect(answer.stdout).toContain(`revision ${base} of ${id} already holds that content`);
    expect(answer.stdout).not.toContain('block ids');
  };

  it('says so for an identical file, a repeated edit and a pulled copy', async () => {
    const worker = cloudWorker();
    const first = file('same.json', note());
    const { id } = await json(worker, 'push', first);
    await held(worker, first, id, '1');

    const changed = file('changed.json', note('changed'));
    await json(worker, 'push', changed, '--to', id, '--base', '1');
    await held(worker, changed, id, '2');

    const pulled = join(folder, 'pulled.json');
    await json(worker, 'pull', id, '--out', pulled);
    await held(worker, pulled, id, '2');
  });
});

describe('a reply larger than an export can be', () => {
  it('stops being read at the limit, with no length announced', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(4 * 1024 * 1024).fill(32);
    const client = createCloudDocumentsClient({
      baseUrl: ORIGIN,
      token: TOKEN,
      fetch: async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              pulled += 1;
              if (pulled > 32) controller.close();
              else controller.enqueue(chunk);
            },
          }),
        ),
    });
    await expect(client.list({})).rejects.toMatchObject({ code: 'BAD_RESPONSE' });
    expect(pulled).toBeLessThan(8);
  });
});

describe('an answer that is not from Cloud', () => {
  it('names the address variable and what to check', async () => {
    const worker = cloudWorker();
    worker.network.fault = 'portal';
    const answer = await json(worker, 'list');
    expect(answer).toMatchObject({ ok: false, code: 'BAD_RESPONSE' });
    expect(answer.message).toContain('AK_RENDER_CLOUD_URL');
    expect(answer.message).toContain('sign-in page');
  });
});

describe('ids in a printed command', () => {
  it('never repeats a malformed id as part of a command', async () => {
    const worker = cloudWorker();
    for (const argv of [
      ['diff', 'x;echo$IFS', '1'],
      ['history', 'two words'],
      ['push', file('n.json', note()), '--to', 'a;b', '--base', '1'],
    ]) {
      const answer = await json(worker, ...argv);
      expect(answer.exit).not.toBe(0);
      expect(answer.remediation.command).toBe('ak-render docs cloud list');
      expect(JSON.stringify(answer)).not.toMatch(/echo|two words|a;b/u);
    }
  });

  it('points diff at list for a document it cannot read, at history for a revision', async () => {
    const worker = cloudWorker();
    const { id } = await json(worker, 'push', file('n.json', note()));
    const unknown = await json(worker, 'diff', `doc-${'0'.repeat(26)}`, '1');
    expect(unknown.remediation.command).toBe('ak-render docs cloud list');
    const missing = await json(worker, 'diff', id, '9');
    expect(missing.remediation.command).toBe(`ak-render docs cloud history ${id}`);
  });
});

describe('a local 3D file in a pushed spec', () => {
  it.each([
    { type: 'model-3d', src: './m.glb', title: 'Crate', summary: 'A crate.' },
    { type: 'point-cloud-3d', src: './p.xyz', title: 'Scan', summary: 'A scan.' },
  ])('is refused as other local files are: $type', async (block) => {
    const worker = cloudWorker();
    const spec = {
      version: 1,
      meta: { title: 'Scene' },
      blocks: [block],
    };
    const answer = await json(worker, 'push', file('s.json', spec));
    expect(answer).toMatchObject({ ok: false, code: 'LOCAL_ASSETS' });
    expect(answer.message).toContain(block.src);
    expect(answer.remediation.command).toContain('ak-render validate ');
    expect(worker.sent.filter((call) => call.method === 'POST')).toEqual([]);
  });
});

describe('studio started offline', () => {
  it('names the command to run again', async () => {
    const worker = cloudWorker();
    worker.network.fault = 'offline';
    const answer = await json(worker, 'studio', '--port', '0');
    expect(answer).toMatchObject({ ok: false, exit: 1, code: 'NETWORK' });
    expect(answer.remediation.command).toBe('ak-render docs cloud studio --port 0');
    expect(answer.message).toContain('not started');
  });
});

describe('a kept snapshot', () => {
  it('records what its content was built on and hands that back on restore', async () => {
    const backend = createMemoryBackend();
    const actor = { kind: 'person' } as const;
    const at = '2026-12-20T12:00:00.000Z';
    const older = { baseHash: 'h-older', base: '1' };
    const kept = await createSnapshot(backend, {
      documentId: 'd',
      baseRevision: null,
      spec: note('typed on one'),
      name: 'kept',
      actor,
      at,
      ...older,
    });
    if (!kept.ok) throw new Error(kept.message);
    const restored = await restoreSnapshot(backend, {
      documentId: 'd',
      revision: kept.snapshot.id,
      current: note('open now'),
      basis: { baseHash: 'h-new', base: '2' },
      actor,
      at: '2026-12-20T12:00:01.000Z',
      keptName: 'before',
      restoredName: 'restored',
    });
    if (!restored.ok) throw new Error(restored.message);
    expect(restored.basis).toEqual(older);
    expect(restored.kept).toMatchObject({ baseHash: 'h-new', base: '2' });
    expect(restored.restored).toMatchObject(older);
  });

  it('is current only when the file and the revision both are', () => {
    const now = { baseHash: 'h-new', base: '2' };
    expect(snapshotBasis(now, now)).toBeUndefined();
    expect(snapshotBasis({ baseHash: 'h-older', base: '1' }, now)).toEqual({
      baseHash: 'h-older',
      base: '1',
    });
    // Nothing recorded: unknown, so a save asks before it replaces anything.
    expect(snapshotBasis(undefined, now)).toEqual({ baseHash: 'unknown', base: 'unknown' });
  });
});
