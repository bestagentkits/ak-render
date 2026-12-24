import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canvasCommand } from '../../src/canvas/cli/index.js';
import { defaultPort } from '../../src/canvas/cli/studio.js';
import {
  confine,
  listDesignFiles,
  nodeIo,
  type StudioIo,
  searchDesignFiles,
} from '../../src/canvas/studio/studio-files.js';
import { type CanvasStudio, startCanvasStudio } from '../../src/canvas/studio/studio-server.js';
import { emptyDesign } from '../../src/design/create.js';
import { designHash, serializeDesign } from '../../src/design/serialize.js';

let folder: string;
let outside: string;
let studio: CanvasStudio | undefined;
let fail = false;

const failing: StudioIo = {
  replace(file, text, check) {
    if (fail) throw new Error('disk full');
    nodeIo.replace(file, text, check);
  },
  create(file, text) {
    if (fail) throw new Error('disk full');
    nodeIo.create(file, text);
  },
};

const doc = () => emptyDesign('design-one', 'One');
const read = (name: string) => readFileSync(join(folder, name), 'utf8');

beforeEach(() => {
  // A real path, as the server resolves its folder: a temp folder may be a link.
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'ak-studio-')));
  outside = mkdtempSync(join(tmpdir(), 'ak-outside-'));
  writeFileSync(join(folder, 'a.akdesign'), serializeDesign(doc()));
  writeFileSync(join(outside, 'secret.akdesign'), serializeDesign(doc()));
  fail = false;
});
afterEach(async () => {
  await studio?.close();
  studio = undefined;
  rmSync(folder, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const start = async () => {
  studio = await startCanvasStudio({ root: folder, io: failing, home: outside });
  return studio;
};
const session = (s: CanvasStudio) => new URL(s.url).pathname.split('/')[2] ?? '';
const post = (s: CanvasStudio, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(s.url + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ak-studio': session(s), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** `fetch` will not send a foreign Host header. */
const raw = (s: CanvasStudio, headers: Record<string, string>, path = '') =>
  new Promise<number>((done, failed) => {
    const url = new URL(s.url + path);
    const method = path ? 'POST' : 'GET';
    const sent = request({ host: '127.0.0.1', port: s.port, path: url.pathname, method, headers });
    sent.on('response', (response) => {
      response.resume();
      done(response.statusCode ?? 0);
      sent.destroy();
    });
    sent.on('error', failed);
    // A declared length with no body: the answer must not wait for it.
    if (path) sent.flushHeaders();
    else sent.end();
  });

describe('confining file names', () => {
  it('accepts a design inside the folder and refuses everything that leaves it', () => {
    mkdirSync(join(folder, 'sub'));
    symlinkSync(outside, join(folder, 'linked'));
    symlinkSync(join(outside, 'secret.akdesign'), join(folder, 'link.akdesign'));
    expect(confine(folder, 'sub/b.akdesign')).toBe(join(folder, 'sub', 'b.akdesign'));
    for (const name of [
      '../secret.akdesign',
      'sub/../../x.akdesign',
      join(outside, 'secret.akdesign'),
      'linked/secret.akdesign',
      'link.akdesign',
      '.hidden.akdesign',
      'a.json',
      '',
      42,
    ])
      expect(() => confine(folder, name), String(name)).toThrow();
  });

  it('writes no new file through a linked folder that leaves the opened one', async () => {
    symlinkSync(outside, join(folder, 'linked'));
    const s = await start();
    const refused = await post(s, 'api/save-as', {
      file: 'linked/new.akdesign',
      document: serializeDesign(doc()),
    });
    expect(refused.status).toBe(403);
    expect(existsSync(join(outside, 'new.akdesign'))).toBe(false);
  });

  it('lists design files without hidden folders, packages or links', () => {
    for (const sub of ['sub', '.git', 'node_modules']) {
      mkdirSync(join(folder, sub));
      writeFileSync(join(folder, sub, 'x.akdesign'), '{}');
    }
    symlinkSync(outside, join(folder, 'linked'));
    expect(listDesignFiles(folder)).toEqual(['a.akdesign', 'sub/x.akdesign']);
  });
});

describe('the studio server', () => {
  it('serves only its session path, to its own host and origin', async () => {
    const s = await start();
    const page = await fetch(s.url);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect((await fetch(`http://127.0.0.1:${s.port}/`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${s.port}/studio/${'0'.repeat(32)}/`)).status).toBe(404);
    expect(await raw(s, { host: 'example.test' })).toBe(421);
    expect(await raw(s, { host: `127.0.0.1:${s.port}`, origin: 'http://example.test' })).toBe(403);
    const runtime = await (await fetch(`${s.url}runtime.js`)).text();
    expect(runtime.length).toBeGreaterThan(10_000);
    const outsideRead = await fetch(`${s.url}api/doc?file=..%2Fsecret.akdesign`);
    expect(outsideRead.status).toBe(403);
  });

  it('refuses a write without the session header, with another body type or an oversize body', async () => {
    const s = await start();
    const body = { file: 'a.akdesign', document: serializeDesign(doc()) };
    expect((await post(s, 'api/save-as', body, { 'x-ak-studio': 'wrong' })).status).toBe(403);
    expect((await post(s, 'api/save-as', body, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post(s, 'api/save-as', '[1]')).status).toBe(400);
    const declared = {
      host: `127.0.0.1:${s.port}`,
      'content-type': 'application/json',
      'x-ak-studio': session(s),
      'content-length': String(200 * 1024 * 1024),
    };
    expect(await raw(s, declared, 'api/save-as')).toBe(413);
  });

  it('saves a document or commands over the revision it was read at', async () => {
    const s = await start();
    const loaded = (await (await fetch(`${s.url}api/doc?file=a.akdesign`)).json()) as {
      revision: string;
    };
    const next = { ...doc(), name: 'Two' };
    const first = await post(s, 'api/save', {
      file: 'a.akdesign',
      baseRevision: loaded.revision,
      document: serializeDesign(next),
    });
    expect(await first.json()).toEqual({ saved: { revision: designHash(next) } });
    expect(read('a.akdesign')).toBe(serializeDesign(next));

    const stale = await post(s, 'api/save', {
      file: 'a.akdesign',
      baseRevision: loaded.revision,
      document: serializeDesign({ ...doc(), name: 'Three' }),
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ conflict: { head: designHash(next) } });
    expect(read('a.akdesign')).toBe(serializeDesign(next));

    const commands = await post(s, 'api/save', {
      file: 'a.akdesign',
      baseRevision: designHash(next),
      commands: [{ type: 'setName', name: 'Four' }],
    });
    expect(commands.status).toBe(200);
    expect(read('a.akdesign')).toContain('Four');
  });

  it('keeps the file when a write fails, and refuses another id', async () => {
    const s = await start();
    const before = read('a.akdesign');
    const request = {
      file: 'a.akdesign',
      baseRevision: designHash(doc()),
      document: serializeDesign({ ...doc(), name: 'Two' }),
    };
    fail = true;
    const failed = await post(s, 'api/save', request);
    expect(failed.status).toBe(500);
    expect(await failed.json()).toMatchObject({ error: { code: 'IO' } });
    expect(read('a.akdesign')).toBe(before);
    fail = false;
    const other = await post(s, 'api/save', {
      ...request,
      document: serializeDesign(emptyDesign('design-other', 'Other')),
    });
    expect(other.status).toBe(422);
    expect(read('a.akdesign')).toBe(before);
    expect((await post(s, 'api/save', request)).status).toBe(200);
  });

  it('never overwrites a write that lands between its read and its rename', async () => {
    // The same design written differently: only the bytes say the file was touched.
    const theirs = `${serializeDesign(doc())}\n\n`;
    const racing: StudioIo = {
      ...nodeIo,
      replace(file, text, check) {
        nodeIo.replace(file, text, () => {
          writeFileSync(file, theirs);
          check();
        });
      },
    };
    studio = await startCanvasStudio({ root: folder, io: racing, home: outside });
    const reply = await post(studio, 'api/save', {
      file: 'a.akdesign',
      baseRevision: designHash(doc()),
      document: serializeDesign({ ...doc(), name: 'Mine' }),
    });
    expect(reply.status).toBe(409);
    expect(read('a.akdesign')).toBe(theirs);
  });

  it('refuses to save over a read-only file', async () => {
    const s = await start();
    const before = read('a.akdesign');
    chmodSync(join(folder, 'a.akdesign'), 0o444);
    const reply = await post(s, 'api/save', {
      file: 'a.akdesign',
      baseRevision: designHash(doc()),
      document: serializeDesign({ ...doc(), name: 'Two' }),
    });
    expect(reply.status).toBe(403);
    expect(await reply.json()).toMatchObject({ error: { code: 'READ_ONLY' } });
    expect(read('a.akdesign')).toBe(before);
  });

  it('always lists the file it was started with, or does not start', async () => {
    symlinkSync(join(folder, 'a.akdesign'), join(folder, 'link.akdesign'));
    for (let i = 0; i < 501; i += 1)
      writeFileSync(join(folder, `b${String(i).padStart(3, '0')}.akdesign`), '{}');
    writeFileSync(join(folder, 'z.akdesign'), serializeDesign(doc()));
    for (const file of ['link.akdesign', 'z.akdesign']) {
      const s = await startCanvasStudio({ root: folder, file });
      try {
        const list = (await (await fetch(`${s.url}api/files`)).json()) as { files: string[] };
        expect(list.files).toContain(file);
      } finally {
        await s.close();
      }
    }
    writeFileSync(join(folder, 'z.akdesign'), '{ half');
    await expect(startCanvasStudio({ root: folder, file: 'z.akdesign' })).rejects.toThrow(
      'z.akdesign',
    );
    await expect(startCanvasStudio({ root: folder, file: 'gone.akdesign' })).rejects.toThrow(
      'gone.akdesign',
    );
  });

  it('writes a new file under a new id and never over an existing one', async () => {
    const s = await start();
    const before = read('a.akdesign');
    const taken = await post(s, 'api/save-as', {
      file: 'a.akdesign',
      document: serializeDesign(doc()),
    });
    expect(taken.status).toBe(409);
    expect(read('a.akdesign')).toBe(before);
    const made = await post(s, 'api/save-as', {
      file: 'b.akdesign',
      document: serializeDesign(doc()),
    });
    expect(made.status).toBe(200);
    expect(JSON.parse(read('b.akdesign')).id).not.toBe('design-one');
  });
});

describe('the canvas command', () => {
  const run = async (args: string[]) => {
    let err = '';
    const code = await canvasCommand(
      args,
      { stdout: () => undefined, stderr: (text) => (err += text) },
      { json: false },
    );
    return { code, err };
  };

  it('says which subcommands exist, and what one of them needs', async () => {
    expect(await run([])).toMatchObject({ code: 2, err: expect.stringContaining('studio') });
    expect((await run(['nope'])).err).toContain('unknown canvas subcommand');
    expect((await run(['import'])).err).toContain('exactly one input file');
    expect((await run(['toString'])).err).toContain('unknown canvas subcommand');
  });

  it('gives a folder the same port each time, so the browser keeps its drafts', () => {
    const ports = ['/a', '/b', '/home/x/designs'].map(defaultPort);
    expect(ports).toEqual(['/a', '/b', '/home/x/designs'].map(defaultPort));
    expect(new Set(ports).size).toBe(3);
    for (const port of ports) expect(port).toBeGreaterThanOrEqual(41_000);
    for (const port of ports) expect(port).toBeLessThan(49_000);
  });
});

describe('the list of designs', () => {
  it('says when a folder holds more than it lists', () => {
    expect(searchDesignFiles(folder).truncated).toBe(false);
    const deep = join(folder, 'a', 'b', 'c', 'd', 'e');
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, 'far.akdesign'), '{}');
    const found = searchDesignFiles(folder);
    expect(found.truncated).toBe(true);
    expect(found.files.some((file) => file.endsWith('far.akdesign'))).toBe(false);
  });
});
