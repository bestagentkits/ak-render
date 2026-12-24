import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseLibrary } from '../../src/canvas/library/index.js';
import { run as cli } from '../../src/cli.js';
import { parseDesign, serializeDesign } from '../../src/design/index.js';
import { instance, page, run, source } from './canvas-library-fixture.js';

let dir = '';
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ak-library-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (name: string) => join(dir, name);
const design = (name: string) => {
  const parsed = parseDesign(readFileSync(at(name), 'utf8'));
  if (!parsed.ok) throw new Error('not a design');
  return parsed.document;
};
async function ak(...args: string[]) {
  let out = '';
  let err = '';
  const code = await cli(['canvas', 'library', ...args], {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
  });
  return { code, out, err };
}
const json = async (...args: string[]) => {
  const result = await ak(...args, '--json');
  return { code: result.code, ...JSON.parse(result.out) };
};

async function setUp() {
  writeFileSync(at('source.akdesign'), serializeDesign(source()));
  writeFileSync(
    at('next.akdesign'),
    serializeDesign(run(source(), [{ type: 'delete', id: 'label' }])),
  );
  const flags = ['--id', 'ui', '--spdx', 'MIT'];
  expect(
    (
      await ak(
        'pack',
        at('source.akdesign'),
        ...flags,
        '--release',
        '1',
        '--out',
        at('one.aklib.json'),
      )
    ).code,
  ).toBe(0);
  expect(
    (
      await ak(
        'pack',
        at('next.akdesign'),
        ...flags,
        '--release',
        '2',
        '--out',
        at('two.aklib.json'),
      )
    ).code,
  ).toBe(0);
  const one = parseLibrary(readFileSync(at('one.aklib.json'), 'utf8'));
  if (!one.ok) throw new Error('the packed library was not read');
  writeFileSync(at('page.akdesign'), serializeDesign(page(one.library)));
}

