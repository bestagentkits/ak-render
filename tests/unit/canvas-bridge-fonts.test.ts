/** Font rules keep the order a drawing gives them: a later rule wins a shared character. */
import { describe, expect, it } from 'vitest';
import { mergeFontFaces } from '../../src/canvas/bridge/font-faces.js';
import { canvasFontFaceCss } from '../../src/canvas/text/font-face.js';

const BUNDLED = `/* licence */\n${canvasFontFaceCss(['AK Geist'])}`;

const merge = (...drawings: string[]) => {
  const into = new Map<string, string>();
  for (const rules of drawings) mergeFontFaces(into, new Map([['AK Geist', rules]]));
  return into.get('AK Geist');
};

describe('font rules of the drawings on one page', () => {
  it('keep the order of a bundled family, for one drawing and several', () => {
    expect(merge(BUNDLED)).toBe(BUNDLED);
    expect(merge(BUNDLED, BUNDLED, BUNDLED)).toBe(BUNDLED);
  });

  it('keep the order of each drawing when they use different faces', () => {
    expect(merge('c', 'a\nc')).toBe('a\nc');
    expect(merge('a\nc', 'c')).toBe('a\nc');
    expect(merge('z\nb', 'z\ny\nb\nx')).toBe('z\ny\nb\nx');
  });
});
