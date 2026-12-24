/** What the frame commands refuse, and how they say what to do next. */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';

let dir: Folder;
beforeEach(() => {
  dir = folder();
  dir.write('art.akdesign', designText());
  dir.write('page.yaml', PAGE);
  embed('first');
  embed('second');
});
afterEach(() => dir.remove());

function embed(block: string, spec = 'page.yaml', design = 'art.akdesign') {
  const done = dir.cli(
    'canvas',
    'frame',
    'embed',
    dir.at(spec),
    dir.at(design),
    '--frame',
    'board',
    '--alt',
    'Plan',
    '--block',
    block,
  );
  expect(done.err).toBe('');
}

const frame = (verb: string, ...more: string[]) =>
  dir.cli('canvas', 'frame', verb, dir.at('page.yaml'), ...more);
const states = () => JSON.parse(frame('status', '--json').out).frames;
const page = () => parse(dir.read('page.yaml'));
const edit = (change: (spec: ReturnType<typeof page>) => void) => {
  const spec = page();
  change(spec);
  dir.write('page.yaml', stringify(spec));
};
const block = (spec: ReturnType<typeof page>, id: string) =>
  spec.blocks.find((b: { id?: string }) => b.id === id);
/** Make the pinned copy of a block unreadable, as a bad merge would. */
const damage = () =>
  edit((spec) => {
    for (const asset of Object.values(spec.assets) as { sha256: string }[])
      asset.sha256 = '0'.repeat(64);
  });
const redesign = (size?: { width: number; height: number }) =>
  dir.write('art.akdesign', designText(full('Annual plan', size)));
const refuses = (args: string[], message: RegExp) => {
  const before = dir.read('page.yaml');
  const done = frame('refresh', ...args);
  expect(done.code).toBe(1);
  expect(done.err).toMatch(message);
  expect(done.err).not.toMatch(/TypeError|call stack|is not a function/);
  expect(dir.read('page.yaml')).toBe(before);
};

describe('a lock on a pinned frame', () => {
  it('still holds when the pinned copy is damaged', () => {
    edit((spec) => {
      block(spec, 'first').locks = { geometry: true };
    });
    damage();
    redesign({ width: 900, height: 700 });
    refuses(['--block', 'first', '--source', dir.at('art.akdesign')], /remove locks\.geometry/);
  });

  it.each([
    ['text', 'yes'],
    ['a text flag', { content: 'true' }],
    ['a misspelt flag', { Content: true }],
  ])('is not lifted by being written as %s', (_name, locks) => {
    edit((spec) => {
      block(spec, 'first').locks = locks;
    });
    redesign();
    refuses(['--block', 'first'], /block "first"[\s\S]*locks/);
    expect(states()[0].next).toMatch(/locks/);
  });

  it('is named by status before it names the refresh', () => {
    edit((spec) => {
      block(spec, 'first').locks = { content: true };
      block(spec, 'second').locks = { geometry: true };
    });
    redesign({ width: 900, height: 700 });
    const [first, second] = states();
    expect(first.next).toMatch(/remove locks\.content[\s\S]*canvas frame refresh/);
    expect(second.next).toMatch(/remove locks\.geometry[\s\S]*canvas frame refresh/);
  });
});

describe('a command that status suggests', () => {
  it('is quoted so that a shell runs nothing inside it', () => {
    const name = "it's $(touch x) `id`";
    mkdirSync(dir.at(name));
    writeFileSync(join(dir.root, name, 'art.akdesign'), designText());
    writeFileSync(join(dir.root, name, 'page.yaml'), PAGE);
    embed('first', `${name}/page.yaml`, `${name}/art.akdesign`);
    writeFileSync(join(dir.root, name, 'art.akdesign'), designText(full('Annual plan')));
    const spec = join(dir.root, name, 'page.yaml');
    const done = dir.cli('canvas', 'frame', 'status', spec, '--json');
    const next: string = JSON.parse(done.out).frames[0].next;
    // PowerShell doubles a quote; a POSIX shell steps out to write one.
    const escaped = process.platform === 'win32' ? "''" : `'\\''`;
    const quoted = `'${spec.replaceAll("'", escaped)}'`;
    expect(next).toBe(`ak-render canvas frame refresh ${quoted} --block first`);
  });

  it('is not built from a block id that is not an id', () => {
    edit((spec) => {
      block(spec, 'first').id = '$(touch PWNED)';
      block(spec, 'second').id = 'x\u001b[2J\nsecond: current';
    });
    redesign();
    const printed = frame('status');
    expect(printed.out).not.toContain('\u001b');
    expect(printed.out.split('\n').filter((line) => line.startsWith('second:'))).toEqual([]);
    for (const state of states()) {
      expect(state.next).toContain('a valid id');
      expect(state.next).not.toContain('--block');
    }
    expect(frame('refresh', '--block', 'nothing').err).not.toContain('\u001b');
  });

  it('prints no control character from a source path', () => {
    edit((spec) => {
      block(spec, 'first').source.document = 'gone\u001b]0;x\u0007.akdesign';
    });
    const printed = frame('status');
    expect(printed.out).toContain('source-missing');
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the point of the test.
    expect(/[\u0000-\u0009\u000b-\u001f\u007f]/.test(printed.out)).toBe(false);
  });
});

