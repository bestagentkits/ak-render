import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { repair } from '../../src/spec/repair.js';
import { validate } from '../../src/spec/validate.js';

const source = readFileSync(
  new URL('../../fixtures/pages/canvas-frame.yaml', import.meta.url),
  'utf8',
);

const withWidgets = (widgets: unknown) => {
  const page = parse(source);
  page.blocks.find((one: { type: string }) => one.type === 'canvas-frame').widgets = widgets;
  return page;
};

describe('a canvas frame with widgets of the wrong shape', () => {
  it.each([
    ['a numeric layer', [{ layer: 7, block: 'revenue' }], 'widgets[0].layer'],
    ['a numeric block', [{ layer: 'numbers', block: 7 }], 'widgets[0].block'],
    ['an empty entry', [null], 'widgets[0]'],
    ['a number for the list', 7, 'widgets'],
  ])('is a diagnostic for %s, never a crash', (_, widgets, path) => {
    for (const result of [validate(withWidgets(widgets)), repair(withWidgets(widgets))]) {
      expect(result.ok).toBe(false);
      expect(result.diagnostics.map((d) => d.path)).toContainEqual(expect.stringContaining(path));
    }
  });
});
