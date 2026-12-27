import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { buildDeckEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { run } from '../../src/cli.js';
import { DECK_EDITOR_RUNTIME } from '../../src/deck/editor/deck-runtime.generated.js';
import { deckCompileOptions } from '../../src/deck/html/cli.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { carryDeckFiles, deckFiles } from '../../src/document/project-assets.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

const fs = createRequire(import.meta.url)('node:fs') as typeof import('node:fs');

/** A deck with a comment, notes, a lock and a figure drawn from a file beside it. */
const DECK = `# kept comment
kind: deck
version: 1
meta: { title: Harbor review, lang: en }
slides:
  - id: intro
    layout: title-content
    notes: SENTINEL-NOTES
    objects:
      - { id: title, type: text, slot: title, text: Where we are, locks: [content] }
      - { id: body, type: text, slot: body, text: Imports are up }
  - id: cloud
    layout: title-content
    objects:
      - { id: cloud-title, type: text, slot: title, text: The survey }
      - id: points
        type: block
        slot: body
        block: { type: point-cloud-3d, src: data/points.csv, summary: Survey points. }
`;
const POINTS = 'x,y,z\n0,0,0\n1,2,3\n4,5,6\n7,1,2\n';

let root: string;
let studio: DocsStudio;
let compiler: string;
beforeAll(async () => {
  compiler = await buildDeckEditorCompiler();
}, 60_000);

const put = (path: string, data: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), data);
};
const text = (path: string) => readFileSync(join(root, path), 'utf8');

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-studio-deck-')));
  put('talk.yaml', DECK);
  put('data/points.csv', POINTS);
  studio = await startDocsStudio({ root, deckCompiler: compiler });
});
afterEach(async () => {
  await studio.close();
  rmSync(root, { recursive: true, force: true });
});

type Reply = Record<string, any>;
// The server and test share an event loop. Do not reuse a connection whose
// idle timeout may have elapsed while the CLI compiled a large deck.
const get = (route: string) =>
  fetch(new URL(route, studio.url), { headers: { connection: 'close' } });
const json = async (route: string) => (await (await get(route)).json()) as Reply;
async function post(route: string, body: Reply) {
  const session = new URL(studio.url).pathname.split('/')[2] as string;
  const response = await fetch(new URL(route, studio.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ak-docs': session },
    body: JSON.stringify(body),
  });
  return (await response.json()) as Reply;
}
const list = async (q = ''): Promise<Reply[]> =>
  (await json(`api/documents?q=${encodeURIComponent(q)}`)).documents;
/** A document as the app opens it: listed, its page loaded, then asked for. */
async function open(path = 'talk.yaml') {
  const entry = (await list()).find((item) => item.path === path) as Reply;
  const id = encodeURIComponent(entry.id);
  const at = `id=${id}&path=${encodeURIComponent(path)}`;
  const page = await get(`page/${id}?path=${encodeURIComponent(path)}&lang=en`);
  const info = await json(`api/document?id=${id}`);
  const head = { id: entry.id as string, opened: path, base: info.revision?.id as string };
  return { id: entry.id as string, at, head, info, status: page.status, html: await page.text() };
}
const sourceOf = (html: string): Reply =>
  JSON.parse(
    /<script type="application\/json" id="ak-edit-source">([\s\S]*?)<\/script>/u.exec(
      html,
    )?.[1] as string,
  );
const retitle = (spec: Reply, words: string) => {
  const next = structuredClone(spec);
  next.slides[0].objects[1].text = words;
  return next;
};
async function download(route: string): Promise<Buffer> {
  const response = await get(route);
  expect(response.status, route).toBe(200);
  return Buffer.from(await response.arrayBuffer());
}

// Deep equality enumerates every byte of multi-megabyte decks as an object
// property. Compare the complete buffers directly, including their lengths.
function expectBytes(actual: Buffer, expected: Buffer, label: string) {
  expect(actual.length, label).toBe(expected.length);
  expect(actual.equals(expected), label).toBe(true);
}

/** The same file through the command line. */
async function cli(...argv: string[]): Promise<Buffer> {
  const out = join(mkdtempSync(join(tmpdir(), 'ak-studio-cli-')), 'out');
  let said = '';
  const io = { stdout: () => {}, stderr: (line: string) => (said += line) };
  const code = await run([...argv, '--out', out], io);
  expect(code, said).toBe(0);
  const bytes = readFileSync(out);
  rmSync(dirname(out), { recursive: true, force: true });
  return bytes;
}

