import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyTokens, parseTokenSet, scanTokens } from '../../src/canvas/library/index.js';
import { resolveToken } from '../../src/design/index.js';
import { design, run } from './canvas-library-fixture.js';

const APP = new URL('../../fixtures/canvas/libraries/app', import.meta.url);
const made: string[] = [];
const temp = (): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ak-tokens-')));
  made.push(dir);
  return dir;
};
const app = (): string => {
  const dir = temp();
  cpSync(APP, dir, { recursive: true });
  return dir;
};
const put = (dir: string, path: string, text: string) => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), text);
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Symlinks need a permission on Windows that a runner may not have. */
const canLink = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'ak-link-'));
  try {
    symlinkSync(dir, join(dir, 'to'), 'dir');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();
const link = symlinkSync;

describe('scanning a codebase', () => {
  it('reads data files and names the source of each token', () => {
    const found = scanTokens(app());
    expect(found.tokens['color-brand']).toEqual({
      type: 'color',
      value: '#0a58ca',
      modes: { dark: '#6ea8fe' },
      source: 'src/theme.css',
    });
    expect(found.tokens['color-link']).toMatchObject({ value: { token: 'color-brand' } });
    expect(found.tokens['space-md']).toMatchObject({ type: 'number', value: 16 });
    expect(found.tokens['font-body']).toMatchObject({ type: 'font', value: 'Be Vietnam Pro' });
    expect(found.tokens['brand.accent']).toMatchObject({ source: 'tokens/brand.tokens.json' });
    expect(found.tokens['brand.cta']).toMatchObject({ value: { token: 'brand.accent' } });
    expect(found.tokens['radius.md']).toMatchObject({ type: 'number', value: 8 });
    expect(found.tokens['color-accent']).toMatchObject({
      value: '#7c3aed',
      modes: { dark: '#c4b5fd' },
      source: 'themes/acme.theme.yaml',
    });
    expect(found.tokens['radius-medium']).toMatchObject({ type: 'number', value: 12 });
    expect(Object.keys(found.tokens)).not.toContain('color-local');
  });

  it('reports configuration code without running it', () => {
    const dir = app();
    const found = scanTokens(dir);
    expect(found.unsupported.map((n) => n.path)).toEqual(['tailwind.config.js']);
    expect(existsSync(join(dir, 'ran.txt'))).toBe(false);
  });

  it('leaves out values a design cannot hold', () => {
    const found = scanTokens(app());
    for (const name of ['color-evil', 'font-evil', 'color-calc']) {
      expect(found.tokens).not.toHaveProperty(name);
      expect(found.skipped.map((n) => n.name)).toContain(name);
    }
    expect(JSON.stringify(found.tokens)).not.toMatch(/javascript|expression|url\(/);
  });

  it('reads CRLF files the same as LF', () => {
    const lf = app();
    const crlf = app();
    for (const path of ['src/theme.css', 'themes/acme.theme.yaml']) {
      const text = readFileSync(join(crlf, path), 'utf8').replaceAll('\r\n', '\n');
      writeFileSync(join(crlf, path), text.replaceAll('\n', '\r\n'));
    }
    expect(scanTokens(crlf)).toEqual(scanTokens(lf));
  });

  it.skipIf(!canLink)('does not follow a link out of the folder', () => {
    const outside = temp();
    put(outside, 'theme.css', ':root { --stolen: #123456; }');
    put(outside, 'more/theme.css', ':root { --stolen-too: #123456; }');
    const dir = temp();
    put(dir, 'own.css', ':root { --own: #000000; }');
    link(join(outside, 'theme.css'), join(dir, 'link.css'), 'file');
    link(join(outside, 'more'), join(dir, 'more'), 'dir');
    const found = scanTokens(dir);
    expect(Object.keys(found.tokens)).toEqual(['own']);
    expect(found.skipped).toEqual([
      { path: 'link.css', reason: 'refused: the link leaves the folder' },
      { path: 'more', reason: 'refused: the link leaves the folder' },
    ]);
  });

  it.skipIf(!canLink)('scans a folder reached through a link', () => {
    const dir = temp();
    put(dir, 'real/theme.css', ':root { --own: #000000; }');
    link(join(dir, 'real'), join(dir, 'alias'), 'dir');
    expect(Object.keys(scanTokens(join(dir, 'alias')).tokens)).toEqual(['own']);
  });

  it('bounds what it reads', () => {
    const dir = temp();
    put(dir, 'big.css', `:root { --a: #000000; }\n/*${'x'.repeat(1024 * 1024)}*/`);
    put(dir, 'node_modules/dep/theme.css', ':root { --dep: #000000; }');
    const found = scanTokens(dir);
    expect(found.tokens).toEqual({});
    expect(found.skipped).toEqual([{ path: 'big.css', reason: 'larger than 1048576 bytes' }]);
  });

  it('takes the first definition in path order and reports the other', () => {
    const dir = temp();
    put(dir, 'b.css', ':root { --x: #222222; }');
    put(dir, 'a.css', ':root { --x: #111111; }');
    const found = scanTokens(dir);
    expect(found.tokens.x).toMatchObject({ value: '#111111', source: 'a.css' });
    expect(found.skipped).toEqual([
      { path: 'b.css', name: 'x', reason: 'already taken from a.css' },
    ]);
  });

  it('refuses aliases in a YAML preset', () => {
    const dir = temp();
    put(dir, 'x.theme.yaml', 'tokens:\n  color-accent: &a "#000000"\n  color-text: *a\n');
    const found = scanTokens(dir);
    expect(found.tokens).toEqual({});
    expect(found.skipped).toEqual([{ path: 'x.theme.yaml', reason: 'cannot be read or parsed' }]);
  });
});

const scanned = (css: string) => {
  const dir = temp();
  put(dir, 'theme.css', css);
  return scanTokens(dir);
};

describe('where a sheet keeps its global values', () => {
  it.each([
    '@theme inline',
    '@theme static',
    '@theme reference',
    '@theme default',
    '@theme reference inline',
    '@theme default inline static',
  ])('reads %s as base values', (block) => {
    const found = scanned(
      `:root { --primary: #0a58ca; } ${block} { --color-primary: var(--primary); --space: 8px; }`,
    );
    expect(found.tokens['color-primary']).toMatchObject({ value: { token: 'primary' } });
    expect(found.tokens.space).toMatchObject({ value: 8 });
    expect(found.skipped).toEqual([]);
  });

  it('keeps the value a theme block hands through to itself', () => {
    const found = scanned(
      ':root { --font-sans: Inter; } @theme inline { --font-sans: var(--font-sans); }',
    );
    expect(found.tokens['font-sans']).toMatchObject({ value: 'Inter' });
  });

  it('reads a list that names the root and the host', () => {
    const found = scanned(':root, :host { --a: #111111 } html, :host { --b: #222222 }');
    expect(Object.keys(found.tokens)).toEqual(['a', 'b']);
  });

  it.each([
    '@media (prefers-color-scheme: dark) { --a: #000000 }',
    '&.dark { --a: #000000 }',
    '&[data-theme="dark"] { --a: #000000 }',
    '.dark & { --a: #000000 }',
  ])('reads the dark value nested in the root as %s', (nested) => {
    const found = scanned(`:root { --a: #ffffff; ${nested} }`);
    expect(found.tokens.a).toMatchObject({ value: '#ffffff', modes: { dark: '#000000' } });
  });

  it.each([
    ['@theme prefix(tw)', '@theme prefix(tw) { --a: #000000 }'],
    ['body', 'body { --a: #000000 }'],
    ['*', '*, ::after { --a: #000000 }'],
    [':root, .card', ':root, .card { --a: #000000 }'],
    [':where(:root)', ':where(:root) { --a: #000000 }'],
    ['html[data-theme="blue"]', 'html[data-theme="blue"] { --a: #000000 }'],
    ['min-width', '@media (min-width: 40rem) { :root { --a: #000000 } }'],
    ['light', '@media (prefers-color-scheme: light) { :root { --a: #000000 } }'],
    ['@supports', ':root { @supports (color: red) { --a: #000000 } }'],
  ])('says that it left %s out', (name, css) => {
    const found = scanned(css);
    expect(found.tokens).toEqual({});
    expect(found.skipped).toHaveLength(1);
    expect(found.skipped[0]?.path).toBe('theme.css');
    expect(found.skipped[0]?.reason).toContain(name);
  });

  it('says nothing about the properties of one component', () => {
    const found = scanned('.card { --gap: 4px; .title { --x: 1px } }');
    expect(found).toMatchObject({ tokens: {}, skipped: [] });
  });

  it.each([
    String.raw`.a\{ {color:red} :root{--b:#222222}`,
    String.raw`.a\} {color:red} :root{--b:#222222}`,
    String.raw`.a\"b {color:red} :root{--b:#222222}`,
  ])('does not count an escaped mark as a block: %s', (css) => {
    expect(scanned(css).tokens.b).toMatchObject({ value: '#222222' });
  });
});

const board = () =>
  design(
    [{ id: 'board', type: 'artboard', x: 0, y: 0, width: 10, height: 10, children: [] }],
    ['board'],
  );
const read = (value: unknown) => {
  const parsed = parseTokenSet(JSON.stringify(value));
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.tokens;
};
const set = (tokens: object) => ({ kind: 'ak-token-set', version: 1, tokens });

describe('applying a token file', () => {
  it('adds what a scan found, with its modes', () => {
    const tokens = read(scanTokens(app()));
    const applied = applyTokens(board(), tokens);
    if (!applied.ok) throw new Error(applied.message);
    let doc = run(board(), applied.result.commands);
    expect(applied.result.added).toContain('color-brand');
    doc = run(doc, [{ type: 'setMode', mode: 'dark' }]);
    expect(resolveToken(doc, 'color-link')).toBe('#6ea8fe');
  });

  it('keeps the design’s own values unless told to replace them', () => {
    const doc = design([], [], { tokens: { a: { type: 'color', value: '#000000' } } });
    const tokens = read(set({ a: { type: 'color', value: '#ffffff', source: 'x.css' } }));
    const kept = applyTokens(doc, tokens);
    expect(kept.ok && kept.result).toMatchObject({ kept: ['a'], commands: [] });
    const replaced = applyTokens(doc, tokens, { replace: true });
    expect(replaced.ok && replaced.result.replaced).toEqual(['a']);
  });

  it.each([
    ['a value that is not a colour', set({ a: { type: 'color', value: 'red;}' } })],
    ['a field a token lacks', set({ a: { type: 'color', value: '#000000', css: 'x' } })],
    ['a reference to nothing', set({ a: { type: 'color', value: { token: 'b' } } })],
    [
      'a loop',
      set({
        a: { type: 'color', value: { token: 'b' } },
        b: { type: 'color', value: { token: 'a' } },
      }),
    ],
    ['a name that is not an id', set({ 'a b': { type: 'color', value: '#000000' } })],
  ])('refuses %s', (_name, value) => {
    expect(applyTokens(board(), read(value)).ok).toBe(false);
  });

  it('refuses a file of another kind or with repeated keys', () => {
    expect(parseTokenSet('{"kind":"x"}')).toMatchObject({ ok: false });
    expect(parseTokenSet('{"kind":1,"kind":2}')).toMatchObject({ ok: false });
  });
});

describe('what looks like a comment but is not one', () => {
  const root = ':root{--background:#ffffff;--primary:#0a58ca}';
  const cases: Record<string, string> = {
    'a source glob': `@source "../components/ui/*.tsx";\n${root}`,
    'a string in a rule': `.x::after{content:"/*"}\n${root}`,
    'a single-quoted string': `.x::after{content:'a\\'/*'}\n${root}`,
    'an unquoted address': `.x{background:url(http://x/*.png)}\n${root}`,
    'a brace in a string': `.x::after{content:"{"}\n${root}`,
  };
  for (const [what, css] of Object.entries(cases))
    it(`reads the tokens after ${what}`, () => {
      const dir = temp();
      put(dir, 'theme.css', css);
      const found = scanTokens(dir);
      expect(Object.keys(found.tokens)).toEqual(['background', 'primary']);
      expect(found.skipped).toEqual([]);
    });

  it('says which file has a comment that is never closed', () => {
    const dir = temp();
    put(dir, 'theme.css', `${root}\n/* left open\n:root{--late:#000000}`);
    const found = scanTokens(dir);
    expect(Object.keys(found.tokens)).toEqual(['background', 'primary']);
    expect(found.skipped).toEqual([
      { path: 'theme.css', reason: 'a comment is never closed; what follows it is not read' },
    ]);
  });

  it('reads each long selector once, however many blocks sit inside it', () => {
    const dir = temp();
    const long = ':root,'.repeat(20_000);
    put(dir, 'theme.css', `${long}:root{${'--a:1;x{}'.repeat(12_000)}}`);
    put(dir, 'more.css', `@media ${long.replaceAll(',', ' ')}{${'b{--b:1}'.repeat(12_000)}}`);
    const from = performance.now();
    expect(Object.keys(scanTokens(dir).tokens)).toEqual(['a']);
    // Linear work takes well under a second; reading the selector per block, minutes.
    expect(performance.now() - from).toBeLessThan(20_000);
  }, 120_000);
});
