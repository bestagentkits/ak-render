/**
 * Cloud Docs from the command line and Studio's routes: comparisons of specs
 * without block ids, refusals with a next step that works, and text a
 * terminal can safely show. Against the real documents Worker.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { run } from '../../src/cli.js';
import { runDocsCloudCommand } from '../../src/cli-docs-cloud.js';
import { cloudId } from '../../src/cloud/cloud-document-store.js';
import { createCloudBackend } from '../../src/studio/docs/docs-cloud-backend.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { cloudWorker, ORIGIN, TOKEN } from './support/cloud-docs-harness.js';

// Real compiles and the real Worker: slow runners need more than the default.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const browser = globalThis.fetch;
const PERSON = { kind: 'person' } as const;

/** No block ids, as a hand-written spec has none. */
const plainNote = (one = 'uno', two = 'dos', title = 'Note') => ({
  version: 1,
  meta: { title },
  blocks: [
    { type: 'text', text: one },
    { type: 'text', text: two },
  ],
});

let bundle: string;
beforeAll(async () => {
  bundle = await buildEditorCompiler();
}, 120_000);

let folder: string;
let studio: DocsStudio | undefined;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'ak docs follow-'));
});
afterEach(async () => {
  await studio?.close();
  studio = undefined;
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

async function json(worker: Worker, ...argv: string[]) {
  const answer = await command(worker, [...argv, '--json']);
  return { ...JSON.parse(answer.stdout), exit: answer.exit };
}

/** What a shell makes of a printed `ak-render docs cloud …` command. */
function shellWords(printed: string): string[] {
  const out = execFileSync('sh', ['-c', `printf '%s\\0' ${printed}`], { encoding: 'utf8' });
  const words = out.split('\0').slice(0, -1);
  expect(words.slice(0, 3)).toEqual(['ak-render', 'docs', 'cloud']);
  return words.slice(3);
}

function file(name: string, value: unknown): string {
  const path = join(folder, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

async function push(worker: Worker, value: unknown, name = 'my notes.json') {
  const path = file(name, value);
  const pushed = await json(worker, 'push', path);
  expect(pushed, JSON.stringify(pushed)).toMatchObject({ exit: 0 });
  return { path, id: pushed.id as string };
}

async function open(worker: Worker) {
  studio = await startDocsStudio({
    editorCompiler: bundle,
    backend: createCloudBackend({
      store: worker.device(),
      editorCompiler: bundle,
      draftScope: 'scope-under-test',
    }),
  });
  const session = studio.url.split('/')[4] as string;
  const read = async (path: string, init?: RequestInit) => {
    const response = await browser(`${(studio as DocsStudio).url}${path}`, init);
    return { status: response.status, text: await response.text() };
  };
  return {
    read,
    get: async (path: string) => {
      const answer = await read(path);
      return { status: answer.status, body: JSON.parse(answer.text) };
    },
    post: async (route: string, body: unknown) => {
      const answer = await read(route, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ak-docs': session },
        body: JSON.stringify(body),
      });
      return { status: answer.status, body: JSON.parse(answer.text) };
    },
    /** The spec the editor opens with. */
    source: async (id: string) => {
      const page = await read(`page/${id}`);
      const found =
        /<script type="application\/json" id="ak-edit-source">([\s\S]*?)<\/script>/u.exec(
          page.text,
        );
      return JSON.parse((found as RegExpExecArray)[1] as string);
    },
  };
}

describe('specs without block ids', () => {
  it('saving the page unchanged adds no revision', async () => {
    const worker = cloudWorker();
    const { id } = await push(worker, plainNote());
    const app = await open(worker);
    const source = await app.source(id);
    expect(source.blocks[0].id).toEqual(expect.any(String));
    const reply = await app.post('api/save', { id, base: '1', spec: source });
    expect(reply.body).toMatchObject({ status: 'saved', revision: '1' });
    expect((await json(worker, 'history', id)).revisions).toHaveLength(1);
  });

  it('a conflict lists only the block each side changed', async () => {
    const worker = cloudWorker();
    const { id } = await push(worker, plainNote());
    const app = await open(worker);
    const source = await app.source(id);
    await worker.device().save({
      id,
      spec: plainNote('THEIRS'),
      baseRevision: '1',
      actor: PERSON,
    });
    const mine = structuredClone(source);
    mine.blocks[1].text = 'MINE';
    const both = await app.post('api/conflict', { id, base: '1', head: '2', spec: mine });
    expect(both.body.theirs.blocks).toEqual([
      expect.objectContaining({ kind: 'changed', excerpt: 'THEIRS' }),
    ]);
    expect(both.body.mine.blocks).toEqual([
      expect.objectContaining({ kind: 'changed', excerpt: 'MINE' }),
    ]);
    const history = await app.get(`api/diff?id=${id}&revision=1`);
    expect(history.body.blocks).toEqual([expect.objectContaining({ kind: 'changed' })]);
  });

  it('the diff command names the block that changed', async () => {
    const worker = cloudWorker();
    const { id } = await push(worker, plainNote());
    await worker.device().save({
      id,
      spec: plainNote('uno', 'DOS'),
      baseRevision: '1',
      actor: PERSON,
    });
    const answer = await command(worker, ['diff', id, '1', '2']);
    expect(answer.stdout.trim().split('\n')).toEqual([
      expect.stringMatching(/^changed text \S+$/u),
    ]);
  });
});

describe('refusals', () => {
  it('an export names a revision that is not there and writes no file', async () => {
    const worker = cloudWorker();
    const { id } = await push(worker, plainNote());
    const out = join(folder, 'page.html');
    for (const [history, missing] of [
      ['7', '7'],
      ['latest', 'latest'],
      ['All', 'All'],
      ['1,9', '9'],
    ] as const) {
      const refused = await json(
        worker,
        'export',
        id,
        '--editable',
        '--history',
        history,
        '--out',
        out,
      );
      expect(refused).toMatchObject({
        exit: 1,
        ok: false,
        remediation: { command: `ak-render docs cloud history ${id}` },
      });
      expect(refused.message).toContain(`no revision "${missing}"`);
      expect(refused.message).toContain(`docs cloud history ${id}`);
      expect(existsSync(out)).toBe(false);
    }
    const app = await open(worker);
    const route = await app.get(`api/export?id=${id}&kind=editable&history=7`);
    expect(route.status).toBe(422);
    expect(route.body.message).toContain('no revision "7"');
  });

  it('pushing again after a delete names the command that makes a new document', async () => {
    const worker = cloudWorker();
    const { path, id } = await push(worker, plainNote());
    const deleted = await worker.fetch(`${ORIGIN}/v1/documents/${cloudId(id)}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(deleted.status).toBeLessThan(300);
    const refused = await json(worker, 'push', path);
    expect(refused).toMatchObject({ exit: 1, ok: false });
    expect(refused.message).toContain('deleted');
    expect((await json(worker, 'list')).documents).toHaveLength(0);
    const next = shellWords(refused.remediation.command);
    expect(next).toEqual(['push', path, '--new']);
    expect(await json(worker, ...next)).toMatchObject({ exit: 0, revision: '1' });
  });

  it('a missing revision of a readable document is not reported as lost access', async () => {
    const worker = cloudWorker();
    const { id } = await push(worker, plainNote());
    for (const argv of [
      ['diff', id, '9'],
      ['diff', id, '1', '9'],
      ['restore', id, '7'],
    ]) {
      const refused = await json(worker, ...argv);
      expect(refused.message).toContain('has no revision');
      expect(refused.message).not.toContain('deleted');
      expect(refused.remediation.command).toBe(`ak-render docs cloud history ${id}`);
      const text = await command(worker, argv);
      expect(text.stderr).toContain('has no revision');
    }
    const unknown = await json(worker, 'diff', 'doc-0000000000000000', '1');
    expect(unknown.message).not.toContain('has no revision');
  });

  it('next commands keep the Workspace', async () => {
    const worker = cloudWorker();
    const answer = await json(worker, 'history', 'doc-0000000000000000', '--workspace', 'ws_team');
    expect(answer.remediation.command).toBe('ak-render docs cloud list --workspace ws_team');
  });

  it('usage errors and help list the arguments of each action', async () => {
    const worker = cloudWorker();
    const refused = await command(worker, ['pull', 'doc-abc']);
    expect(refused.exit).toBe(2);
    expect(refused.stderr).toContain('docs cloud pull <id> --out <spec.json>');
    expect(refused.stderr).toContain('next: ak-render docs cloud --help');
    const unknown = await command(worker, ['nothing']);
    for (const form of ['push <spec> [--new | --to <id> --base <revision>]', 'diff <id> <from>']) {
      expect(unknown.stderr).toContain(form);
    }
    let out = '';
    const io = {
      stdout: (text: string) => {
        out += text;
      },
      stderr: () => {},
    };
    expect(await run(['docs', 'cloud', '--help'], io)).toBe(0);
    for (const form of ['pull <id> --out <spec.json>', 'restore <id> <revision>', 'export <id>']) {
      expect(out).toContain(form);
    }
  });
});

describe('updating a document from the command line', () => {
  it('pull, edit and push with the printed command; a stale base keeps both', async () => {
    const worker = cloudWorker();
    const { id } = await push(worker, plainNote());
    const first = join(folder, 'first copy.json');
    const second = join(folder, 'second.json');
    const pulled = await command(worker, ['pull', id, '--out', first]);
    await command(worker, ['pull', id, '--out', second]);
    const printed = /(ak-render docs cloud push .*)$/mu.exec(pulled.stdout)?.[1] as string;
    const update = shellWords(printed);
    expect(update).toEqual(['push', first, '--to', id, '--base', '1']);

    const mine = JSON.parse(readFileSync(first, 'utf8'));
    expect(await json(worker, ...update)).toMatchObject({ revision: '1', unchanged: true });
    mine.blocks[0].text = 'edited';
    writeFileSync(first, JSON.stringify(mine));
    worker.network.fault = 'lost';
    expect(await json(worker, ...update)).toMatchObject({ code: 'NETWORK' });
    worker.network.fault = undefined;
    // The reply was lost, the write was not: the same command replays it.
    expect(await json(worker, ...update)).toMatchObject({ id, revision: '2' });

    const other = JSON.parse(readFileSync(second, 'utf8'));
    other.blocks[1].text = 'other';
    writeFileSync(second, JSON.stringify(other));
    const stale = await json(worker, 'push', second, '--to', id, '--base', '1');
    expect(stale).toMatchObject({ exit: 1, code: 'REVISION_CONFLICT' });
    expect(stale.message).toContain('revision 2');
    expect(JSON.parse(readFileSync(second, 'utf8')).blocks[1].text).toBe('other');
    const next = shellWords(stale.remediation.command);
    expect(next.slice(0, 2)).toEqual(['pull', id]);
    expect(await json(worker, ...next)).toMatchObject({ exit: 0, revision: '2' });
    expect((await json(worker, 'list')).documents).toHaveLength(1);
  });

  it('a plain push says when it makes a new document and when it does not', async () => {
    const worker = cloudWorker();
    const path = file('note.json', plainNote());
    expect((await command(worker, ['push', path])).stdout).toContain('as a new document doc-');
    const again = (await command(worker, ['push', path])).stdout;
    expect(again).toContain('nothing new was created');
    expect(again).not.toContain('as a new document');
    for (const argv of [
      ['push', path, '--to', 'doc-abc'],
      ['push', path, '--base', '1'],
      ['push', path, '--to', 'doc-abc', '--base', '1', '--new'],
    ]) {
      expect((await command(worker, argv)).exit).toBe(2);
    }
  });
});

describe('text written to a terminal', () => {
  it('carries no control characters from titles and summaries; JSON keeps them escaped', async () => {
    const worker = cloudWorker();
    const nasty = 'Plan \u001b]0;PWNED\u0007\u001b[2J\u009b\u202espoof';
    const { id } = await push(worker, plainNote('a', 'b', nasty));
    await worker.device().save({
      id,
      spec: plainNote('c', 'b', nasty),
      baseRevision: '1',
      actor: PERSON,
      message: `${nasty}\r\n9  forged line`,
    });
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the characters under test
    const unsafe = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
    const list = await command(worker, ['list']);
    expect(list.stdout).toContain('spoof');
    expect(list.stdout).not.toMatch(unsafe);
    const history = await command(worker, ['history', id]);
    expect(history.stdout).not.toMatch(unsafe);
    expect(history.stdout.trim().split('\n')).toHaveLength(2);
    for (const argv of [
      ['list', '--json'],
      ['history', id, '--json'],
    ]) {
      const answer = await command(worker, argv);
      expect(answer.stdout.trimEnd()).not.toMatch(unsafe);
      expect(answer.stdout).not.toContain('\n9  forged');
      expect(JSON.stringify(JSON.parse(answer.stdout))).toContain('\u202e');
    }
  });
});

describe('a reply that is not from the service', () => {
  it('is a bad gateway to the app, never a success', async () => {
    const worker = cloudWorker();
    const { id } = await push(worker, plainNote());
    const app = await open(worker);
    worker.network.fault = 'portal';
    for (const route of ['api/documents', `api/document?id=${id}`, `page/${id}`]) {
      const answer = await app.get(route);
      expect(answer.status).toBe(502);
      expect(answer.body.code).toBe('BAD_RESPONSE');
    }
  });
});
