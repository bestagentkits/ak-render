/** Which reason a refused library file gives, when more than one holds. */
import { describe, expect, it } from 'vitest';
import {
  type Library,
  type PlanOptions,
  pinCommand,
  planLibrary,
} from '../../src/canvas/library/index.js';
import type { Asset, DesignDocument, DesignNode } from '../../src/design/index.js';
import { sha256Bytes } from '../../src/spec/sha256.js';
import { box, library, page, run, source, take } from './canvas-library-fixture.js';

const code = (doc: DesignDocument, next: Library, options: PlanOptions = {}) =>
  planLibrary(doc, next, options).blocked?.code;
const pinned = (doc: DesignDocument) => {
  const pin = pinCommand(doc, 'ui', true);
  return run(doc, pin ? [pin] : []);
};
/** Release `release` of the button library without the card's title. */
const changed = (release: number) =>
  library(run(source(), [{ type: 'delete', id: 'title' }]), { release });
const updated = () => take(page(), library(source(), { release: 3 })).document as DesignDocument;

describe('a pinned library', () => {
  it('given the release it holds is told what the design holds under its ids', () => {
    const moved = run(page(), [
      { type: 'delete', id: 'ui:bg' },
      {
        type: 'insert',
        parent: 'board',
        nodes: [{ id: 'ui:bg', type: 'shape', ...box(), shape: 'rectangle' } as DesignNode],
      },
    ]);
    expect(code(pinned(moved), library(source()))).toBe('ID_TAKEN');
  });

  it('is told the file’s own reason where unpinning would not help', () => {
    const doc = pinned(updated());
    expect(code(doc, changed(3))).toBe('REPUBLISHED');
    expect(code(doc, changed(4), { rollback: true })).toBe('NOT_OLDER');
    const moved = pinned(take(updated(), changed(4)).document as DesignDocument);
    expect(code(moved, changed(3), { rollback: true })).toBe('NOT_PREVIOUS');
  });

  it('is told to unpin first where that is the step that helps', () => {
    const doc = pinned(updated());
    expect(code(doc, changed(4))).toBe('PINNED');
    expect(code(doc, changed(2))).toBe('PINNED');
    expect(code(doc, changed(2), { rollback: true })).toBe('PINNED');
  });
});

describe('a file that is refused whatever is made room for', () => {
  const face = (body: string): Asset => {
    const bytes = Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.from(body)]);
    return {
      mime: 'font/ttf',
      sha256: sha256Bytes(bytes),
      size: bytes.length,
      data: bytes.toString('base64'),
      family: 'Library Serif',
      weight: 400,
      fontStyle: 'normal',
    };
  };

  it('says so before a font is chosen', () => {
    const own = run(updated(), [{ type: 'setAsset', id: 'mine', asset: face('mine') }]);
    const next = library(
      run(source(), [
        { type: 'setAsset', id: 'face', asset: face('theirs') },
        { type: 'set', id: 'label', props: { textStyle: { fontFamily: 'Library Serif' } } },
      ]),
      { release: 3 },
    );
    expect(code(own, next)).toBe('REPUBLISHED');
  });

  it('says so before kept-aside overrides are dropped', () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({
      at: `gone-${i}`,
      override: { text: 'x' },
    }));
    const full = run(updated(), [{ type: 'set', id: 'hero', props: { orphaned: many } }]);
    expect(code(full, changed(4))).toBe('ORPHANS_FULL');
    expect(code(full, changed(3))).toBe('REPUBLISHED');
  });
});
