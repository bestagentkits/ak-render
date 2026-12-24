/** What a pinned copy carries: what is drawn, in fonts any compiler can read. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { runtimeDecompressors } from '../../src/canvas/bridge/decompress.js';
import { drawSnapshot } from '../../src/canvas/bridge/draw.js';
import { extractSnapshot, parseSnapshot } from '../../src/canvas/bridge/snapshot.js';
import { readTables } from '../../src/canvas/text/font-container.js';
import { nodeDecompressors } from '../../src/canvas/text/node-fonts.js';
import { compile } from '../../src/index.js';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';
import { fontAsset, parsed, text } from './canvas-export-fixtures.js';

let dir: Folder;
beforeEach(() => {
  dir = folder();
  dir.write('page.yaml', PAGE);
});
afterEach(() => {
  vi.restoreAllMocks();
  dir.remove();
});

const embed = (frame: string, block: string) => {
  const done = dir.cli(
    'canvas',
    'frame',
    'embed',
    dir.at('page.yaml'),
    dir.at('art.akdesign'),
    '--frame',
    frame,
    '--alt',
    'A drawing',
    '--block',
    block,
  );
  // Warnings about the drawing are not a refusal.
  expect(done.err.replace(/^warning: .*\n/gm, '')).toBe('');
};
const spec = () => parse(dir.read('page.yaml'));

const design = (nodes: Array<Record<string, unknown>>, roots: string[], more = {}) =>
  parsed(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'made-for-a-test',
      name: 'Test',
      children: roots,
      nodes: Object.fromEntries(nodes.map((node) => [node.id as string, node])),
      ...more,
    }),
  );

/** A frame that holds much that it does not draw. */
function withSecrets() {
  const layers = [
    text('shown', 'Shown words', { name: 'NAME-OF-SHOWN', motion: { recipe: 'fade-in' } }),
    text('gone', 'HIDDEN-PRICE', { hidden: true, name: 'NAME-OF-HIDDEN' }),
    text('clear', 'CLEAR-WORDS', {
      opacity: 0,
      layoutItem: { width: 'fixed', height: 'hug' },
    }),
    text('after', 'After it'),
    { id: 'one', type: 'instance', x: 0, y: 0, width: 120, height: 60, component: 'tag' },
    {
      id: 'two',
      type: 'instance',
      x: 0,
      y: 0,
      width: 120,
      height: 60,
      component: 'tag',
      overrides: { label: { text: 'Second tag' }, extra: { text: 'OVERRIDE-SECRET' } },
      orphaned: [{ at: 'removed', override: { text: 'ORPHAN-SECRET' } }],
    },
    {
      id: 'numbers',
      type: 'widget',
      x: 0,
      y: 0,
      width: 180,
      height: 40,
      ref: { kind: 'page-spec', document: 'PRIVATE-PLAN', block: 'revenue' },
      'x-note': 'UNKNOWN-KEY-SECRET',
    },
  ];
  return design(
    [
      {
        id: 'board',
        type: 'artboard',
        name: 'NAME-OF-BOARD',
        x: 0,
        y: 0,
        width: 300,
        height: 500,
        layout: { mode: 'column', gap: 8 },
        fills: [{ kind: 'solid', color: { token: 'paper' } }],
        children: layers.map((l) => l.id),
      },
      ...layers,
      {
        id: 'tag',
        type: 'component',
        name: 'NAME-OF-COMPONENT',
        x: 500,
        y: 0,
        width: 120,
        height: 60,
        children: ['label', 'extra'],
      },
      text('label', 'First tag', { y: 0, name: 'NAME-OF-LABEL' }),
      text('extra', 'DEFAULT-EXTRA', { y: 30, hidden: true }),
    ],
    ['board', 'tag'],
    {
      tokens: { paper: { type: 'color', value: '#ffffff', modes: { dark: '#101010' } } },
      mode: 'dark',
    },
  );
}

const PRIVATE = [
  'HIDDEN-PRICE',
  'CLEAR-WORDS',
  'OVERRIDE-SECRET',
  'ORPHAN-SECRET',
  'DEFAULT-EXTRA',
  'PRIVATE-PLAN',
  'UNKNOWN-KEY-SECRET',
  'NAME-OF-',
  'fade-in',
  '#ffffff',
];

describe('what a pinned copy carries', () => {
  it('is what the frame draws, and nothing else from the design', () => {
    const { text: pinned } = extractSnapshot(withSecrets(), 'board', nodeDecompressors);
    expect(PRIVATE.filter((secret) => pinned.includes(secret))).toEqual([]);
    expect(pinned).toContain('Second tag');
    expect(pinned).toContain('First tag');
  });

  it('draws the same picture and words as the frame in the design', () => {
    const source = withSecrets();
    const whole = { ...source, children: ['board', 'tag'] };
    const pin = parseSnapshot(extractSnapshot(source, 'board', nodeDecompressors).text);
    const cut = drawSnapshot(pin.document, 'x-', runtimeDecompressors);
    expect(cut).toEqual(drawSnapshot(whole, 'x-', runtimeDecompressors));
  });

  it('is the same when pinned from itself', () => {
    const first = extractSnapshot(withSecrets(), 'board', nodeDecompressors);
    const again = extractSnapshot(first.document, 'board', nodeDecompressors);
    expect(again.text).toBe(first.text);
  });

  it('keeps status current, and lets a recovered design be compared', () => {
    dir.write('art.akdesign', designText(withSecrets()));
    embed('board', 'drawing');
    const status = (...more: string[]) =>
      JSON.parse(dir.cli('canvas', 'frame', 'status', dir.at('page.yaml'), '--json', ...more).out)
        .frames[0].status;
    expect(status()).toBe('current');
    dir.cli('canvas', 'frame', 'recover', dir.at('page.yaml'), '--out', dir.at('back.akdesign'));
    expect(status('--source', dir.at('back.akdesign'))).toBe('current');
  });
});

