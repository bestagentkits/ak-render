import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { edgeCase, edgeMap } from '../../experiments/canvas-codegen/fixture/edges.js';
import { propose } from '../../experiments/canvas-codegen/index.js';
import { parseDesign } from '../../src/design/index.js';

const read = (name: string) =>
  readFileSync(
    new URL(`../../experiments/canvas-codegen/fixture/${name}`, import.meta.url),
    'utf8',
  );
const source = read('journey.akdesign');
const mapping = read('system.json');
function accept(file = source, system = mapping) {
  const review = propose(file, system);
  const result = propose(file, system, review.report.review);
  if (result.status !== 'candidate') throw new Error('Expected a complete proposal');
  return result;
}

describe('reviewed Canvas framework handoff', () => {
  it('binds review to the exact input, map and output hashes without authorizing project writes', () => {
    const preview = propose(source, mapping);
    expect(preview.status).toBe('review');
    expect(preview).not.toHaveProperty('files');
    const digest = preview.report.review;
    for (const [file, system] of [
      [`${source} `, mapping],
      [source, `${mapping} `],
      [source, mapping.replace('muted', 'accent')],
    ])
      expect(() => propose(file as string, system as string, digest)).toThrow(
        'Review no longer matches',
      );
    const result = accept();
    expect(result).toEqual(accept());
    expect(result.report.hashes).toEqual(preview.report.hashes);
    expect(result.report.layers).toHaveLength(24);
    expect(result.report.omitted).toEqual([{ key: 'draft', reason: 'hidden', blocks: false }]);
    expect(result.report.layers.find((r) => r.key === 'headline')?.locks).toEqual(['content']);
    expect(result.report.layers.find((r) => r.key === 'dawn')?.binding).toEqual({
      use: 'Panel',
      variant: 'ink',
    });
    expect(result.report.layers.find((r) => r.key === 'noon/name')?.binding).toEqual({
      use: 'Heading',
      level: 2,
    });
    for (const file of Object.values(result.files)) {
      expect(file).not.toContain('HIDDEN_LOCAL_NOTE');
      expect(file).not.toContain('unused-private');
      expect(file).not.toContain('data-key=');
    }
    expect(result.files['canvas.css']).toContain('--ak-title-size:42');
    expect(result.files['canvas.css']).toContain('var(--ak-title-size)');
    expect(result.files['CanvasView.tsx']).toContain('level={1}');
    expect(result.files['CanvasView.vue']).toContain(':level="1"');
    expect(result.files['utilities.txt']).toContain('tw-flex-col');
  });
  it('maps each expanded ID independently of array order, text and active token mode', () => {
    const doc = JSON.parse(source);
    const old = accept();
    doc.mode = 'dark';
    doc.nodes.journey.children.reverse();
    doc.nodes.noon.overrides.description.text = 'Đổi lời hẹn sau chợ.';
    const changed = accept(JSON.stringify(doc));
    expect(changed.report.sourceRevision).not.toBe(old.report.sourceRevision);
    const selectors = (result: typeof old) =>
      Object.fromEntries(result.report.layers.map((layer) => [layer.key, layer.selector]));
    expect(selectors(changed)).toEqual(selectors(old));
    expect(changed.files['canvas.css']).toContain('--ak-paper:#10262a');
    expect(new Set(Object.values(selectors(old))).size).toBe(24);
    expect(changed.files['CanvasView.vue']).toContain('Đổi lời hẹn sau chợ.');
  });
  it('keeps template delimiters and Tailwind-like text literal', () => {
    const doc = JSON.parse(source);
    doc.nodes.dek.text = '{{ example }} <em> & "é" </template> bg-[red]';
    const result = accept(JSON.stringify(doc));
    for (const file of [result.files['CanvasView.tsx'], result.files['CanvasView.vue']]) {
      expect(file).not.toContain('<em>');
      expect(file).not.toContain('{{ example }}');
      expect(file).not.toContain('bg-[red]');
      expect(file).toContain('\\u003cem\\u003e');
    }
    expect(result.files['utilities.txt']).not.toContain('bg-');
  });
  it.each([
    { layers: { series: { use: 'script' } } },
    { layers: { series: { use: 'Label', tone: 'accent', onClick: 'open' } } },
    { layers: { headline: { use: 'Heading', level: 4 } } },
    { layers: { journey: { use: 'Heading', level: 1 } } },
    { layers: { draft: { use: 'p' } } },
    { layers: { missing: { use: 'span' } } },
    { layers: { dawn: { use: 'div' } } },
    { components: { removed: { use: 'Panel', variant: 'ink' } } },
    { module: './project' },
  ])('refuses unrecognized, stale or ambiguous bindings %#', (change) => {
    expect(() => propose(source, JSON.stringify({ ...JSON.parse(mapping), ...change }))).toThrow();
  });
  it('names unsupported visible layers and emits no partial files', () => {
    const doc = JSON.parse(source);
    doc.nodes.sun.shape = 'star';
    doc.nodes.rule = { id: 'rule', type: 'path', x: 0, y: 0, width: 100, height: 10, subpaths: [] };
    doc.nodes.dek.runs = [{ start: 0, end: 2, textStyle: { fontWeight: 600 } }];
    doc.nodes.lead.layout.wrap = true;
    doc.nodes.moment.shadows = [{ x: 1, y: 1, blur: 3, color: '#000000' }];
    const file = JSON.stringify(doc);
    expect(parseDesign(file).ok).toBe(true);
    const rejected = propose(file, mapping);
    expect(rejected.status).toBe('unsupported');
    expect(rejected).not.toHaveProperty('files');
    expect(propose(file, mapping, rejected.report.review)).not.toHaveProperty('files');
    const blocked = rejected.report.layers
      .filter((layer) => layer.unsupported.length)
      .map((layer) => layer.key);
    expect(blocked).toEqual(
      expect.arrayContaining(['sun', 'rule', 'dek', 'lead', 'dawn', 'noon', 'sunset']),
    );
  });
  it('refuses hidden ancestors and avoids collapsing a transparent spacer', () => {
    const doc = JSON.parse(source);
    doc.nodes.journey.hidden = true;
    const map = { ...JSON.parse(mapping), frame: 'lead', layers: {}, components: {} };
    expect(() => propose(JSON.stringify(doc), JSON.stringify(map))).toThrow('hidden');
    delete doc.nodes.journey.hidden;
    doc.nodes.rule.opacity = 0;
    const result = propose(JSON.stringify(doc), mapping);
    expect(result.status).toBe('unsupported');
    expect(result.report.omitted).toContainEqual({
      key: 'rule',
      reason: 'fully transparent',
      blocks: true,
    });
  });
});

