import { describe, expect, it } from 'vitest';
import { compile, validate } from '../../src/index.js';

const SIZED_CSS = '.ak-media :is(img,video)[width][height]{max-width:100%;height:auto}';

function imageSpec(size = ''): string {
  return `version: 1
meta:
  title: Media
blocks:
  - type: image
    id: shot
    src: assets/shot.png
    alt: A screenshot
${size}`;
}

function videoSpec(size = ''): string {
  return `version: 1
meta:
  title: Media
blocks:
  - type: video
    id: clip
    title: Clip
    src: assets/clip.mp4
${size}    fallback:
      description: A short clip.
`;
}

describe('declared media size', () => {
  it('emits width and height on an image and reserves its box with feature CSS', () => {
    const html = compile(imageSpec('    width: 1600\n    height: 900\n')).html;
    expect(html).toContain(
      '<img src="assets/shot.png" alt="A screenshot" width="1600" height="900" loading="lazy" decoding="async" />',
    );
    expect(html).toContain(SIZED_CSS);
  });

  it('emits width and height on a local video', () => {
    const html = compile(videoSpec('    width: 1280\n    height: 720\n')).html;
    expect(html).toContain('<video controls preload="metadata" width="1280" height="720">');
    expect(html).toContain(SIZED_CSS);
  });

  it('leaves an unsized image and video exactly as before, without the sheet', () => {
    const image = compile(imageSpec()).html;
    expect(image).toContain(
      '<img src="assets/shot.png" alt="A screenshot" loading="lazy" decoding="async" />',
    );
    expect(image).not.toContain(SIZED_CSS);
    const video = compile(videoSpec()).html;
    expect(video).toContain('<video controls preload="metadata"><source');
    expect(video).not.toContain(SIZED_CSS);
  });

  it('does not size a remote image that the page refuses to load', () => {
    const html = compile(`version: 1
meta:
  title: Media
blocks:
  - type: image
    src: https://cdn.example.test/shot.png
    alt: A screenshot
    width: 1600
    height: 900
`).html;
    expect(html).not.toContain('width="1600"');
    expect(html).toContain('Remote image not loaded');
  });

  it('refuses one dimension alone at the authored path', () => {
    const result = validate(imageSpec('    width: 1600\n'));
    expect(result.ok).toBe(false);
    const diagnostic = result.diagnostics.find((entry) => entry.severity === 'error');
    expect(diagnostic?.path).toBe('$.blocks[0].width');
    expect(diagnostic?.nodeId).toBe('shot');
    expect(diagnostic?.message).toContain('width needs height');

    const video = validate(videoSpec('    height: 720\n'));
    expect(video.ok).toBe(false);
    expect(video.diagnostics[0]?.path).toBe('$.blocks[0].height');
  });

  it.each([
    ['0', 'width'],
    ['16385', 'width'],
    ['12.5', 'width'],
    ['"wide"', 'width'],
  ])('refuses width %s at its path', (value, key) => {
    const result = validate(imageSpec(`    width: ${value}\n    height: 900\n`));
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((entry) => entry.path)).toContain(`$.blocks[0].${key}`);
  });

  it('accepts the bounds', () => {
    expect(validate(imageSpec('    width: 1\n    height: 16384\n')).ok).toBe(true);
  });
});
