import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { plain } from '../../src/canvas/studio/client/errors.js';
import { t } from '../../src/canvas/studio/client/i18n.js';
import { DESIGN_LIMITS } from '../../src/design/limits.js';
import { validateDesign } from '../../src/design/validate.js';

describe('canvas studio errors', () => {
  it('says in plain words that an edit would pass the value bound', () => {
    const found = validateDesign({ extra: new Array(DESIGN_LIMITS.values + 1).fill(0) });
    const bounds = found.find((one) => one.code === 'DESIGN_BOUNDS');
    expect(bounds).toBeDefined();
    const said = plain({ code: 'DESIGN_BOUNDS', detail: bounds?.message ?? '', file: 'a' });
    expect(said).toBe(t('errValues'));
  });
});

describe('canvas studio Vietnamese', () => {
  it('puts the tone mark on one vowel the same way everywhere', () => {
    const table = readFileSync('src/canvas/studio/client/i18n.ts', 'utf8').normalize('NFC');
    expect(table.match(/kho\u00e1|hu\u1ef7/giu)).toBeNull();
  });
});
