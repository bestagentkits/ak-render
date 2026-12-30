import { describe, expect, it } from 'vitest';
import { frameCamera, placeObjects, scenePoster } from '../../src/blocks/three/scene-fallback.js';
import type { JsonValue } from '../../src/json.js';

const core = { id: 'core', label: 'Core', shape: 'icosahedron', size: 1.4, position: [0, 0.9, 0] };
const edge = { id: 'edge', label: 'Edge', shape: 'box', size: 0.7, position: [2, 0.4, 0] };
const plate = {
  id: 'base',
  label: 'Base plate',
  shape: 'plane',
  size: 6,
  rotation: [-90, 0, 0],
  tone: 'neutral',
};

function still(objects: Record<string, JsonValue>[], label = 'Scene'): string {
  const placed = placeObjects(objects);
  return scenePoster(placed, frameCamera(placed, undefined), label);
}

const count = (svg: string, pattern: RegExp): number => svg.match(pattern)?.length ?? 0;
const contacts = /fill="url\(#ak-3d-contact-[0-9a-z]+\)"/gu;

describe('scene still', () => {
  it('draws the authored base plate, ruled, without listing it as a part', () => {
    const svg = still([plate, core, edge]);
    expect(svg).toContain('<g class="ak-3d-floor">');
    expect(svg).toMatch(/fill="url\(#ak-3d-floor-[0-9a-z]+\)" stroke="currentColor"/u);
    expect(count(svg, /<polyline /gu)).toBe(8);
    expect(svg).not.toContain('>Base plate<');
    expect(count(svg, /class="ak-3d-mark"/gu)).toBe(2);
  });

  it('stands a scene without a plate on a soft disc, each object with its own shadow', () => {
    const svg = still([core, edge]);
    expect(svg).toMatch(/fill="url\(#ak-3d-floor-[0-9a-z]+\)"\/>/u);
    expect(svg).not.toContain('<polyline ');
    expect(count(svg, contacts)).toBe(2);
  });

  it('shades every primitive as a solid rather than a flat mark', () => {
    const shapes = ['box', 'sphere', 'cylinder', 'cone', 'torus', 'torus-knot', 'icosahedron'];
    const svg = still(
      shapes.map((shape, index) => ({ id: shape, label: shape, shape, position: [index, 0, 0] })),
    );
    for (const gradient of ['sheen', 'side', 'ball-light', 'ball-shade', 'contact', 'floor']) {
      expect(svg, gradient).toContain(`id="ak-3d-${gradient}-`);
    }
    expect(count(svg, contacts)).toBe(shapes.length);
    expect(svg).not.toMatch(/NaN|Infinity|undefined/u);
    // Theme coloured: the only literal colours are the white and black of light and shade.
    expect([...svg.matchAll(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/giu)].map((m) => m[0])).toSatisfy(
      (colours: string[]) => colours.every((c) => c === '#fff' || c === '#000'),
    );
    // Rounded coordinates keep the bytes the same on every platform.
    expect(svg).not.toMatch(/\d\.\d{3,}/u);
  });

  it('is deterministic and gives each scene its own gradient ids', () => {
    expect(still([plate, core, edge])).toBe(still([plate, core, edge]));
    const ids = (svg: string) => [...svg.matchAll(/ id="([^"]+)"/gu)].map((m) => m[1]);
    const first = ids(still([core], 'One'));
    const second = ids(still([edge], 'Two'));
    expect(first.length).toBeGreaterThan(0);
    expect(first.filter((id) => second.includes(id))).toEqual([]);
  });

  it('turns a rotated box, so it shows the faces the live scene would', () => {
    const turned = still([{ ...edge, rotation: [0, 45, 0] }]);
    expect(turned).not.toBe(still([edge]));
  });
});
