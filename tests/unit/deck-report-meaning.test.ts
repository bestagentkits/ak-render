import { describe, expect, it } from 'vitest';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';

// biome-ignore lint/suspicious/noExplicitAny: replies and specs are read loosely.
type Any = any;

const compose = (report: string, extra: object = {}): Any =>
  composeDeckOutline({ report, listOmitted: true, ...extra });
const content = (result: Any): Any[] => result.spec.slides.filter((slide: Any) => slide.section);
const bullets = (result: Any): string[] =>
  content(result).flatMap((s) => s.objects.flatMap((object: Any) => object.items ?? []));
const sections = (result: Any): string[] => [...new Set(content(result).map((s) => s.section))];
const parts = (result: Any): Any[] =>
  result.diagnostics.find((d: Any) => d.details?.rule === 'deck/omitted')?.details.parts ?? [];
const kinds = (result: Any): string[] => parts(result).map((part) => part.kind);
const deck = (result: Any) => JSON.stringify(result.spec);

describe('struck text', () => {
  it.each([
    ['~~We ship in March.~~ We ship in June.'],
    ['<del>We ship in March.</del> We ship in June.'],
    ['<s>We ship in March.</s> We ship in June.'],
    ['<strike>We ship in March.</strike> We ship in June.'],
    ['<del>\n\nWe ship in March.\n\n</del>\n\nWe ship in June.'],
    ['<div>\n~~We ship in March.~~ We ship in June.\n</div>'],
    ['- ~~We ship in March.~~ We ship in June.'],
  ])('never reaches a slide or notes: %j', (body) => {
    const result = compose(`## Plan\n\n${body}`);
    expect(deck(result)).not.toContain('March');
    expect(deck(result)).toContain('We ship in June.');
    expect(kinds(result)).toContain('struck text');
  });

  it('is left out of a heading and of the words listed for a table', () => {
    const result = compose(
      '## ~~March~~ June plan\n\nShip it.\n\n| a |\n|---|\n| ~~March~~ June |',
    );
    expect(deck(result)).toContain('June plan');
    expect(deck(result)).not.toContain('March');
    expect(parts(result).find((p) => p.kind === 'table').words).toBe('a | June');
  });

  it('leaves a tag that nothing closes as a name in the text', () => {
    const result = compose('## A\n\nThe <s> token starts it.\n\n**Then** <span>more</span>.');
    expect(deck(result)).toContain('token starts it');
    expect(deck(result)).toContain('more');
  });
});

describe('hiding inside a cell or footnote', () => {
  const after = '\n\n## B\n\nRollout is Friday.';

  it.each([
    [
      '| Hook | Note |\n|---|---|\n| h | matches `Agent|Task` and runs `.codex/hooks/<script>.cjs` here |',
    ],
    ['| a | b |\n|---|---|\n| x | use <template> here |'],
    ['| a |\n|---|\n| x | <script> |'],
    ['Note.[^1]\n\n[^1]: an <svg> icon'],
  ])('ends with it: %j', (body) => {
    const result = compose(`## A\n\nShip it.\n\n${body}${after}`);
    expect(sections(result)).toEqual(['A', 'B']);
    expect(deck(result)).toContain('Rollout is Friday.');
    expect(result.diagnostics.map((d: Any) => d.details?.rule)).not.toContain('deck/unclosed');
    expect(kinds(result).some((kind) => kind === 'table' || kind === 'footnote')).toBe(true);
  });

  it('says how much a tag in a sentence hid and how to keep it', () => {
    const result = compose(`## A\n\nShip it.\n\nUse <template> here.${after}`);
    const warning = result.diagnostics.find((d: Any) => d.details?.rule === 'deck/unclosed');
    expect(warning.message).toContain('4 more line(s)');
    expect(warning.message).toContain('put it in backticks: `<template>`');
  });
});

describe('HTML blocks', () => {
  it.each([
    ['<div>\n- Done: shipped the API\n- Next: billing\n- Risk: hiring\n</div>', 3],
    ['<div align="center">\n# Acme Report\nQuarter three\n\n</div>', 2],
  ])('are split the same way without special characters: %j', (body, count) => {
    const result = compose(`## A\n\n${body}`);
    expect(bullets(result)).toHaveLength(count);
    expect(deck(result)).not.toMatch(/# Acme|- Next/u);
  });
});

describe('task boxes and alert tags', () => {
  const report =
    '## A\n\n- [x] Ship API\n- [ ] Billing\n\n> [!WARNING]\n> Do not deploy on Friday.';

  it.each([
    ['en', ['Done: Ship API', 'To do: Billing', 'Warning: Do not deploy on Friday.']],
    ['vi', ['Đã xong: Ship API', 'Cần làm: Billing', 'Cảnh báo: Do not deploy on Friday.']],
  ])('are words in a deck in %s', (lang, expected) => {
    expect(bullets(compose(report, { lang }))).toEqual(expected);
  });

  it('are words inside an HTML block too, and only at the start of an item', () => {
    const result = compose('## A\n\n<div>\n- [X] Ship API\n</div>\n\nMark it [x] when done.');
    expect(bullets(result)).toEqual(['Done: Ship API', 'Mark it [x] when done.']);
  });
});
