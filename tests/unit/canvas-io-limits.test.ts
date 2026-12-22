import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CANVAS_IO_LIMITS } from '../../src/canvas/io/limits.js';
import { readDesignPackage } from '../../src/canvas/io/package.js';
import { designFromText } from '../../src/canvas/io/text-format.js';
import { parseDesign } from '../../src/design/index.js';
import { DESIGN_LIMITS } from '../../src/design/limits.js';
import { rawZip } from './canvas-io-zip-support.js';

const encode = new TextEncoder();
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const head = 'format: akdesign\nversion: 1\nid: d\nchildren: []\n';
const flood = (unit: string, bytes: number) => unit.repeat(Math.floor(bytes / unit.length));
const first = (result: { ok: boolean; diagnostics: { code: string; message: string }[] }) => {
  if (result.ok) throw new Error('accepted');
  return `${result.diagnostics[0]?.code} ${result.diagnostics[0]?.message}`;
};
const took = (work: () => void) => {
  const started = performance.now();
  work();
  return performance.now() - started;
};
// The most a YAML source may hold; a longer one is refused by its length alone.
const big = DESIGN_LIMITS.sourceLength - 1024;

describe('cost of hostile text', () => {
  it.each(['"" ', '] ', '} ', ', ', '*a ', '&a ', '!a ', '? ', ': ', '- ', '"a": ', 'a\n'])(
    'refuses a flood of %j at the size limit quickly',
    (unit) => {
      const source = head + flood(unit, big);
      const time = took(() =>
        expect(first(designFromText(source, 'yaml'))).toMatch(/^DESIGN_(PARSE|BOUNDS) /),
      );
      expect(time).toBeLessThan(30_000);
    },
    60_000,
  );

  it('refuses JSON holding millions of values before parsing it', () => {
    const source = `[${flood('{},', 45 * 1024 * 1024)}{}]`;
    const time = took(() => expect(first(parseDesign(source))).toContain('too many values'));
    expect(time).toBeLessThan(5_000);
  }, 30_000);

  it('does not count commas and brackets inside strings as values', () => {
    const name = '[,{'.repeat(DESIGN_LIMITS.values);
    const source = JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'd',
      children: [],
      nodes: {},
      name,
    });
    expect(parseDesign(source).diagnostics.map((d) => d.message)).not.toContain(
      'the file holds too many values',
    );
  });
});

describe('cost of a whole package', () => {
  const design = (values: number) =>
    encode.encode(
      `{"format":"akdesign","version":1,"id":"d","children":[],"nodes":{},"x":[${'{},'.repeat(values / 2)}{}]}`,
    );

  it('bounds the values of all designs together before parsing any', () => {
    const each = design(1_000_000);
    const count = Math.ceil(CANVAS_IO_LIMITS.packageValues / 1_000_000) + 1;
    const names = Array.from(
      { length: count },
      (_, i) => `history/${String(i + 1).padStart(4, '0')}.akdesign`,
    );
    const listed = (path: string) => ({ path, sha256: sha(each), size: each.length, embedded: [] });
    const manifest = {
      format: 'akdesign-package',
      version: 1,
      design: listed('design.akdesign'),
      assets: [],
      history: names.map(listed),
    };
    const bytes = rawZip([
      { name: 'manifest.json', bytes: encode.encode(JSON.stringify(manifest)) },
      { name: 'design.akdesign', bytes: each, deflate: true },
      ...names.map((name) => ({ name, bytes: each, deflate: true })),
    ]);
    const time = took(() => expect(first(readDesignPackage(bytes))).toContain('PACKAGE_BOUNDS'));
    expect(time).toBeLessThan(5_000);
  }, 30_000);
});