/** Two faces of one family, and two boards: one uses both, one only the bold. */
function twoBoards() {
  const words = (id: string, weight: number) =>
    text(id, 'abab', { textStyle: { fontFamily: 'Mine', fontWeight: weight } });
  const board = (id: string, x: number, children: string[]) => ({
    id,
    type: 'artboard',
    x,
    y: 0,
    width: 200,
    height: 100,
    children,
  });
  return design(
    [
      board('both', 0, ['regular', 'bold']),
      board('heavy', 400, ['only-bold']),
      words('regular', 400),
      words('bold', 700),
      words('only-bold', 700),
    ],
    ['both', 'heavy'],
    {
      assets: {
        regular: { ...fontAsset(0), weight: 400 },
        bold: { ...fontAsset(8), weight: 700 },
      },
    },
  );
}

const faces = (html: string) =>
  (html.match(/@font-face\{font-family:"AKC [^}]*\}/g) ?? []).map((rule) =>
    rule.replace(/base64,[^)]*/, 'base64,'),
  );

describe('frames of one page that share a font file', () => {
  it('declare every face either uses, in either order', () => {
    dir.write('art.akdesign', designText(twoBoards()));
    embed('both', 'aa');
    embed('heavy', 'bb');
    const page = spec();
    const one = faces(compile(page).html);
    expect(one.map((rule) => /font-weight:(\d+)/.exec(rule)?.[1]).sort()).toEqual(['400', '700']);
    page.blocks.push(page.blocks.splice(-2, 1)[0]);
    expect(faces(compile(page).html)).toEqual(one);
  });

  it('keeps apart two designs that give the same files other weights', () => {
    dir.write('art.akdesign', designText(twoBoards()));
    embed('both', 'aa');
    const swapped = twoBoards();
    const assets = swapped.assets as unknown as Record<string, { weight: number }>;
    (assets.regular as { weight: number }).weight = 700;
    (assets.bold as { weight: number }).weight = 400;
    dir.write('art.akdesign', designText(swapped));
    embed('both', 'bb');
    const names = faces(compile(spec()).html).map((rule) => /AKC \w+/.exec(rule)?.[0]);
    expect(new Set(names).size).toBe(2);
  });
});

/** A design whose headline is set in a real WOFF2. */
function woff2Design() {
  const bytes = readFileSync(new URL('../../assets/fonts/geist/latin.woff2', import.meta.url));
  const source = full();
  const headline = source.nodes.headline as unknown as { textStyle: object };
  headline.textStyle = { fontFamily: 'Brand Sans' };
  source.assets = {
    brand: {
      mime: 'font/woff2',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
      data: bytes.toString('base64'),
      family: 'Brand Sans',
      weight: [100, 900],
      fontStyle: 'normal',
    },
  } as never;
  return { source, bytes };
}

const noZlib = () => vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined as never);

describe('a compressed design font', () => {
  it('is pinned in a form that needs no zlib to read, and still a WOFF2', () => {
    const { source, bytes } = woff2Design();
    dir.write('art.akdesign', designText(source));
    embed('board', 'drawing');
    const html = compile(spec()).html;
    const asset = Object.values(spec().assets)[0] as { data: string };
    const pin = JSON.parse(Buffer.from(asset.data, 'base64').toString());
    const stored = Buffer.from(pin.assets.brand.data, 'base64');
    expect(stored.subarray(0, 4).toString()).toBe('wOF2');
    // A real Brotli decoder reads the same tables from it.
    const brotli = {
      inflate: nodeDecompressors.inflate,
      brotli: (data: Uint8Array) => brotliDecompressSync(data),
    };
    for (const tag of ['cmap', 'head', 'hmtx', 'glyf']) {
      const read = (file: Buffer) => readTables(file, brotli).get(tag);
      const same = read(stored);
      const original = read(bytes);
      expect(same && Buffer.from(same.buffer, same.byteOffset, same.byteLength)).toEqual(
        original && Buffer.from(original.buffer, original.byteOffset, original.byteLength),
      );
    }
    noZlib();
    expect(compile(spec()).html).toBe(html);
  });

  it('says what to do when a font is still compressed and zlib is missing', () => {
    const { bytes } = woff2Design();
    noZlib();
    expect(() => readTables(bytes, runtimeDecompressors)).toThrow(
      /canvas frame refresh[\s\S]*TTF or OTF/,
    );
  });
});
