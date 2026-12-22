import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { explainOverride, resolveLayout } from '../../src/canvas/layout/index.js';
import { validateDesign } from '../../src/design/validate.js';
import { fakeMeasure } from './canvas-layout-support.js';

const folder = new URL('../../fixtures/canvas/layout/', import.meta.url);

describe('layout goldens', () => {
  for (const file of readdirSync(folder).filter((f) => f.endsWith('.json'))) {
    it(file, () => {
      const fixture = JSON.parse(readFileSync(new URL(file, folder), 'utf8'));
      expect(validateDesign(fixture.design)).toEqual([]);
      const before = JSON.stringify(fixture.design);
      const layout = resolveLayout(fixture.design, fakeMeasure);
      const boxes = Object.fromEntries(
        [...layout.nodes.values()].map((n) => [n.key, [n.x, n.y, n.width, n.height]]),
      );
      expect(boxes).toEqual(fixture.boxes);
      expect(
        layout.diagnostics.map((d) =>
          [d.code, d.nodeId, d.otherId, d.axis, d.applied].filter(Boolean).join(' '),
        ),
      ).toEqual(fixture.diagnostics);
      // Authored values are never overwritten, and the result is repeatable.
      expect(JSON.stringify(fixture.design)).toBe(before);
      expect([...resolveLayout(fixture.design, fakeMeasure).nodes]).toEqual([...layout.nodes]);
    });
  }
});

describe('overrides', () => {
  it('say what replaced the stored value and why', () => {
    const fixture = JSON.parse(readFileSync(new URL('translated-text.json', folder), 'utf8'));
    const overrides = resolveLayout(fixture.design, fakeMeasure).nodes.get('vi')?.overrides ?? [];
    expect(overrides.map(explainOverride)).toEqual(['width is 97, not 52: it hugs its content']);
  });
});