describe('canvas library', () => {
  it('previews, updates into a new file and rolls back from it', async () => {
    await setUp();
    const before = readFileSync(at('page.akdesign'), 'utf8');
    const seen = await json('preview', at('page.akdesign'), at('two.aklib.json'));
    expect(seen).toMatchObject({ code: 0, ok: true, blocked: null });
    expect(seen.preview.overrides.orphaned).toEqual([{ instance: 'hero', at: 'ui:cta/ui:label' }]);

    const done = await json('update', at('page.akdesign'), at('two.aklib.json'));
    expect(done).toMatchObject({ code: 0, output: at('page.updated.akdesign'), dryRun: false });
    expect(readFileSync(at('page.akdesign'), 'utf8')).toBe(before);
    expect(design('page.updated.akdesign').libraries?.[0]?.release).toBe(2);

    // The library files can go: the design holds what it uses.
    const back = await ak(
      'rollback',
      at('page.updated.akdesign'),
      at('one.aklib.json'),
      '--out',
      at('back.akdesign'),
    );
    expect(back.code).toBe(0);
    rmSync(at('one.aklib.json'));
    rmSync(at('two.aklib.json'));
    expect(design('back.akdesign').libraries?.[0]?.release).toBe(1);
    expect(await ak('status', at('back.akdesign'))).toMatchObject({ code: 0, err: '' });
  });

  it('says when an older release cannot be returned to exactly', async () => {
    await setUp();
    const flags = ['--id', 'ui', '--spdx', 'MIT', '--release', '3'];
    await ak('pack', at('source.akdesign'), ...flags, '--out', at('three.aklib.json'));
    await ak('update', at('page.akdesign'), at('two.aklib.json'), '--out', at('two.akdesign'));
    await ak('update', at('two.akdesign'), at('three.aklib.json'), '--out', at('three.akdesign'));
    const exact = await json('preview', at('three.akdesign'), at('two.aklib.json'), '--rollback');
    expect(exact.preview.inexact).toEqual([]);
    const older = await ak(
      'rollback',
      at('three.akdesign'),
      at('one.aklib.json'),
      '--out',
      at('old.akdesign'),
    );
    expect(older.code).toBe(0);
    expect(older.err).toContain('cannot be returned to exactly');
  });

  it('writes over neither what it reads nor what is there', async () => {
    await setUp();
    const update = ['update', at('page.akdesign'), at('two.aklib.json')];
    const library = readFileSync(at('two.aklib.json'), 'utf8');
    for (const out of ['page.akdesign', 'two.aklib.json']) {
      const refused = await json(...update, '--out', at(out), '--force');
      expect(refused).toMatchObject({ code: 1, error: { code: 'OUTPUT_IS_INPUT' } });
    }
    expect(readFileSync(at('two.aklib.json'), 'utf8')).toBe(library);
    writeFileSync(at('taken.akdesign'), 'mine');
    expect(await json(...update, '--out', at('taken.akdesign'))).toMatchObject({
      code: 1,
      error: { code: 'OUTPUT_EXISTS' },
    });
    expect(readFileSync(at('taken.akdesign'), 'utf8')).toBe('mine');
    expect(await json(...update, '--dry-run')).toMatchObject({ code: 0, dryRun: true });
    expect(existsSync(at('page.updated.akdesign'))).toBe(false);
  });

  it('pins a release, and says why an update is refused', async () => {
    await setUp();
    expect((await ak('pin', at('page.akdesign'), 'ui', '--out', at('pinned.akdesign'))).code).toBe(
      0,
    );
    const refused = await ak('update', at('pinned.akdesign'), at('two.aklib.json'));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('pinned at release 1; unpin it first');
    expect(await json('add', at('page.akdesign'), at('two.aklib.json'))).toMatchObject({
      code: 1,
      error: { code: 'IN_USE' },
    });
  });

  it('flags a missing licence', async () => {
    writeFileSync(at('source.akdesign'), serializeDesign(source()));
    const packed = await ak('pack', at('source.akdesign'), '--id', 'ui', '--release', '1');
    expect(packed.code).toBe(0);
    expect(packed.err).toContain('declares no licence');
    expect(existsSync(at('source.aklib.json'))).toBe(true);
  });

  it('refuses a hostile library without writing', async () => {
    await setUp();
    writeFileSync(
      at('bad.aklib.json'),
      readFileSync(at('two.aklib.json'), 'utf8').replace('"nodes": {', '"nodes": { "script": 1,'),
    );
    const refused = await json('update', at('page.akdesign'), at('bad.aklib.json'));
    expect(refused.code).toBe(1);
    expect(refused.ok).toBe(false);
    expect(existsSync(at('page.updated.akdesign'))).toBe(false);
  });

  it('scans a codebase into a file, then applies the reviewed file', async () => {
    await setUp();
    cpSync(new URL('../../fixtures/canvas/libraries/app', import.meta.url), at('app'), {
      recursive: true,
    });
    const scanned = await json('scan-tokens', at('app'), '--out', at('tokens.json'));
    expect(scanned).toMatchObject({ code: 0 });
    expect(scanned.unsupported[0].path).toBe('tailwind.config.js');
    expect(existsSync(at('app/ran.txt'))).toBe(false);
    const theme = at('app/tokens/brand.tokens.json');
    expect(await json('scan-tokens', at('app'), '--out', theme, '--force')).toMatchObject({
      error: { code: 'OUTPUT_IS_INPUT' },
    });
    const applied = await json('apply-tokens', at('page.akdesign'), at('tokens.json'));
    expect(applied.added).toContain('color-brand');
    const dark = await ak(
      'mode',
      at('page.updated.akdesign'),
      'dark',
      '--out',
      at('dark.akdesign'),
    );
    expect(dark.code).toBe(0);
    expect(design('dark.akdesign').mode).toBe('dark');
    expect(await json('mode', at('page.akdesign'), 'sepia')).toMatchObject({
      error: { code: 'UNKNOWN_MODE' },
    });
  });

  it('tells the terms of a release, and when they change', async () => {
    await setUp();
    const other = readFileSync(at('two.aklib.json'), 'utf8').replace(
      '"spdx": "MIT"',
      '"spdx": "LicenseRef-Other", "holder": "Other Co"',
    );
    writeFileSync(at('other.aklib.json'), other);
    const seen = await ak('preview', at('page.akdesign'), at('other.aklib.json'));
    expect(seen.out).toContain('Licence: LicenseRef-Other, held by Other Co (was MIT)');
    expect(seen.err).toContain('the licence or holder changes');
    const added = await ak('preview', at('page.akdesign'), at('one.aklib.json'));
    expect(added.out).toContain('Licence: MIT');
  });

  it('escapes control characters from a folder, a library and a design', async () => {
    await setUp();
    const bad = 'MIT\u001b[2K\r\u001b]8;;http://example.invalid\u0007\nwarning: forged\u202e';
    const clean = (text: string) => {
      expect(text).not.toMatch(/[^\P{Cc}\n]|\u202e/u);
      expect(text).not.toContain('\nwarning: forged');
    };
    mkdirSync(at('evil'));
    // Windows allows no C0 control in a file name, but a C1 one means the same to a terminal.
    const [esc, bell, written] =
      process.platform === 'win32'
        ? ['\u009b', '\u009c', '\\u009b']
        : ['\u001b', '\u0007', '\\u001b'];
    writeFileSync(join(at('evil'), `tailwind${esc}]0;x${bell}${esc}[2J.js`), '');
    const scanned = await ak('scan-tokens', at('evil'), '--out', at('t.json'));
    expect(scanned.err).toContain(written);
    clean(scanned.err + scanned.out);

    const library = JSON.parse(readFileSync(at('two.aklib.json'), 'utf8'));
    writeFileSync(
      at('bad.aklib.json'),
      JSON.stringify({
        ...library,
        license: { name: bad },
        'evil\u001b[2J': 1,
      }),
    );
    const seen = await ak('preview', at('page.akdesign'), at('bad.aklib.json'));
    expect(seen.code).toBe(0);
    clean(seen.err + seen.out);
    expect((await ak('update', at('page.akdesign'), at('bad.aklib.json'))).code).toBe(0);
    const shown = await ak('status', at('page.updated.akdesign'));
    expect(shown.out).toContain('\\u000a');
    clean(shown.out + shown.err);
    // What a program reads is as the file has it.
    const read = await json('status', at('page.updated.akdesign'));
    expect(read.libraries[0].license).toBe(bad);
  });

  it('writes over no file the scan read, whether or not a token came from it', async () => {
    mkdirSync(at('app'));
    writeFileSync(at('app/a.css'), ':root { --brand: #111111; }');
    const other = '{"brand":{"$type":"color","$value":"#222222"}}';
    writeFileSync(at('app/b.tokens.json'), other);
    const refused = await json(
      'scan-tokens',
      at('app'),
      '--out',
      at('app/b.tokens.json'),
      '--force',
    );
    expect(refused).toMatchObject({ code: 1, error: { code: 'OUTPUT_IS_INPUT' } });
    expect(readFileSync(at('app/b.tokens.json'), 'utf8')).toBe(other);
    const said = await ak('scan-tokens', at('app'), '--out', at('set.json'));
    expect(said.out).toContain('b.tokens.json brand: already taken from a.css');
  });

  it.each(['ak-tokens.json', 'theme.json', 'out.tokens.json'])(
    'scans a folder again that holds its earlier %s',
    async (name) => {
      mkdirSync(at('app'));
      writeFileSync(at('app/a.css'), ':root { --brand: #111111; }');
      const scan = ['scan-tokens', at('app'), '--out', at(`app/${name}`)];
      expect(await json(...scan)).toMatchObject({ code: 0, tokens: 1 });
      const first = readFileSync(at(`app/${name}`), 'utf8');
      expect(await json(...scan)).toMatchObject({ error: { code: 'OUTPUT_EXISTS' } });
      expect(await json(...scan, '--force')).toMatchObject({ code: 0, tokens: 1 });
      expect(readFileSync(at(`app/${name}`), 'utf8')).toBe(first);
      // An earlier result is no source of the next one, wherever that is written.
      expect(await json('scan-tokens', at('app'), '--out', at('other.json'))).toMatchObject({
        code: 0,
      });
      expect(readFileSync(at('other.json'), 'utf8')).toBe(first);
    },
  );

  it('lists instances and variants, and says what can be asked', async () => {
    await setUp();
    const doc = source();
    const button = doc.nodes.button as { variant?: object };
    button.variant = { set: 'b', values: [{ axis: 'state', value: 'idle' }] };
    const placed = run(doc, [{ type: 'insert', parent: null, nodes: [instance('use', 'button')] }]);
    writeFileSync(at('v.akdesign'), serializeDesign(placed));
    const shown = await json('status', at('v.akdesign'));
    expect(shown.instances).toContainEqual({
      id: 'use',
      component: 'button',
      variants: { state: ['idle'] },
      orphaned: 0,
    });
    const wrong = await ak('variant', at('v.akdesign'), 'use', 'state=nope');
    expect(wrong.err).toContain('it has state=idle');
    const none = await ak('variant', at('v.akdesign'), 'nobody', 'state=idle');
    expect(none.err).toContain('the instances are');
    expect(none.err).toContain('use');
  });

  it('drops what an instance keeps aside only when asked', async () => {
    const doc = run(page(), [
      { type: 'set', id: 'hero', props: { orphaned: [{ at: 'gone', override: { text: 'x' } }] } },
    ]);
    writeFileSync(at('o.akdesign'), serializeDesign(doc));
    const done = await json('drop-orphaned', at('o.akdesign'), 'hero', '--out', at('d.akdesign'));
    expect(done).toMatchObject({ code: 0, dropped: 1 });
    expect((design('d.akdesign').nodes.hero as { orphaned?: unknown }).orphaned).toBeUndefined();
    expect((await json('drop-orphaned', at('o.akdesign'), 'buy')).error.code).toBe('NOTHING_KEPT');
  });

  it.each([
    [[]],
    [['frobnicate']],
    [['status']],
    [['status', 'a.akdesign', '--out', 'b']],
    [['update', 'a.akdesign', 'b.json', '--nope']],
    [['pack', 'a.akdesign', '--release', '1']],
  ])('answers %j with exit 2', async (args) => {
    expect((await ak(...args)).code).toBe(2);
  });
});

