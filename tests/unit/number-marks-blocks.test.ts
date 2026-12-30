import { describe, expect, it } from 'vitest';
import { localizeThreeRuntime } from '../../src/blocks/three/runtime-marks.js';
import { THREE_RUNTIME } from '../../src/blocks/three/three-runtime.generated.js';
import { ENGLISH_MARKS, numberMarks } from '../../src/data/number-marks.js';
import { compile } from '../../src/index.js';

const blocks = [
  { type: 'progress', label: 'Done', value: 12.5, max: 20.5 },
  { type: 'slider', label: 'Rate', min: 0, max: 5, step: 0.5, value: 2.5 },
  {
    type: 'bars-3d',
    summary: 'Sales',
    categories: [{ id: 'q1', label: 'Q1' }],
    series: [{ id: 's', label: 'Sales' }],
    values: [[1480.25]],
  },
  {
    type: 'scatter-3d',
    summary: 'Points',
    axes: { x: { label: 'A' }, y: { label: 'B' }, z: { label: 'C' } },
    data: { x: [0.5, 3.5], y: [1.5, 4.5], z: [2.5, 5.5] },
  },
  {
    type: 'point-cloud-3d',
    summary: 'Cloud',
    axes: { x: { label: 'East' }, y: { label: 'North' }, z: { label: 'Height' } },
    data: { x: [0.5, 3.5], y: [1.5, 4.5], z: [2.5, 5.5] },
  },
  {
    type: 'globe-3d',
    summary: 'Places',
    markers: [{ id: 'hn', label: 'Hanoi', lat: 21.03, lon: 105.85, value: 1480.5 }],
  },
  { type: 'particles-3d', summary: 'Stars', preset: 'galaxy', count: 1500 },
];

/** The text a reader sees: no scripts, styles or attributes. */
const words = (html: string) =>
  html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*>/g, ' ');

const render = (locale: string) =>
  compile({ akRender: '1', meta: { title: 'Figures', locale }, blocks });

describe('figures in progress, sliders and 3D blocks', () => {
  it('follow the page language', () => {
    const result = render('vi');
    const text = words(result.html);
    for (const figure of [
      '12,5 of 20,5',
      ' 2,5 ',
      '1480,25',
      '0,5',
      '21,03° N',
      '105,85° E',
      '1.480,5',
      '1.500 particles',
    ]) {
      expect(text, figure).toContain(figure);
    }
    // No figure keeps an English decimal point.
    const footer = text.indexOf('Tạo bởi');
    expect(footer).toBeGreaterThan(0);
    const body = text.slice(0, footer);
    expect(body.match(/\d\.\d{1,2}(?!\d)/g)).toBeNull();
    const scenes = [...result.html.matchAll(/data-ak-scene="([^"]*)"/g)].map((m) => m[1]);
    expect(scenes.join('')).toContain('1480,25');
  });

  it('stay as they were in English', () => {
    const text = words(render('en').html);
    for (const figure of ['12.5 of 20.5', '1480.25', '21.03° N', '1,480.5', '1,500 particles']) {
      expect(text, figure).toContain(figure);
    }
  });
});

describe('the 3D runtime in another language', () => {
  it('is the shipped bundle in English', () => {
    expect(localizeThreeRuntime(THREE_RUNTIME, ENGLISH_MARKS)).toBe(THREE_RUNTIME);
    expect(render('en').html).toContain(THREE_RUNTIME);
  });

  // Each rewrite is matched in the bundle, so a rebuilt bundle cannot lose one unnoticed.
  it('rewrites every figure it writes', () => {
    const marked = localizeThreeRuntime(THREE_RUNTIME, numberMarks('vi'));
    const count = (text: string) => marked.split(text).length - 1;
    const swaps = count('.replace(/[,.]/g,(c)=>c===","?".":",")');
    expect(swaps).toBe(THREE_RUNTIME.split('.toLocaleString("en-US")').length - 1);
    expect(swaps).toBeGreaterThan(0);
    expect(count('.map((n)=>String(n).replace(".",","))')).toBe(1);
    expect(count('.split(",")[1]')).toBe(1);
    // The section height, and the latitude and longitude of the globe tag.
    expect(count('.replace(".",",")}')).toBe(3);
    expect(() => new Function(marked)).not.toThrow();
    expect(render('vi').html).toContain(marked);
  });
});
