/** `pack` writes a library that will be taken, or nothing. */
import { createHash } from 'node:crypto';
import {
  existsSync,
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
import { serializeDesign } from '../../src/design/index.js';
import { local } from './canvas-library-export-fixtures.js';

let dir = '';
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ak-pack-')));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (name: string) => join(dir, name);
// biome-ignore lint/suspicious/noExplicitAny: the tests put fields there no type has
type Raw = any;

/** The example design with one change made to its file, as another build might. */
function written(change: (doc: Raw) => void): void {
  const doc = JSON.parse(serializeDesign(local()));
  doc.tokens = { brand: { type: 'color', value: '#0a58ca' } };
  change(doc);
  writeFileSync(at('source.akdesign'), JSON.stringify(doc));
}

async function pack(...more: string[]) {
  let out = '';
  let err = '';
  const args = ['pack', at('source.akdesign'), '--id', 'ui', '--release', '1', '--spdx', 'MIT'];
  const code = await cli(['canvas', 'library', ...args, '--out', at('ui.aklib.json'), ...more], {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
  });
  return { code, out, err };
}

const refusal = (path: string) =>
  `ak-render: canvas library pack: ${path}: this version does not know this field, and a library cannot carry it. Remove it from a copy of the design, or pack with the version of ak-render that wrote it. No file was written.\n`;

describe('packing a design with fields this version does not know', () => {
  it.each([
    ['an asset', '$.assets.photo.focus', (d: Raw) => (d.assets.photo.focus = 'top')],
    ['a token', '$.tokens.brand.note', (d: Raw) => (d.tokens.brand.note = 'primary')],
    ['a component', '$.nodes.promo.badge', (d: Raw) => (d.nodes.promo.badge = 1)],
    ['a layer of a component', '$.nodes.words.glow', (d: Raw) => (d.nodes.words.glow = true)],
  ])('refuses one on %s, naming it, and writes nothing', async (_, path, change) => {
    written(change);
    const result = await pack();
    expect(result).toEqual({ code: 1, out: '', err: refusal(path) });
    expect(existsSync(at('ui.aklib.json'))).toBe(false);

    const asked = await pack('--json');
    expect(JSON.parse(asked.out)).toMatchObject({
      ok: false,
      error: { code: 'DESIGN_UNKNOWN', message: expect.stringContaining(`${path}: `) },
    });
    expect(existsSync(at('ui.aklib.json'))).toBe(false);
  });

  it('says how many more there are', async () => {
    written((d) => {
      d.assets.photo.focus = 'top';
      d.nodes.promo.badge = 1;
    });
    const result = await pack();
    expect(result.err).toContain('(1 more like this)');
  });

  it('leaves out one on the design itself, and says so', async () => {
    written((d) => {
      d.review = { by: 'someone' };
    });
    const result = await pack();
    expect(result.code).toBe(0);
    expect(result.err).toContain(
      'warning: $.review: this version does not know this field; it belongs to the design and is not in the library\n',
    );
    const library = parseLibrary(readFileSync(at('ui.aklib.json'), 'utf8'));
    expect(library).toMatchObject({ ok: true, warnings: [] });
  });
});

describe('packing a library no command could read', () => {
  it('refuses one that is over the size limit in bytes, and writes nothing', async () => {
    // Two large pictures and Vietnamese text: fewer characters than the limit, more bytes.
    const bytes = Buffer.alloc(16 * 1024 * 1024);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
    const picture = (seed: number, size: number) => {
      bytes[100] = seed;
      const data = bytes.subarray(0, size);
      return {
        mime: 'image/png',
        sha256: createHash('sha256').update(data).digest('hex'),
        size,
        data: data.toString('base64'),
      };
    };
    const box = { x: 0, y: 0, width: 10, height: 10 };
    written((d) => {
      d.assets.one = picture(1, 16 * 1024 * 1024);
      d.assets.two = picture(2, 15 * 1024 * 1024);
      const add = (node: Raw) => {
        d.nodes[node.id] = { ...box, ...node };
        d.nodes.promo.children.push(node.id);
      };
      add({ id: 'first', type: 'image', asset: 'one' });
      add({ id: 'second', type: 'image', asset: 'two' });
      for (let i = 0; i < 35; i += 1)
        add({ id: `long-${i}`, type: 'text', text: 'ễ'.repeat(100_000) });
    });
    const result = await pack();
    expect(result).toEqual({
      code: 1,
      out: '',
      err: 'ak-render: canvas library pack: the library would be larger than 50331648 bytes, the most that is read. Name fewer components with --components. No file was written.\n',
    });
    expect(existsSync(at('ui.aklib.json'))).toBe(false);
  }, 60_000);
});

describe('which assets go into a library', () => {
  const picture = (seed: number) => {
    const data = Buffer.from(`89504e470d0a1a0a0${seed}`, 'hex');
    return {
      mime: 'image/png',
      sha256: createHash('sha256').update(data).digest('hex'),
      size: data.length,
      data: data.toString('base64'),
    };
  };

  it('takes what a layer refers to, not what only shares a word with it', async () => {
    written((d) => {
      Object.assign(d.assets, {
        logo: picture(1),
        Label: picture(2),
        text: picture(3),
        shown: picture(4),
      });
      d.tokens.kind = { type: 'color', value: '#000000' };
      const box = { x: 0, y: 0, width: 10, height: 10 };
      for (const node of [
        { id: 'named', type: 'text', name: 'logo', text: 'Label' },
        { id: 'pictured', type: 'image', asset: 'shown', alt: 'logo' },
      ]) {
        d.nodes[node.id] = { ...box, ...node };
        d.nodes.promo.children.push(node.id);
      }
    });
    const result = await pack('--json');
    expect(result.code).toBe(0);
    const library = parseLibrary(readFileSync(at('ui.aklib.json'), 'utf8'));
    if (!library.ok) throw new Error('the library was not read');
    const taken = Object.keys(library.library.assets ?? {}).sort();
    expect(taken).not.toContain('logo');
    expect(taken).not.toContain('Label');
    expect(taken).not.toContain('text');
    expect(taken).toContain('shown');
    expect(JSON.parse(result.out).assets).toEqual(Object.keys(library.library.assets ?? {}));
  });

  it('lists them for a person', async () => {
    written(() => {});
    const result = await pack();
    expect(result.out).toMatch(/^Assets: .+$/m);
  });
});
