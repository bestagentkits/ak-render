/** The example library in fixtures, driven through the commands the guide shows. */
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canvasInstances } from '../../src/canvas/library/index.js';
import { run as cli } from '../../src/cli.js';
import { expandNode, parseDesign } from '../../src/design/index.js';

const EXAMPLE = 'fixtures/canvas/libraries/shop';
const example = (name: string) => join(EXAMPLE, name);

let dir = '';
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ak-example-')));
  copyFileSync(example('demo.akdesign'), join(dir, 'demo.akdesign'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (name: string) => join(dir, name);
async function ak(...args: string[]) {
  let out = '';
  const code = await cli(['canvas', 'library', ...args, '--json'], {
    stdout: (text) => {
      out += text;
    },
    stderr: () => {},
  });
  return { code, ...JSON.parse(out) };
}
const design = (name: string) => {
  const parsed = parseDesign(readFileSync(at(name), 'utf8'));
  if (!parsed.ok) throw new Error('not a design');
  return parsed.document;
};
/** The words the family card draws. */
const words = (name: string) => [
  ...new Set(JSON.stringify(expandNode(design(name), 'family')).match(/"text":"[^"]*"/gu)),
];

describe('the example shop library', () => {
  it('packs each release from its source design to the committed bytes', async () => {
    for (const release of ['1', '2']) {
      const out = at(`shop-${release}.aklib.json`);
      const packed = await ak(
        'pack',
        example(`shop-${release}.akdesign`),
        ...['--id', 'shop', '--release', release, '--name', 'Shop kit'],
        ...['--spdx', 'MIT', '--holder', 'Example Shop', '--out', out],
      );
      expect(packed.code).toBe(0);
      expect(readFileSync(out, 'utf8')).toBe(
        readFileSync(example(`shop-${release}.aklib.json`), 'utf8'),
      );
    }
  });

  it('draws with no library file beside it', async () => {
    expect((await ak('status', at('demo.akdesign'))).code).toBe(0);
    expect(canvasInstances(design('demo.akdesign'))).toEqual(['family']);
    expect(words('demo.akdesign')).toEqual(['"text":"Gói gia đình"', '"text":"Mua ngay"']);
  });

  it('previews, updates keeping the override, and rolls back', async () => {
    const two = example('shop-2.aklib.json');
    const seen = await ak('preview', at('demo.akdesign'), two);
    expect(seen.preview.license).toMatchObject({ spdx: 'MIT', holder: 'Example Shop' });
    expect(seen.preview.affectedInstances).toEqual(['family']);

    const out = ['--out', at('two.akdesign')];
    expect((await ak('update', at('demo.akdesign'), two, ...out)).code).toBe(0);
    expect(words('two.akdesign')).toEqual([
      '"text":"Gói gia đình"',
      '"text":"99.000đ"',
      '"text":"Mua ngay"',
    ]);

    const back = ['--out', at('one.akdesign')];
    const one = example('shop-1.aklib.json');
    expect((await ak('rollback', at('two.akdesign'), one, ...back)).code).toBe(0);
    expect(words('one.akdesign')).toEqual(words('demo.akdesign'));
  });

  it('refuses a release whose components contain each other, naming the path', async () => {
    const refused = await ak('preview', at('demo.akdesign'), example('shop-cycle.aklib.json'));
    expect(refused.code).toBe(1);
    expect(JSON.stringify(refused)).toMatch(/component:\w+ -> component:\w+ -> component:\w+/u);
  });

  it('flags a release that declares no licence', async () => {
    const { license: _, ...bare } = JSON.parse(readFileSync(example('shop-2.aklib.json'), 'utf8'));
    writeFileSync(at('bare.aklib.json'), JSON.stringify(bare));
    const seen = await ak('preview', at('demo.akdesign'), at('bare.aklib.json'));
    expect(seen.preview.license.declared).toBe(false);
  });
});