describe('typography and publication viewport', () => {
  it.each([true, false])('preserves the styled line after blank lines, literal=%s', (literal) => {
    const result = accept(edgeCase(literal), edgeMap);
    const css = result.files['canvas.css'];
    expect(css).toContain(literal ? 'font-size:42px' : 'var(--ak-title-size)');
    expect(css).toContain(literal ? 'color:#123456' : 'color:var(--ak-ink)');
    expect(css).toContain('font-weight:700');
    expect(css).toContain('::after');
    expect(result.report.layers.find((l) => l.key === 'title')?.warnings).toContain(
      'Partially clipped by the publication viewport',
    );
    for (const file of [result.files['CanvasView.tsx'], result.files['CanvasView.vue']]) {
      expect(file).toContain('tw-overflow-hidden');
      expect(file).toContain('Tuổi thơ');
    }
  });
  it.each(['', '\n', '\n\n', '   '])(
    'reports the absence of a readable fragment for %j',
    (text) => {
      const doc = JSON.parse(edgeCase(false));
      doc.nodes.title.text = text;
      const result = propose(JSON.stringify(doc), edgeMap);
      expect(result.status).toBe('unsupported');
      expect(result.report.layers.find((l) => l.key === 'title')?.unsupported).toContain(
        'No visible text fragment to style',
      );
      expect(result).not.toHaveProperty('files');
    },
  );
  it.each([
    [300, 10],
    [200, 10],
    [-100, 10],
    [-200, 10],
    [0, 80],
    [0, -60],
  ])('withholds a wholly excluded layer at %i,%i', (x, y) => {
    const doc = JSON.parse(edgeCase(true));
    Object.assign(doc.nodes.title, {
      x,
      y,
      width: 100,
      height: 60,
      layoutItem: { height: 'fixed' },
      text: 'Private',
      textStyle: { fontSize: 14 },
    });
    const result = propose(JSON.stringify(doc), edgeMap);
    expect(result.status).toBe('unsupported');
    expect(result.report.layers.find((l) => l.key === 'title')?.unsupported).toContain(
      'Outside the publication viewport',
    );
    expect(result).not.toHaveProperty('files');
    expect(JSON.stringify(result)).not.toContain('Private');
  });

  it('excludes content outside a selected frame under a rotated ancestor', () => {
    const doc = JSON.parse(edgeCase(false));
    doc.children = ['outer'];
    doc.nodes.outer = {
      id: 'outer',
      type: 'frame',
      x: 160,
      y: 40,
      width: 300,
      height: 300,
      rotation: 45,
      children: ['root'],
    };
    expect(propose(JSON.stringify(doc), edgeMap).status).toBe('review');
    Object.assign(doc.nodes.title, {
      x: 240,
      y: 10,
      width: 100,
      height: 36,
      text: 'PRIVATE',
      layoutItem: { height: 'fixed' },
      textStyle: { fontSize: 14 },
    });
    const result = propose(JSON.stringify(doc), edgeMap);
    expect(result.status).toBe('unsupported');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(result.report.layers.at(-1)?.unsupported).toContain('Outside the publication viewport');
  });

  it('intersects nested clip windows in each parent’s own coordinates', () => {
    const doc = JSON.parse(edgeCase(true));
    doc.nodes.root.children = ['inner'];
    doc.nodes.inner = {
      id: 'inner',
      type: 'frame',
      x: 65,
      y: 5,
      width: 80,
      height: 50,
      clip: true,
      children: ['title'],
    };
    expect(propose(JSON.stringify(doc), edgeMap).status).toBe('review');
    doc.nodes.title.x = 80;
    expect(propose(JSON.stringify(doc), edgeMap).status).toBe('unsupported');
    doc.nodes.inner.clip = false;
    expect(propose(JSON.stringify(doc), edgeMap).status).toBe('review');
    doc.nodes.title.x = 135;
    expect(propose(JSON.stringify(doc), edgeMap).status).toBe('unsupported');
  });

  it.each([{ rotation: 45 }, { flipX: true }, { flipY: true }])(
    'blocks a transformed child %#',
    (transform) => {
      const doc = JSON.parse(edgeCase(false));
      Object.assign(doc.nodes.title, transform);
      const result = propose(JSON.stringify(doc), edgeMap);
      expect(result.status).toBe('unsupported');
      expect(result).not.toHaveProperty('files');
    },
  );
});
