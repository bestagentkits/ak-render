import { describe, expect, it } from 'vitest';
import { localizeThreeRuntime } from '../../src/blocks/three/runtime-marks.js';
import { THREE_RUNTIME } from '../../src/blocks/three/three-runtime.generated.js';
import { citeAgrees } from '../../src/data/kpi-cite.js';
import { numberMarks } from '../../src/data/number-marks.js';
import { compile } from '../../src/index.js';

const words = (html: string) =>
  html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*>/g, ' ');

const write = (lang: string) => {
  const marks = numberMarks(lang);
  return `1${marks.group}480${marks.decimal}5`;
};

describe('Spanish regions', () => {
  // The separators CLDR gives each Latin American Spanish region.
  it.each([
    ['1,480.5', '419 BR BZ CU DO GT HN MX NI PA PE PR SV US'],
    ['1.480,5', 'AR BO CL CO EC PY UY VE'],
    ['1\u00a0480,5', 'CR'],
  ])('write %s', (figure, regions) => {
    for (const region of regions.split(' ')) {
      expect(write(`es-${region}`), region).toBe(figure);
    }
  });
});

describe('an authored figure that reads two ways', () => {
  const vi = numberMarks('vi');
  it('is taken the way the page language reads it', () => {
    expect(citeAgrees('1.480', 1480, { marks: vi })).toBe(true);
    expect(citeAgrees('1.480', 1.48, { marks: vi })).toBe(false);
    expect(citeAgrees('1,480', 1.48, { marks: vi })).toBe(true);
    expect(citeAgrees('1,480', 1480, { marks: vi })).toBe(false);
  });
  it('still accepts an English spelling that reads one way', () => {
    expect(citeAgrees('1.48', 1.48, { marks: vi })).toBe(true);
    // A thousand times too large or too small is never a match.
    const fr = numberMarks('fr');
    expect(citeAgrees('1 000 000 €', 1_000_000, { marks: fr })).toBe(true);
    expect(citeAgrees('1 000 000 €', 1000, { marks: fr })).toBe(false);
    expect(citeAgrees('1.480', 1.48, {})).toBe(true);
  });
});

const relief = { features: [{ kind: 'peak', at: [0.5, 0.5] }], range: [0, 9.5] };
const terrain = {
  type: 'terrain-3d',
  summary: 'Ground',
  relief,
  width: 100,
  exaggeration: 1.5,
  annotations: [{ id: 'top', label: 'Top', at: [0.5, 0.5] }],
};
const shader = { type: 'shader-3d', summary: 'Waves', controls: ['speed'], speed: 1.5 };
const nodeList = Array.from({ length: 1100 }, (_, i) => `n${i}`).join('\n');
const network = { type: 'network-3d', summary: 'Graph', nodeList };

describe('figures in the other 3D blocks', () => {
  const render = (locale: string, block: Record<string, unknown>) =>
    words(compile({ akRender: '1', meta: { title: 'T', locale }, blocks: [block] }).html);

  it('writes terrain elevations and scale with the page marks', () => {
    const text = render('vi', terrain);
    expect(text).toContain('tỷ lệ chiều đứng ×1,5');
    expect(text).not.toMatch(/\d\.\d+ m/u);
    expect(text).toMatch(/\d,\d+ m/u);
    expect(render('en', terrain)).toContain('vertical scale ×1.5');
  });

  it('writes a shader slider readout with the page marks', () => {
    expect(render('vi', shader)).toContain(' 1,5 ');
    expect(render('en', shader)).toContain(' 1.5 ');
  });

  it('groups the folded row count with the page marks', () => {
    expect(render('vi', network)).toContain('Hiện thêm 1.080 dòng');
    expect(render('en', network)).toContain('Show 1,080 more rows');
  });

  it('groups the folded row count of a scatter table with the page marks', () => {
    const axis = Array.from({ length: 1100 }, (_, i) => i);
    const scatter = {
      type: 'scatter-3d',
      summary: 'Points',
      axes: { x: { label: 'A' }, y: { label: 'B' }, z: { label: 'C' } },
      data: { x: axis, y: axis, z: axis },
    };
    expect(render('vi', scatter)).toContain('Hiện thêm 1.080 dòng');
    expect(render('en', scatter)).toContain('Show 1,080 more rows');
  });

  it('rewrites the runtime readout and row count', () => {
    const marked = localizeThreeRuntime(THREE_RUNTIME, numberMarks('vi'));
    expect(marked).toMatch(/String\(Number\([\w$]+\.toFixed\(2\)\)\)\.replace\("\.",","\)/u);
    expect(marked).toMatch(/\.replace\(\/\\B\(\?=\(\\d\{3\}\)\+\(\?!\\d\)\)\/g,"\."\)/u);
  });
});
