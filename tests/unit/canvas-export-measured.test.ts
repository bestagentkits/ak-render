/** A layer is measured once for a scene, however many boxes around it ask. */
import { describe, expect, it, vi } from 'vitest';
import { resolveScene } from '../../src/canvas/render/resolved.js';
import { sceneToSvg } from '../../src/canvas/render/scene-svg.js';
import { createFontRegistry, documentFonts } from '../../src/canvas/text/fonts.js';
import { nodeDecompressors } from '../../src/canvas/text/node-fonts.js';
import * as bounds from '../../src/canvas/vector/bounds-hit.js';
import { board } from './canvas-export-fixtures.js';

vi.mock('../../src/canvas/vector/bounds-hit.js', async (original) => {
  const real = await original<typeof bounds>();
  return { ...real, nodeOutline: vi.fn(real.nodeOutline) };
});

const DEPTH = 12;
const LEAVES = 30;

/** Shadowed boxes that do not clip, one inside another, the layers in the last. */
function nested(leafWidth: number) {
  const boxes = Array.from({ length: DEPTH }, (_, i) => ({
    id: `box${i}`,
    type: 'frame',
    x: 1,
    y: 1,
    // Each inside the one around it, so every box casts from what it holds.
    width: 150 - 2 * i,
    height: 100 - 2 * i,
    shadows: [{ x: 2, y: 2, blur: 0, color: '#000000' }],
    children:
      i + 1 < DEPTH ? [`box${i + 1}`] : Array.from({ length: LEAVES }, (_, k) => `leaf${k}`),
  }));
  const leaves = Array.from({ length: LEAVES }, (_, k) => ({
    id: `leaf${k}`,
    type: 'shape',
    shape: 'rectangle',
    x: k,
    y: k,
    width: leafWidth,
    height: 10,
    fills: [{ kind: 'solid', color: '#2563eb' }],
  }));
  return board([...boxes, ...leaves]);
}

const sceneOf = (document: ReturnType<typeof nested>) =>
  resolveScene(document, createFontRegistry(documentFonts(document, nodeDecompressors).faces));

/** How often an outline was asked for while the frame was drawn. */
function measurements(scene: ReturnType<typeof sceneOf>): { calls: number; markup: string } {
  const spy = vi.mocked(bounds.nodeOutline);
  spy.mockClear();
  const markup = sceneToSvg(scene, { frame: 'board' });
  return { calls: spy.mock.calls.length, markup };
}

describe('measuring what boxes hold', () => {
  it('does not grow with the number of boxes around a layer', () => {
    const scene = sceneOf(nested(20));
    // Each layer is measured once for the scene, and outlined once to be drawn.
    const layers = DEPTH + LEAVES + 1;
    const first = measurements(scene);
    expect(first.calls).toBeLessThanOrEqual(2 * layers);
    const again = measurements(scene);
    expect(again.calls).toBeLessThan(first.calls);
    expect(again.markup).toBe(first.markup);
  });

  it('measures anew after an edit', () => {
    const before = measurements(sceneOf(nested(20))).markup;
    const after = measurements(sceneOf(nested(400))).markup;
    expect(after).not.toBe(before);
  });
});
