import { describe, expect, it } from 'vitest';
import { CANVAS_IO_LIMITS } from '../../src/canvas/io/limits.js';
import { designFromText, designToText } from '../../src/canvas/io/text-format.js';
import { type DesignDocument, serializeDesign } from '../../src/design/index.js';
import { card } from './design-fixture.js';

const refusal = (source: string) => {
  const result = designFromText(source, 'yaml');
  if (result.ok) throw new Error('accepted');
  return `${result.diagnostics.find((d) => d.severity === 'error')?.code} ${result.diagnostics.find((d) => d.severity === 'error')?.message}`;
};

/** Strings a YAML writer is apt to change. */
const TRICKY = [
  '',
  ' ',
  'true',
  'null',
  '~',
  '1e3',
  '0x1F',
  '2026-01-01',
  '<<',
  '__x__',
  '- a',
  'a: b # c',
  '&a *a !b %c @d `e',
  '{[,]}',
  'line\nbreak\n',
  '\n\nleading',
  'trailing  \n  ',
  '\ttab\t',
  'cr\r\nlf\r',
  'u2028\u2028u2029\u2029nel\u0085',
  'nul\u0000bell\u0007del\u007f',
  '\ufeffbom',
  '"quote\' \\back',
  '---',
  '...',
  'Tiếng Việt: đường nghiêng ỹ ợ ặ 👋🏽',
  'e\u0301 and \u00e9',
  'x'.repeat(5_000),
  'half \ud800 pair \udc00',
];

function withText(text: string): DesignDocument {
  const document = card();
  document.nodes.label = { ...document.nodes.label, text, name: text.slice(0, 200) } as never;
  return document;
}

describe('canvas YAML and JSON', () => {
  it('writes JSON as the design file itself', () => {
    const result = designToText(card(), 'json');
    expect(result.ok && result.text).toBe(serializeDesign(card()));
  });

  it('round trips through YAML exactly', () => {
    for (const text of TRICKY) {
      const document = withText(text);
      const yaml = designToText(document, 'yaml');
      if (!yaml.ok) throw new Error(`${JSON.stringify(text)}: ${yaml.diagnostics[0]?.message}`);
      const back = designFromText(yaml.text, 'yaml');
      expect(back.ok && serializeDesign(back.document)).toBe(serializeDesign(document));
      // As it is after a file holds it.
      expect(Buffer.from(yaml.text, 'utf8').toString('utf8')).toBe(yaml.text);
    }
  });

  const head = 'format: akdesign\nversion: 1\nid: d\nchildren: []\n';

  it('keeps the design diagnostics', () => {
    expect(refusal(`${head}nodes: 3\n`)).toContain('DESIGN_INVALID');
    expect(refusal('format: akdesign\nversion: 7\n')).toContain('DESIGN_VERSION');
    expect(refusal('')).toContain('DESIGN_INVALID');
  });

  it.each([
    ['aliases', `${head}nodes: &n {}\nmore: *n\n`, 'aliases'],
    ['a duplicate key', `${head}nodes: {}\nid: e\n`, 'duplicate key "id"'],
    ['a number as a key', `${head}nodes: {}\n1: x\n`, 'must be a string'],
    ['a map as a key', `${head}nodes: {}\n? {a: 1}\n: x\n`, 'must be a string'],
    ['infinity', `${head}nodes: {}\nextra: .inf\n`, 'not finite'],
    ['a huge number', `${head}nodes: {}\nextra: 1e999\n`, 'not finite'],
    ['a custom tag', `${head}nodes: !!js/function x\n`, 'line 5'],
    ['two documents', `${head}nodes: {}\n---\na: 1\n`, 'DESIGN_PARSE'],
    ['an unsafe key', `${head}nodes: {}\n__proto__: {a: 1}\n`, 'DESIGN_UNSAFE'],
    ['broken syntax', `${head}nodes: [\n`, 'DESIGN_PARSE'],
  ])('refuses %s', (_, source, why) => {
    expect(refusal(source)).toContain(why);
    expect(({} as Record<string, unknown>).a).toBeUndefined();
  });

  it('does not write YAML it would refuse to read', () => {
    const document = card();
    const points = Array.from({ length: CANVAS_IO_LIMITS.yamlTokens / 4 }, () => 'x');
    document.nodes.title = { ...document.nodes.title, extra: points } as never;
    const result = designToText(document, 'yaml');
    expect(!result.ok && result.diagnostics[0]?.message).toContain('too large for YAML');
    expect(designToText(document, 'json').ok).toBe(true);
  }, 30_000);

  it('refuses hostile nesting and floods before they cost much', () => {
    const started = performance.now();
    expect(refusal(`a: ${'['.repeat(100_000)}`)).toContain('DESIGN_BOUNDS');
    expect(refusal(`${'- '.repeat(100_000)}x`)).toContain('DESIGN_BOUNDS');
    expect(refusal('- a\n'.repeat(CANVAS_IO_LIMITS.yamlTokens))).toContain('too many values');
    expect(performance.now() - started).toBeLessThan(20_000);
  });
});
