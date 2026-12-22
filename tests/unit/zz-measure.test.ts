import { it } from 'vitest';
import { resolveDeck } from '../../src/deck/geometry.js';
import { colorDistance, rolesOn, seriesColors } from '../../src/deck/series-colors.js';
import { COLOR_ROLES, type ColorRole } from '../../src/deck/types.js';
import { presetNames } from '../../src/theme/presets.js';

it('measures', () => {
  const t0 = Date.now();
  for (const preset of presetNames()) {
    const theme = resolveDeck({ kind: 'deck', version: 1, meta: { title: 'T' }, theme: { preset }, slides: [{ layout: 'blank', objects: [] }] } as never).theme;
    for (const scheme of ['light', 'dark'] as const)
      for (const slide of COLOR_ROLES) {
        const set = seriesColors(rolesOn(theme[scheme] as unknown as Record<ColorRole, string>, slide));
        const c = set.colors;
        const bad: string[] = [];
        c.forEach((a, i) => c.forEach((b, j) => {
          if (j <= i) return;
          const d = colorDistance(a, b);
          if (d.full < 12 || d.blind < 8 || d.difference < 10) bad.push(`${i}-${j}:${d.full.toFixed(0)}/${d.blind.toFixed(0)}/${d.difference.toFixed(1)}`);
        }));
        if (bad.length) process.stdout.write(`${preset} ${scheme} ${slide} ${bad.join(' ')}\n`);
      }
  }
  process.stdout.write(`ms ${Date.now() - t0}\n`);
}, 600_000);
