import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { PatchOperation } from '../../src/diagnostics.js';
import { compile, recipe } from '../../src/index.js';
import type { JsonValue } from '../../src/json.js';
import { applyPatch } from '../../src/spec/json-patch.js';
import { validate } from '../../src/spec/validate.js';

const base = {
  version: 1,
  meta: { title: 'AI Social Radar' },
  blocks: [{ type: 'hero', title: 'Radar' }],
};

function applyJsonPatch(spec: unknown, patch: readonly PatchOperation[]): unknown {
  const patched = applyPatch(spec as JsonValue, patch);
  expect(patched).toBeDefined();
  return patched;
}

function diagnosticsOf(spec: unknown) {
  return validate(spec, { suggest: true }).diagnostics;
}

function only(spec: unknown, path: string) {
  const found = diagnosticsOf(spec).filter((diagnostic) => diagnostic.path === path);
  expect(found, path).toHaveLength(1);
  return found[0] as NonNullable<(typeof found)[0]>;
}

/** Diagnostics are read by agents: one short line each. */
function expectTerse(message: string): void {
  expect(message.length).toBeLessThan(170);
  expect(message).not.toContain('\n');
}

describe('spec shape diagnostics: meta', () => {
  it('names the meta fields for an unknown one', () => {
    const diagnostic = only({ ...base, meta: { title: 'X', date: '2026-12-04' } }, '$.meta.date');
    expect(diagnostic.message).toContain('meta fields: title, description, locale, slug');
    expect(diagnostic.details?.allowed).toEqual(['title', 'description', 'locale', 'slug']);
    expectTerse(diagnostic.message);
  });

  it('turns a string meta into a title with a safe fix', () => {
    const spec = { ...base, meta: 'AI Social Radar' };
    const diagnostic = only(spec, '$.meta');
    expect(diagnostic.message).toBe('expected a meta object: meta: { title: "AI Social Radar" }');
    const fix = diagnostic.fixes?.[0];
    expect(fix).toMatchObject({ rule: 'meta/wrap-title', classification: 'safe' });
    const repaired = applyJsonPatch(spec, fix?.patch ?? []);
    expect(validate(repaired).ok).toBe(true);
  });

  it('points a root title at meta when meta is missing', () => {
    const { meta: _meta, ...rest } = base;
    const diagnostics = diagnosticsOf({ ...rest, title: 'AI Social Radar' });
    expect(diagnostics.find((d) => d.path === '$.meta')?.message).toBe(
      '"meta" is required: meta: { title: "…" }; move "title" into it',
    );
    expect(diagnostics.find((d) => d.path === '$.title')).toMatchObject({ severity: 'warning' });
  });

  it('suggests renaming a near root key to meta', () => {
    const { meta, ...rest } = base;
    const message = diagnosticsOf({ ...rest, metadata: meta }).find(
      (d) => d.path === '$.meta',
    )?.message;
    expect(message).toContain('rename "metadata" to "meta"');
  });
});

describe('spec shape diagnostics: root and theme', () => {
  it('warns about an unknown root field with the supported list and the closest one', () => {
    const { blocks, ...rest } = base;
    const diagnostics = diagnosticsOf({ ...rest, block: blocks });
    const unknown = diagnostics.find((d) => d.path === '$.block');
    expect(unknown).toMatchObject({ severity: 'warning' });
    expect(unknown?.message).toContain('closest: blocks');
    expect(unknown?.message).toContain(
      'root fields: version, meta, theme, policy, state, datasets, assets, blocks',
    );
    expect(unknown?.fixes?.[0]?.patch.at(-1)).toMatchObject({ op: 'move', path: '/blocks' });
  });

  it('keeps a spec with a $schema hint free of warnings', () => {
    expect(
      validate({ $schema: 'https://agentkit.best/schema/page-spec.v1.json', ...base }).diagnostics,
    ).toEqual([]);
  });

  it('wraps a preset name written as the theme', () => {
    const spec = { ...base, theme: 'crimson-press' };
    const diagnostic = only(spec, '$.theme');
    expect(diagnostic.message).toBe('expected a theme object: theme: { preset: "crimson-press" }');
    expect(diagnostic.fixes?.[0]).toMatchObject({ classification: 'safe' });
    expect(validate(applyJsonPatch(spec, diagnostic.fixes?.[0]?.patch ?? [])).ok).toBe(true);
  });

  it('guesses a misspelled preset without calling it safe', () => {
    const diagnostic = only({ ...base, theme: 'crimson-pres' }, '$.theme');
    expect(diagnostic.message).toContain('preset: "crimson-press"');
    expect(diagnostic.message).toContain('themes lists the presets');
    expect(diagnostic.fixes?.[0]).toMatchObject({ classification: 'ambiguous' });
  });
});

describe('spec shape diagnostics: block type', () => {
  it('reports name instead of type at the name key, with a safe rename', () => {
    const spec = { ...base, blocks: [{ name: 'hero', title: 'Radar' }] };
    const diagnostic = only(spec, '$.blocks[0].name');
    expect(diagnostic.message).toBe('use "type", not "name": type: "hero"');
    expect(diagnostic.fixes?.[0]).toMatchObject({ rule: 'block/type-key', classification: 'safe' });
    expect(validate(applyJsonPatch(spec, diagnostic.fixes?.[0]?.patch ?? [])).ok).toBe(true);
  });

  it('lists the closest block types for a name that is not one', () => {
    const diagnostic = only({ ...base, blocks: [{ name: 'news-feed' }] }, '$.blocks[0].name');
    expect(diagnostic.message).toMatch(
      /^use "type", not "name"; "news-feed" is not a block type; closest: /u,
    );
    expect(diagnostic.details?.closest).toEqual(expect.arrayContaining(['social-feed']));
    expect(diagnostic.fixes?.[0]).toMatchObject({ classification: 'ambiguous' });
    expectTerse(diagnostic.message);
  });

  it('still asks for a type when no alias key is present', () => {
    const diagnostic = only({ ...base, blocks: [{ title: 'Radar' }] }, '$.blocks[0].type');
    expect(diagnostic.message).toContain('each block requires a "type"');
  });

  it('leaves publication-header name alone: it is a real prop there', () => {
    const spec = {
      ...base,
      blocks: [{ type: 'publication-header', name: 'AI Social Radar' }],
    };
    expect(validate(spec).ok).toBe(true);
  });

  it('names the closest prop for an unknown block property', () => {
    const diagnostic = only(
      { ...base, blocks: [{ type: 'hero', titel: 'Radar' }] },
      '$.blocks[0].titel',
    );
    expect(diagnostic.message).toBe('unknown property "titel" for this block; closest: title');
  });
});

describe('editorial examples', () => {
  it('compiles the newspaper recipe under crimson-press', () => {
    const spec = {
      ...(parse(recipe('newspaper').spec) as Record<string, unknown>),
      theme: { preset: 'crimson-press' },
    };
    const result = validate(spec);
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(compile(spec).bytes).toBeGreaterThan(0);
  });

  it('compiles the documented minimal editorial report with no diagnostics', () => {
    const guide = readFileSync(
      fileURLToPath(new URL('../../docs/agent-guide.md', import.meta.url)),
      'utf8',
    );
    const section = guide.slice(guide.indexOf('### Minimal editorial report'));
    const yaml = /```yaml\n([\s\S]*?)```/u.exec(section)?.[1];
    expect(yaml).toBeDefined();
    expect(validate(yaml as string).diagnostics).toEqual([]);
    const compiled = compile(yaml as string);
    expect(compiled.html).toContain('AI Social Radar');
  });
});