describe('a release that no longer gives the selected mode', () => {
  it('names the mode and the tokens that take their base values', async () => {
    const tokens = (value: object) =>
      run(source(), [{ type: 'setToken', name: 'brand', token: value as never }]);
    writeFileSync(
      at('dark.akdesign'),
      serializeDesign(tokens({ type: 'color', value: '#ffffff', modes: { dark: '#000000' } })),
    );
    writeFileSync(
      at('plain.akdesign'),
      serializeDesign(tokens({ type: 'color', value: '#ffffff' })),
    );
    for (const [name, release] of [
      ['dark', '1'],
      ['plain', '2'],
    ]) {
      const flags = ['--id', 'ui', '--spdx', 'MIT', '--release', release as string];
      await ak('pack', at(`${name}.akdesign`), ...flags, '--out', at(`${name}.aklib.json`));
    }
    const dark = parseLibrary(readFileSync(at('dark.aklib.json'), 'utf8'));
    if (!dark.ok) throw new Error('the packed library was not read');
    const own = run(page(dark.library), [
      {
        type: 'setToken',
        name: 'own',
        token: { type: 'color', value: '#ffffff', modes: { dark: '#111111' } },
      },
      { type: 'setMode', mode: 'dark' },
    ]);
    writeFileSync(at('took.akdesign'), serializeDesign(own));
    const seen = await ak('preview', at('took.akdesign'), at('plain.aklib.json'));
    expect(seen.out).toContain(
      'the mode "dark" no longer comes from ui: brand take their base values',
    );
    expect(seen.out).not.toContain('back to no mode');
  });
});
