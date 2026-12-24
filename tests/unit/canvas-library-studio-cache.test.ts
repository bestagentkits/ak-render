/** The Studio keeps expanded instances for the design that is open, and no other. */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/canvas/studio/client/app.js';
import { type ExpansionCache, emptyDesign } from '../../src/design/index.js';
import { fromLibrary } from './canvas-library-export-fixtures.js';

const kept = (app: App) => (app as unknown as { expansions: ExpansionCache }).expansions.kept.size;

// Loading the design's fonts is the browser's part.
vi.stubGlobal(
  'FontFace',
  class {
    load() {
      return Promise.resolve(this);
    }
  },
);
vi.stubGlobal('document', { fonts: { add: () => {}, delete: () => {} } });
afterAll(() => vi.unstubAllGlobals());

describe('opening another design', () => {
  it('lets go of what was expanded for the last one', () => {
    const app = new App();
    app.load('first.akdesign', fromLibrary(), []);
    expect(kept(app)).toBeGreaterThan(0);
    app.load('new.akdesign', emptyDesign('other', 'Other'), []);
    expect(kept(app)).toBe(0);
  });
});
