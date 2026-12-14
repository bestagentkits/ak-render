import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createModelResolver, describeGltf } from '../../src/assets/model-assets.js';
import { compile } from '../../src/render/render.js';

// The static plan draws what the live scene shows: a crate's lid as its own box
// on the base, and no floor slab where the runtime draws only shadows.
const fixtures = fileURLToPath(new URL('../../fixtures/3d/', import.meta.url));

function glbJson(path: string): Record<string, unknown> {
  const bytes = readFileSync(path);
  const length = bytes.readUInt32LE(12);
  return JSON.parse(bytes.subarray(20, 20 + length).toString('utf8'));
}

const poster = (html: string) => html.match(/<svg class="ak-3d-poster"[\s\S]*?<\/svg>/u)?.[0] ?? '';

describe('3d plan parts', () => {
  it('reads one box per mesh node of a small model', () => {
    const info = describeGltf(glbJson(join(fixtures, 'models/crate.glb')));
    expect(info.parts).toEqual([
      { min: [-0.8, -0.25, -0.8], max: [0.8, 0.25, 0.8] },
      { min: [-0.45, 0.25, -0.45], max: [0.45, 0.75, 0.45] },
    ]);
  });

  it('draws the crate lid as a second box', () => {
    const spec = readFileSync(join(fixtures, 'model-3d-crate.yaml'), 'utf8');
    const html = compile(spec, { modelResolver: createModelResolver(fixtures) }).html;
    // A box shows three faces to the camera; two boxes show six.
    expect(poster(html).match(/class="ak-3d-face"/gu)?.length).toBe(6);
  });

  it('leaves the neutral floor plane out of the scene plan', () => {
    const spec = readFileSync(join(fixtures, 'scene-3d-dense.yaml'), 'utf8');
    const svg = poster(compile(spec).html);
    expect(svg).not.toContain('>Floor<');
    expect(svg).toContain('>Node 1<');
  });
});
