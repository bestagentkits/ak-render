import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../../src/audit/color-contrast.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { PRESETS } from '../../src/theme/presets.js';

const kpi = (background: string, theme: string) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Figures' },
  theme,
  slides: [
    {
      id: 'a',
      layout: 'kpi',
      background,
      objects: [{ type: 'text', slot: 'metrics', text: '81%' }],
    },
  ],
});

/** The colour of the figure and of the slide behind it, theme colours resolved. */
function read(file: string): { figure: string; fill: string } {
  const slide = file.slice(file.indexOf('<p:sld '), file.indexOf('</p:sld>'));
  const hexOf = (xml: string): string => {
    const literal = /<a:srgbClr val="([0-9A-F]{6})"/u.exec(xml)?.[1];
    const named = /<a:schemeClr val="(\w+)"/u.exec(xml)?.[1] ?? '';
    const themed = new RegExp(`<a:${named}><a:srgbClr val="([0-9A-F]{6})"`, 'u').exec(file)?.[1];
    return `#${literal ?? themed ?? ''}`;
  };
  const run = slide.split('<a:r>').find((part) => part.includes('<a:t>81%</a:t>')) ?? '';
  return { figure: hexOf(run), fill: hexOf(/<p:bg>[\s\S]*?<\/p:bg>/u.exec(slide)?.[0] ?? '') };
}

describe('accent figures on inverted slides', () => {
  it.each(['text', 'accent', 'muted'])('read on a %s slide in every theme', (background) => {
    const weak: string[] = [];
    for (const theme of Object.keys(PRESETS)) {
      const xml = new TextDecoder().decode(
        exportDeckPptx(kpi(background, theme)).bytes as Uint8Array,
      );
      const { figure, fill } = read(xml);
      if (contrastRatio(figure, fill) < 4.5) weak.push(`${theme} ${figure} on ${fill}`);
    }
    expect(weak).toEqual([]);
  });
});
