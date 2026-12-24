/** How real projects write their tokens, and what a hostile folder can do with the scan. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanTokens } from '../../src/canvas/library/index.js';

const made: string[] = [];
const folder = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ak-values-'));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const values = (dir: string) =>
  Object.fromEntries(Object.entries(scanTokens(dir).tokens).map(([k, v]) => [k, v.value]));

describe('one name set twice in a file', () => {
  it('takes the last, as CSS does, and names the value that is not used', () => {
    const dir = folder({
      'a.css':
        ':root { --brand: #111111; } :root { --brand: #222222; --x: #000000; --x: var(--brand); }',
    });
    const found = scanTokens(dir);
    expect(found.tokens.brand?.value).toBe('#222222');
    expect(found.tokens.x?.value).toEqual({ token: 'brand' });
    expect(found.skipped.map((n) => `${n.name} ${n.reason}`)).toEqual([
      'brand set again later in the file; #111111 is not used',
      'x set again later in the file; #000000 is not used',
    ]);
  });

  it('leaves a name out when its last value cannot be read', () => {
    const found = scanTokens(folder({ 'a.css': ':root { --a: #111111; --a: currentColor; }' }));
    expect(found.tokens).toEqual({});
  });
});

describe('the forms tokens are written in', () => {
  it('reads rem, rgb, hsl, bare HSL colours and oklch', () => {
    const dir = folder({
      'a.css': `:root {
        --radius: 0.75rem;
        --a: rgb(255, 0, 0);
        --b: rgb(0 0 255 / 50%);
        --c: hsl(120, 100%, 25%);
        --background: 222.2 84% 4.9%;
        --d: oklch(0.6279554 0.2576833 29.2338812);
        --e: oklch(70% 0.4 30);
      }`,
    });
    const found = scanTokens(dir);
    expect(values(dir)).toMatchObject({
      radius: 12,
      a: '#ff0000',
      b: '#0000ff80',
      c: '#008000',
      background: '#020817',
      d: '#ff0000',
    });
    expect(found.tokens.e?.type).toBe('color');
    const said = Object.fromEntries(found.converted.map((n) => [n.name, n.reason]));
    expect(said.radius).toContain('16 pixels to the rem');
    expect(said.background).toContain('HSL');
    expect(said.e).toContain('clipped');
    expect(said.d).not.toContain('clipped');
  });

  it('reads the rem values of a theme preset', () => {
    const dir = folder({
      'team.yaml': 'tokens:\n  radius-medium: "0.75rem"\n  space-unit: "0.25rem"\n',
    });
    expect(values(dir)).toEqual({ 'radius-medium': 12, 'space-unit': 4 });
  });

  it('knows a theme preset by what it holds, at any name', () => {
    const preset = 'tokens:\n  color-accent: "#123456"\n';
    const dir = folder({ '.ak-render/themes/team.yaml': preset, 'package.json': '{"name":"x"}' });
    const found = scanTokens(dir);
    expect(found.tokens['color-accent']?.source).toBe('.ak-render/themes/team.yaml');
    expect(found.skipped).toEqual([]);
    const other = scanTokens(folder({ 'themes/readme.json': '{"a":1}' }));
    expect(other.skipped).toEqual([{ path: 'themes/readme.json', reason: 'not a theme preset' }]);
  });

  it('does not take a negated dark query as dark', () => {
    const dir = folder({
      'a.css':
        ':root { --bg: #ffffff; } @media not (prefers-color-scheme: dark) { :root { --bg: #eeeeee; } }',
    });
    const found = scanTokens(dir);
    expect(found.tokens.bg).toEqual({ type: 'color', value: '#ffffff', source: 'a.css' });
    expect(found.skipped).toEqual([
      { path: 'a.css', reason: 'a negated colour scheme query is left out' },
    ]);
  });
});

describe('the largest files it reads', () => {
  // Quadratic work on either shape takes minutes; the bound only catches that.
  const bound = { timeout: 30_000 };

  it('reads a long selector once per block', bound, () => {
    const head = ':root,'.repeat(60_000);
    const dir = folder({ 'a.css': `${head}:root{${'--a:1;'.repeat(110_000)}}` });
    const found = scanTokens(dir);
    expect(found.tokens.a?.value).toBe(1);
    expect(found.skipped.length).toBeLessThanOrEqual(500);
  });

  it('settles a long chain of references in one pass', bound, () => {
    const links = 45_000;
    let css = '';
    for (let i = 0; i < links; i += 1) css += `--a${i}:var(--a${i + 1});`;
    const dir = folder({ 'a.css': `:root{--a${links}:#000000;${css}}` });
    const found = scanTokens(dir);
    expect(Object.keys(found.tokens)).toHaveLength(5_000);
    expect(found.tokens[`a${links - 1}`]?.value).toEqual({ token: `a${links}` });
  });
});

describe('what the scan opened', () => {
  it('lists every file, whether or not a token came from it', () => {
    const dir = folder({
      'a.css': ':root { --x: #111111; }',
      'b.tokens.json': '{"x":{"$type":"color","$value":"#222222"}}',
      'bad.tokens.json': '{',
      'package.json': '{}',
    });
    const opened: string[] = [];
    scanTokens(dir, opened);
    // The scan names real paths, and macOS puts its temporary folder behind a link.
    const real = realpathSync(dir);
    expect(opened.map((path) => relative(real, path)).sort()).toEqual([
      'a.css',
      'b.tokens.json',
      'bad.tokens.json',
      'package.json',
    ]);
  });
});