describe('a deck in Docs Studio', () => {
  it('opens in the deck editor with the files it draws, leaving the source alone', async () => {
    const deck = await open();
    expect(deck.status).toBe(200);
    expect(deck.info).toMatchObject({ deck: true, editable: true });
    expect(deck.html).toContain('id="ak-edit-host"');
    expect(deck.html).toContain('id="ak-deck-files"');
    expect(sourceOf(deck.html).slides[1].objects[1].block.src).toBe('data/points.csv');
    expect(text('talk.yaml')).toBe(DECK);
  });

  it('exports the bytes the command line writes', async () => {
    const deck = await open();
    const file = join(root, 'talk.yaml');
    const route = (kind: string) => `api/export?${deck.at}&kind=${kind}`;
    expectBytes(await download(route('published')), await cli(file), 'published deck');
    expect((await download(route('published'))).toString()).not.toContain('SENTINEL-NOTES');
    // The presenter console is the `--presenter` file, and says what it holds.
    const console_ = await download(route('presenter'));
    expectBytes(console_, await cli(file, '--presenter'), 'presenter console');
    expect(console_.toString()).toContain('SENTINEL-NOTES');
    // A figure with no PowerPoint form is refused, as the command line refuses it.
    expect((await get(route('pptx'))).status).toBe(422);
    put('plain.yaml', DECK.slice(0, DECK.indexOf('  - id: cloud')));
    const plain = await open('plain.yaml');
    const other = join(root, 'plain.yaml');
    expectBytes(
      await download(`api/export?${plain.at}&kind=pptx`),
      await cli('export', other, '--format', 'pptx'),
      'PowerPoint deck',
    );
    // The editable copy is what `--editable` compiles with the same bundle.
    const editable = compileDeck(readFileSync(other, 'utf8'), {
      ...deckCompileOptions({ dir: root, source: 'plain.yaml' }),
      editable: true,
      editorRuntime: DECK_EDITOR_RUNTIME,
      editorCompiler: compiler,
    }).html;
    expect((await download(`api/export?${plain.at}&kind=editable`)).toString()).toBe(editable);
    // A save through Studio changes the file; both still agree on it.
    const saved = await post('api/save', {
      ...deck.head,
      spec: retitle(sourceOf(deck.html), 'Imports doubled'),
    });
    expect(saved).toMatchObject({ status: 'saved', preserved: true });
    expect(text('talk.yaml')).toContain('# kept comment');
    expectBytes(await download(route('published')), await cli(file), 'published deck after save');
  }, 60_000);

  it('creates, finds, duplicates, renames and reopens decks', async () => {
    expect(
      await post('api/create', { path: 'new.yaml', title: 'Kickoff', lang: 'vi', kind: 'deck' }),
    ).toMatchObject({ status: 'saved' });
    expect(parse(text('new.yaml'))).toMatchObject({ kind: 'deck', meta: { lang: 'vi' } });
    expect((await open('new.yaml')).info.editable).toBe(true);
    expect((await list('harbor')).map((item) => item.path)).toEqual(['talk.yaml']);

    const deck = await open();
    const copy = await post('api/duplicate', { ...deck.head, path: 'talk-copy.yaml' });
    expect(copy).toMatchObject({ status: 'saved' });
    expect(copy).not.toHaveProperty('files');
    expect(parse(text('talk-copy.yaml')).slides).toHaveLength(2);
    expect((await open('talk-copy.yaml')).info.editable).toBe(true);
  });

  it('takes the files a deck draws along when it moves to another folder', async () => {
    const deck = await open();
    const before = await download(`api/export?${deck.at}&kind=published`);
    const moved = await post('api/rename', { ...deck.head, path: 'q3/review.yaml' });
    expect(moved).toMatchObject({ status: 'saved', files: 1 });
    expect(text('q3/data/points.csv')).toBe(POINTS);
    // Copied, not moved: something else may draw it.
    expect(text('data/points.csv')).toBe(POINTS);
    const reopened = await open('q3/review.yaml');
    expect(reopened.info.editable).toBe(true);
    expectBytes(await download(`api/export?${reopened.at}&kind=published`), before, 'moved deck');
    const history = await json(`api/history?id=${encodeURIComponent(reopened.id)}`);
    expect(history.revisions.length).toBeGreaterThan(0);
  });

  it('keeps working after the whole folder is relocated', async () => {
    const deck = await open();
    const before = await download(`api/export?${deck.at}&kind=published`);
    await studio.close();
    const elsewhere = `${root}-moved`;
    renameSync(root, elsewhere);
    root = elsewhere;
    studio = await startDocsStudio({ root, deckCompiler: compiler });
    const again = await open();
    expect(again.info.editable).toBe(true);
    expectBytes(
      await download(`api/export?${again.at}&kind=published`),
      before,
      'relocated folder',
    );
  });

  it('writes nothing over another file, outside the folder or through a link', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'ak-studio-outside-'));
    try {
      const deck = await open();
      put('q3/data/points.csv', 'x,y,z\n9,9,9\n');
      const clash = await post('api/rename', { ...deck.head, path: 'q3/review.yaml' });
      expect(clash).toMatchObject({ status: 'error', code: 'ALREADY_EXISTS' });
      expect(text('q3/data/points.csv')).toBe('x,y,z\n9,9,9\n');
      expect(existsSync(join(root, 'talk.yaml'))).toBe(true);
      expect(existsSync(join(root, 'q3/review.yaml'))).toBe(false);

      for (const path of ['../escape.yaml', '/tmp/escape.yaml', '.ak-docs/escape.yaml']) {
        for (const route of ['api/duplicate', 'api/rename']) {
          expect(await post(route, { ...deck.head, path })).toMatchObject({
            code: 'PATH_NOT_ALLOWED',
          });
        }
      }

      // The name is taken: what was already copied is removed again.
      put('q2/talk.yaml', DECK);
      expect(await post('api/duplicate', { ...deck.head, path: 'q2/talk.yaml' })).toMatchObject({
        status: 'error',
        code: 'ALREADY_EXISTS',
      });
      expect(readdirSync(join(root, 'q2'))).toEqual(['talk.yaml']);

      // A link in the new folder leads nowhere a copy goes.
      symlinkSync(outside, join(root, 'linked'), 'junction');
      expect(await post('api/duplicate', { ...deck.head, path: 'linked/x.yaml' })).toMatchObject({
        status: 'error',
        code: 'PATH_NOT_ALLOWED',
      });
      mkdirSync(join(root, 'q4'));
      symlinkSync(outside, join(root, 'q4/data'), 'junction');
      expect(await post('api/duplicate', { ...deck.head, path: 'q4/x.yaml' })).toMatchObject({
        status: 'error',
        code: 'PATH_NOT_ALLOWED',
      });
      // A figure's file that is a link is not read for the copy either.
      writeFileSync(join(outside, 'secret.csv'), POINTS);
      rmSync(join(root, 'data'), { recursive: true });
      symlinkSync(outside, join(root, 'data'), 'junction');
      put('talk.yaml', DECK.replace('data/points.csv', 'data/secret.csv'));
      const linked = await open();
      expect(linked.info.editable).toBeUndefined();
      expect(linked.html).not.toContain('ak-deck-files');
      expect(await post('api/duplicate', { ...linked.head, path: 'q5/x.yaml' })).toMatchObject({
        status: 'error',
      });
      expect(existsSync(join(root, 'q5/data'))).toBe(false);
      expect(readdirSync(outside)).toEqual(['secret.csv']);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('refuses a save behind an edit made elsewhere, and says when a file is missing', async () => {
    const deck = await open();
    const spec = sourceOf(deck.html);
    writeFileSync(join(root, 'talk.yaml'), DECK.replace('Imports are up', 'Edited by hand'));
    const late = await post('api/save', { ...deck.head, spec: retitle(spec, 'Mine') });
    expect(late).toMatchObject({ status: 'conflict' });
    expect(text('talk.yaml')).toContain('Edited by hand');

    // Two sessions on one revision: the second is refused.
    const fresh = await open();
    const first = await post('api/save', { ...fresh.head, spec: retitle(spec, 'First') });
    const second = await post('api/save', { ...fresh.head, spec: retitle(spec, 'Second') });
    expect([first.status, second.status]).toEqual(['saved', 'conflict']);

    rmSync(join(root, 'data/points.csv'));
    const lost = await json(`api/document?id=${encodeURIComponent(deck.id)}`);
    expect(lost).toMatchObject({ deck: true, undrawable: true });
    expect((await get(`api/export?${deck.at}&kind=published`)).status).toBe(422);
    rmSync(join(root, 'talk.yaml'));
    const gone = await json(`api/document?id=${encodeURIComponent(deck.id)}`);
    expect(gone).toMatchObject({ status: 'missing' });
    expect(gone).not.toHaveProperty('editable');
  });

  it('leaves the deck whole when replacing the file fails', async () => {
    const deck = await open();
    const spec = sourceOf(deck.html);
    const rename = fs.renameSync;
    // The last step of a save: the new text taking the file's name.
    fs.renameSync = (from, to) => {
      if (String(to).endsWith('talk.yaml')) throw new Error('the disk is full');
      rename(from, to);
    };
    syncBuiltinESMExports();
    try {
      const failed = await post('api/save', { ...deck.head, spec: retitle(spec, 'Lost?') });
      expect(failed.status).not.toBe('saved');
    } finally {
      fs.renameSync = rename;
      syncBuiltinESMExports();
    }
    expect(text('talk.yaml')).toBe(DECK);
    expect(readdirSync(root).sort()).toEqual(['.ak-docs', 'data', 'talk.yaml']);
    const again = await open();
    const saved = await post('api/save', { ...again.head, spec: retitle(spec, 'Kept') });
    expect(saved.status).toBe('saved');
    expect(text('talk.yaml')).toContain('Kept');
  });

  it('finishes a save a crash interrupted', async () => {
    const deck = await open();
    const saved = await post('api/save', {
      ...deck.head,
      spec: retitle(sourceOf(deck.html), 'After the crash'),
    });
    expect(saved.status).toBe('saved');
    await studio.close();
    // The state a process killed between the revision and the file leaves.
    writeFileSync(join(root, 'talk.yaml'), DECK);
    put(
      '.ak-docs/talk.yaml/pending.json',
      JSON.stringify({
        revision: saved.revision,
        before: createHash('sha256').update(DECK).digest('hex'),
      }),
    );
    studio = await startDocsStudio({ root, deckCompiler: compiler });
    const again = await open();
    expect(again.head.base).toBe(saved.revision);
    expect(text('talk.yaml')).toContain('After the crash');
    expect(existsSync(join(root, '.ak-docs/talk.yaml/pending.json'))).toBe(false);
  });

  it('rolls back to a saved version and asks before a lock is overridden', async () => {
    const deck = await open();
    const spec = sourceOf(deck.html);
    const unlocked = structuredClone(spec);
    delete unlocked.slides[0].objects[0].locks;
    unlocked.slides[0].objects[0].text = 'New heading';

    const refused = await post('api/save', { ...deck.head, spec: unlocked });
    expect(refused).toMatchObject({ status: 'locked', locks: [{ object: 'title' }] });
    // The lock the person took off in the editor is said with the save.
    const saved = await post('api/save', {
      ...deck.head,
      spec: unlocked,
      unlocked: [{ object: 'title', locks: ['content'] }],
    });
    expect(saved.status).toBe('saved');
    expect(text('talk.yaml')).toContain('New heading');

    const id = encodeURIComponent(deck.id);
    const restored = await post('api/restore', {
      ...deck.head,
      base: saved.revision,
      revision: deck.head.base,
    });
    expect(restored.status).toBe('saved');
    expect(parse(text('talk.yaml')).slides[0].objects[0]).toMatchObject({ text: 'Where we are' });
    const changes = await json(`api/diff?id=${id}&revision=${saved.revision}`);
    expect(JSON.stringify(changes.blocks)).toContain('Where we are');
    const view = await get(`api/view?id=${id}&revision=${saved.revision}`);
    expect(await view.text()).toContain('New heading');
    const old = await download(`api/export?${deck.at}&kind=published&revision=${saved.revision}`);
    expect(old.toString()).toContain('New heading');
  });

  it('takes the buffers and images a .gltf model names along with it', () => {
    put(
      'm/model.gltf',
      JSON.stringify({ buffers: [{ uri: 'mesh.bin' }], images: [{ uri: '../../outside.png' }] }),
    );
    put('m/mesh.bin', 'bytes');
    const spec = {
      kind: 'deck',
      version: 1,
      meta: { title: 'Model' },
      slides: [
        {
          layout: 'title-content',
          objects: [
            {
              type: 'block',
              slot: 'body',
              block: { type: 'model-3d', src: 'm/model.gltf', summary: 'A model.' },
            },
          ],
        },
      ],
    };
    expect(deckFiles(root, '.', spec).found).toEqual(['m/mesh.bin', 'm/model.gltf']);
    const carried = carryDeckFiles(root, '.', 'next', spec);
    expect(text('next/m/mesh.bin')).toBe('bytes');
    carried.undo();
    expect(existsSync(join(root, 'next'))).toBe(false);
  });

  const cloudDeck = (src: string) =>
    DECK.replace('src: data/points.csv', `src: ${JSON.stringify(src)}`);

  // The compiler reads these names as written, so the move has to as well.
  it.each(
    ['scan#2.csv', 'a%20b.csv', '.scans/p.csv', 'what?.csv'].filter(
      (name) => process.platform !== 'win32' || !name.includes('?'),
    ),
  )('takes the point cloud %s along, named as the compiler reads it', async (name) => {
    put(name, POINTS);
    put('talk.yaml', cloudDeck(name));
    const deck = await open();
    expect(deck.info.editable).toBe(true);
    const moved = await post('api/rename', { ...deck.head, path: 'q3/review.yaml' });
    expect(moved).toMatchObject({ status: 'saved', files: 1 });
    expect(moved).not.toHaveProperty('missing');
    expect(text(`q3/${name}`)).toBe(POINTS);
    expect((await open('q3/review.yaml')).info.editable).toBe(true);
  });

  it('reads a model name as written and a .gltf part name as a URI', () => {
    put('a%20b.gltf', JSON.stringify({ buffers: [{ uri: 'my%20mesh.bin' }] }));
    put('my mesh.bin', 'bytes');
    const spec = {
      kind: 'deck',
      version: 1,
      meta: { title: 'Model' },
      slides: [
        {
          layout: 'title-content',
          objects: [
            {
              type: 'block',
              slot: 'body',
              block: { type: 'model-3d', src: 'a%20b.gltf', summary: 'A model.' },
            },
          ],
        },
      ],
    };
    expect(deckFiles(root, '.', spec)).toEqual({
      found: ['a%20b.gltf', 'my mesh.bin'],
      missing: [],
    });
  });

  const figureDeck = (block: Record<string, unknown>) => ({
    kind: 'deck',
    version: 1,
    meta: { title: 'Figure' },
    slides: [{ layout: 'title-content', objects: [{ type: 'block', slot: 'body', block }] }],
  });
  const model = (src: string) => figureDeck({ type: 'model-3d', src, summary: 'A model.' });
  const picture = (src: string) => figureDeck({ type: 'image', src, alt: 'A picture.' });

  it.each(['.hidden-settings', '.vcs/config', '%2ehidden-settings', 'package.json'])(
    'does not copy %s for a picture, which no figure can draw',
    (src) => {
      put('.hidden-settings', 'private');
      put('.vcs/config', 'private');
      put('package.json', '{}');
      const carried = carryDeckFiles(root, '.', 'next', picture(src));
      expect(carried.copied).toEqual([]);
      expect(carried.missing).toHaveLength(1);
      expect(existsSync(join(root, 'next'))).toBe(false);
    },
  );

  it('copies only buffers and pictures a .gltf names, not any file beside it', () => {
    const others = ['.hidden-settings', '.vcs/config', '%2ehidden-settings', 'package.json'];
    for (const name of ['.hidden-settings', '.vcs/config', 'package.json']) put(`m/${name}`, 'x');
    put('m/mesh.bin', 'bytes');
    put('m/skin.png', 'pixels');
    put(
      'm/model.gltf',
      JSON.stringify({
        buffers: [{ uri: 'mesh.bin' }, ...others.map((uri) => ({ uri })), { uri: 'skin.png' }],
        images: [{ uri: 'skin.png' }, ...others.map((uri) => ({ uri })), { uri: 'mesh.bin' }],
      }),
    );
    const carried = carryDeckFiles(root, '.', 'next', model('m/model.gltf'));
    expect(carried.copied).toEqual(['m/mesh.bin', 'm/model.gltf', 'm/skin.png']);
    expect(carried.missing).toContain('package.json');
    expect(readdirSync(join(root, 'next/m')).sort()).toEqual([
      'mesh.bin',
      'model.gltf',
      'skin.png',
    ]);
  });

  it('does not write into version control when a deck moves to the root', () => {
    put('a/.vcs/hooks/pre', 'echo');
    mkdirSync(join(root, '.vcs'));
    const carried = carryDeckFiles(root, 'a', '.', picture('.vcs/hooks/pre'));
    expect(carried.copied).toEqual([]);
    expect(readdirSync(join(root, '.vcs'))).toEqual([]);
  });

  it.each(['.git', '.GIT', '.hg', '.svn', '.vcs', '.ak-docs'])(
    'neither reads nor writes a typed file under %s',
    (folder) => {
      put(`a/${folder}/p.png`, 'pixels');
      const spec = picture(`${folder}/p.png`);
      expect(deckFiles(root, 'a', spec)).toEqual({ found: [], missing: [`${folder}/p.png`] });
      expect(() => carryDeckFiles(root, 'a', '.', spec)).toThrow(/cannot be copied/u);
      expect(existsSync(join(root, folder, 'p.png'))).toBe(false);
    },
  );

  // A drive letter reads like a URL scheme; it must still be reported, not dropped.
  it('lists a drive-letter point cloud or .gltf part as missing', () => {
    const cloud = figureDeck({ type: 'point-cloud-3d', src: 'C:out.csv', summary: 'Points.' });
    expect(deckFiles(root, '.', cloud)).toEqual({ found: [], missing: ['C:out.csv'] });
    put('m.gltf', JSON.stringify({ buffers: [{ uri: 'C:out.bin' }] }));
    expect(deckFiles(root, '.', model('m.gltf'))).toEqual({
      found: ['m.gltf'],
      missing: ['C:out.bin'],
    });
  });

  it('refuses a move whose figure file cannot be carried, writing nothing', async () => {
    put('.ak-docs/kept.csv', POINTS);
    put('talk.yaml', cloudDeck('.ak-docs/kept.csv'));
    const deck = await open();
    for (const route of ['api/rename', 'api/duplicate']) {
      expect(await post(route, { ...deck.head, path: 'q3/review.yaml' })).toMatchObject({
        status: 'error',
        code: 'PATH_NOT_ALLOWED',
      });
    }
    expect(existsSync(join(root, 'q3'))).toBe(false);
    expect(existsSync(join(root, 'talk.yaml'))).toBe(true);
  });

  it('says which figure files a copy or a move could not find', async () => {
    rmSync(join(root, 'data/points.csv'));
    const deck = await open();
    for (const path of ['copy.yaml', 'q2/copy.yaml']) {
      expect(await post('api/duplicate', { ...deck.head, path })).toMatchObject({
        status: 'saved',
        missing: ['data/points.csv'],
      });
    }
    expect(await post('api/rename', { ...deck.head, path: 'q3/review.yaml' })).toMatchObject({
      status: 'saved',
      missing: ['data/points.csv'],
    });
  });

  it('keeps the copied files when the deck moved but its history did not', async () => {
    const deck = await open();
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (String(from).endsWith(join('.ak-docs', 'talk.yaml'))) throw new Error('no room');
      rename(from, to);
    };
    syncBuiltinESMExports();
    try {
      const failed = await post('api/rename', { ...deck.head, path: 'q3/review.yaml' });
      expect(failed.status).toBe('error');
    } finally {
      fs.renameSync = rename;
      syncBuiltinESMExports();
    }
    expect(existsSync(join(root, 'talk.yaml'))).toBe(false);
    expect(text('q3/data/points.csv')).toBe(POINTS);
    expect((await open('q3/review.yaml')).info.editable).toBe(true);
  });

  it('says before a restore which files that version draws and no longer finds', async () => {
    put('old.csv', POINTS);
    put('talk.yaml', cloudDeck('old.csv'));
    const deck = await open();
    const spec = sourceOf(deck.html);
    spec.slides[1].objects[1].block.src = 'data/points.csv';
    const saved = await post('api/save', { ...deck.head, spec });
    expect(saved.status).toBe('saved');
    const at = `id=${encodeURIComponent(deck.id)}&revision=${deck.head.base}`;
    expect(await json(`api/restore-check?${at}`)).toEqual({ missing: [] });
    rmSync(join(root, 'old.csv'));
    expect(await json(`api/restore-check?${at}`)).toEqual({ missing: ['old.csv'] });
  });

  it('refuses an export with the reason the compiler gave', async () => {
    const deck = await open();
    const why = { editable: /point cloud "data\/points\.csv"/u, pptx: /PowerPoint|point-cloud/u };
    for (const [kind, reason] of Object.entries(why)) {
      const response = await get(`api/export?${deck.at}&kind=${kind}`);
      expect(response.status).toBe(422);
      const reply = (await response.json()) as Reply;
      expect(reply).toMatchObject({ code: 'EXPORT_REFUSED' });
      expect(reply.message).toMatch(reason);
    }
  });
});