describe('a page with a block that cannot be followed', () => {
  type Block = { source: Record<string, unknown> };
  it.each([
    ['source.document', (b: Block) => Object.assign(b.source, { document: 5 })],
    ['source.documentId', (b: Block) => Object.assign(b.source, { documentId: [] })],
    ['source.frame', (b: Block) => Object.assign(b.source, { frame: 7 })],
    ['source', (b: Block) => Object.assign(b, { source: 'art.akdesign' })],
  ])('names a malformed %s and still reports the other frame', (field, spoil) => {
    edit((spec) => spoil(block(spec, 'first')));
    const [first, second] = states();
    expect(first.status).toBe('source-unreadable');
    expect(first.message).toContain(field);
    expect(first.next).toContain('page.yaml');
    expect(second.status).toBe('current');
    refuses(['--block', 'first'], new RegExp(field.replace('.', '\\.')));
  });

  it('reports a pinned copy whose data is not text', () => {
    edit((spec) => {
      const id = block(spec, 'first').snapshot.slice('asset:'.length);
      spec.assets[id].data = 5;
    });
    const all = states();
    expect(all.map((s: { status: string }) => s.status)).toEqual(['pin-invalid', 'pin-invalid']);
    expect(all[0].message).not.toMatch(/argument|TypeError|function/);
  });

  it('says where a YAML alias contains itself, and reports every frame', () => {
    dir.write(
      'page.yaml',
      dir
        .read('page.yaml')
        .replace('  - type: section', '  - &loop\n    again: [*loop]\n    type: section'),
    );
    expect(states().map((s: { status: string }) => s.status)).toEqual(['current', 'current']);
    const checked = dir.cli('validate', dir.at('page.yaml'));
    expect(checked.code).toBe(1);
    expect(checked.err).toContain('$.blocks[0].again');
    redesign();
    refuses(['--block', 'first'], /alias[\s\S]*\/blocks\/0[\s\S]*remove/);
    const before = dir.read('page.yaml');
    const added = frame('embed', dir.at('art.akdesign'), '--frame', 'board', '--alt', 'Plan');
    expect(added.code).toBe(1);
    expect(added.err).toMatch(/alias[\s\S]*\/blocks\/0/);
    expect(dir.read('page.yaml')).toBe(before);
  });
});

describe('refreshing a large pinned frame', () => {
  /** A picture that is mostly bytes no drawing reads. */
  const picture = (seed: number, bytes: number) => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpRUwAAAABJRU5ErkJggg==',
      'base64',
    );
    const data = Buffer.concat([png, Buffer.alloc(bytes, seed)]);
    return {
      mime: 'image/png',
      sha256: createHash('sha256').update(data).digest('hex'),
      size: data.length,
      data: data.toString('base64'),
    };
  };
  const design = (seed: number, bytes: number) => {
    const doc = JSON.parse(designText()) as {
      assets?: unknown;
      nodes: Record<string, { children?: string[] }>;
    };
    doc.assets = { photo: picture(seed, bytes) };
    doc.nodes.photo = {
      id: 'photo',
      type: 'image',
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      asset: 'photo',
    } as never;
    doc.nodes.board?.children?.push('photo');
    return JSON.stringify(doc);
  };
  const start = () => {
    dir.write('page.yaml', PAGE);
    dir.write('art.akdesign', design(1, 1_300_000));
    embed('big');
  };

  it('works for any copy that embed accepted', () => {
    start();
    dir.write('art.akdesign', design(2, 1_300_000));
    expect(frame('refresh').err).toBe('');
    expect(Object.keys(page().assets)).toHaveLength(1);
    expect(states()[0].status).toBe('current');
    expect(dir.read('page.yaml')).toContain('# this comment must survive');
  });

  it('says what to do when two copies do not fit one page', () => {
    start();
    edit((spec) => {
      spec.blocks.push({ ...block(spec, 'big'), id: 'again' });
    });
    dir.write('art.akdesign', design(2, 1_300_000));
    refuses(['--block', 'big'], /smaller pictures or fonts/);
  });
});
