import { describe, expect, it } from 'vitest';
import { resolveDeck } from '../../src/deck/geometry.js';
import { contrast, inkOn, slideColors, slideSeries } from '../../src/deck/pptx/color.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import type { ColorRole } from '../../src/deck/types.js';
import { presetNames } from '../../src/theme/presets.js';

const deck = (theme: string, background = 'background') => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  theme: { preset: theme },
  slides: [{ id: 's', layout: 'blank', background, objects: [] }],
});

const BACKGROUNDS: ColorRole[] = ['background', 'accent', 'muted', 'text'];

describe('deck series colours', () => {
  it('gives every label on a fill 4.5:1, for every theme, scheme and background', () => {
    for (const theme of presetNames()) {
      const resolved = resolveDeck(deck(theme) as never).theme;
      for (const scheme of ['light', 'dark'] as const) {
        for (const background of BACKGROUNDS) {
          const { palette } = slideColors(background, resolved[scheme]);
          for (const fill of slideSeries(palette)) {
            const where = `${theme} ${scheme} ${background} ${fill}`;
            expect(contrast(inkOn(fill, palette), fill), where).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it('keeps the roles that share no accent slot as their own colour', () => {
    const shape = (color: string) => ({
      type: 'shape',
      shape: 'rect',
      fill: color,
      frame: { x: 0, y: 0, w: 100, h: 100 },
    });
    const input = deck('editorial');
    const roles = ['info', 'warning', 'border', 'success', 'danger'];
    (input.slides[0] as { objects: unknown[] }).objects = roles.map(shape);
    const result = exportDeckPptx(input);
    const text = new TextDecoder().decode(result.bytes as Uint8Array);
    for (const hex of ['1F4E79', '8A6100', 'E0D9C8']) {
      expect(text).toContain(`<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`);
    }
    expect(text).toContain('<a:schemeClr val="accent3"/>');
    expect(text).toContain('<a:schemeClr val="accent5"/>');
    expect(text).not.toContain('<a:schemeClr val="accent2"/>');
    expect(text).not.toContain('<a:schemeClr val="accent4"/>');
    expect(text).not.toContain('<a:schemeClr val="accent6"/>');
  });
});
