/** A frame holding a library instance exports as it would had the layers been its own. */
import { describe, expect, it } from 'vitest';
import { prepareFrame } from '../../src/canvas/io/export-frame.js';
import { frameHtml } from '../../src/canvas/io/export-html.js';
import { reportFrame } from '../../src/canvas/io/export-judge.js';
import { frameSvg } from '../../src/canvas/io/export-svg.js';
import { fromLibrary, local } from './canvas-library-export-fixtures.js';

describe('exporting a frame with library content', () => {
  it('carries the fonts and pictures that came from the library', () => {
    const document = fromLibrary();
    expect(Object.keys(document.assets ?? {}).sort()).toEqual(['ui:face', 'ui:photo']);
    for (const made of [
      frameSvg(prepareFrame(document, 'board', 'svg')),
      frameHtml(prepareFrame(document, 'board', 'html')),
    ]) {
      expect(made).toMatch(/@font-face\{font-family:"Library Serif"/);
      expect(made).toContain('data:image/png;base64,');
      expect(made).toContain('>Summer offer<');
    }
  });

  it('draws them as the same layers of the design’s own', () => {
    for (const format of ['svg', 'html'] as const) {
      const make = format === 'svg' ? frameSvg : frameHtml;
      expect(make(prepareFrame(fromLibrary(), 'board', format))).toBe(
        make(prepareFrame(local(), 'board', format)),
      );
    }
    for (const format of ['svg', 'png', 'jpeg', 'pdf', 'html'] as const) {
      const frame = prepareFrame(fromLibrary(), 'board', format);
      expect(frame.warnings).toEqual([]);
      expect(reportFrame(frame, format)).toBeDefined();
    }
  });
});
