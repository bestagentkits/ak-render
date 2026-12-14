import { describe, expect, it } from 'vitest';
import { compile, repair } from '../../src/index.js';
import { validate } from '../../src/spec/validate.js';

const hero = { type: 'hero', title: 'Radar' };

/** Diagnostics are read by agents: one short line each, nothing a terminal interprets. */
function expectTerse(message: string): void {
  expect(message.length).toBeLessThan(170);
  expect(message).not.toContain('\n');
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the assertion is about control characters.
  expect(message).not.toMatch(/[\u0000-\u001f\u007f]/u);
}

function messagesOf(spec: unknown): string[] {
  return validate(spec, { suggest: true }).diagnostics.map((diagnostic) => diagnostic.message);
}

describe('shape mistakes together: one validate, one repair', () => {
  it('reports theme and block-type mistakes even when meta is wrong', () => {
    const paths = validate({
      version: 1,
      meta: 'Radar',
      theme: 'crimson-press',
      blocks: [{ name: 'hero', title: 'Radar' }],
    }).diagnostics.map((diagnostic) => diagnostic.path);
    expect(paths).toEqual(expect.arrayContaining(['$.meta', '$.theme', '$.blocks[0].name']));
  });

  it('repairs a string meta, a preset string theme and name: hero in one call', () => {
    const result = repair({
      version: 1,
      meta: 'Radar',
      theme: 'crimson-press',
      blocks: [{ name: 'hero', title: 'Radar' }],
    });
    expect(result.ok).toBe(true);
    expect(result.changes.map((change) => change.rule).sort()).toEqual([
      'block/type-key',
      'meta/wrap-title',
      'theme/wrap-preset',
    ]);
    expect(validate(result.spec).ok).toBe(true);
  });
});

describe('echoed values stay short and inert', () => {
  it('cuts long keys and values and escapes control characters', () => {
    const cases: unknown[] = [
      { version: 1, meta: 'm'.repeat(5000), blocks: [hero] },
      { version: 1, meta: { title: 'X' }, blocks: [{ name: 'n'.repeat(3000), title: 'X' }] },
      { version: 1, meta: { title: 'X' }, ['k'.repeat(3000)]: 1, blocks: [hero] },
      { version: 1, meta: { title: 'X' }, blocks: [{ name: 'he\u001b[31mro', title: 'X' }] },
      { version: 1, meta: { title: 'X', ['q'.repeat(3000)]: 1 }, blocks: [hero] },
      { version: 1, meta: { title: 'X' }, theme: 'z'.repeat(3000), blocks: [hero] },
    ];
    for (const spec of cases) {
      const messages = messagesOf(spec);
      expect(messages.length).toBeGreaterThan(0);
      for (const message of messages) expectTerse(message);
    }
    const escaped = messagesOf(cases[3]).join(' ');
    expect(escaped).toContain('\\u001b');
  });
});

describe('meta/wrap-title is safe only within the title limit', () => {
  it('marks a 300-character string ambiguous, and repair leaves it', () => {
    const spec = { version: 1, meta: 't'.repeat(300), blocks: [hero] };
    const fix = validate(spec, { suggest: true }).diagnostics.find((d) => d.path === '$.meta')
      ?.fixes?.[0];
    expect(fix).toMatchObject({ rule: 'meta/wrap-title', classification: 'ambiguous' });
    const result = repair(spec);
    expect(result.ok).toBe(false);
    expect(result.changes).toEqual([]);
  });

  it('keeps a 200-character string safe, and the repaired spec validates', () => {
    const spec = { version: 1, meta: 't'.repeat(200), blocks: [hero] };
    const fix = validate(spec, { suggest: true }).diagnostics.find((d) => d.path === '$.meta')
      ?.fixes?.[0];
    expect(fix).toMatchObject({ rule: 'meta/wrap-title', classification: 'safe' });
    const result = repair(spec);
    expect(result.ok).toBe(true);
    expect(validate(result.spec).ok).toBe(true);
  });
});

describe('a version-less spec keeps or reports its root keys', () => {
  it('keeps the author meta title', () => {
    const spec = { meta: { title: 'Mine' }, blocks: [hero] };
    expect(validate(spec).diagnostics).toEqual([]);
    expect(compile(spec).html).toContain('<title>Mine</title>');
  });

  it('warns at $.title for a root title instead of dropping it silently', () => {
    const report = validate({ title: 'X', blocks: [hero] });
    expect(report.ok).toBe(true);
    const warning = report.diagnostics.find((diagnostic) => diagnostic.path === '$.title');
    expect(warning).toMatchObject({ severity: 'warning' });
    expect(warning?.message).toContain('belongs in meta');
  });

  it('warns about any other root key the old shape would have dropped', () => {
    const report = validate({ metadata: { title: 'X' }, blocks: [hero] });
    expect(report.diagnostics.map((diagnostic) => diagnostic.path)).toContain('$.metadata');
  });

  it('still migrates a bare block list with the default envelope', () => {
    expect(validate([hero]).diagnostics).toEqual([]);
  });
});
