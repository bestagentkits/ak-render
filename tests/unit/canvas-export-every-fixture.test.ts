import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { prepareFrame } from '../../src/canvas/io/export-frame.js';
import { frameHtml } from '../../src/canvas/io/export-html.js';
import { reportFrame } from '../../src/canvas/io/export-judge.js';
import { frameSvg } from '../../src/canvas/io/export-svg.js';
import { designFromText } from '../../src/canvas/io/text-format.js';

const ROOT = fileURLToPath(new URL('../../fixtures/canvas/', import.meta.url));
/** Every design file among the canvas fixtures is meant to be exportable. */
const DESIGNS = readdirSync(ROOT, { recursive: true, encoding: 'utf8' }).filter((name) =>
  name.endsWith('.akdesign'),
);

describe('the design fixtures', () => {
  it('are found', () => {
    expect(DESIGNS.length).toBeGreaterThanOrEqual(2);
  });

  it.each(DESIGNS)('%s exports every frame in its own fonts', (name) => {
    const read = designFromText(readFileSync(join(ROOT, name), 'utf8'), 'json');
    if (!read.ok) throw new Error(JSON.stringify(read.diagnostics.slice(0, 3)));
    const frames = Object.entries(read.document.nodes).filter(
      ([, node]) => (node.type === 'artboard' || node.type === 'frame') && node.hidden !== true,
    );
    expect(frames.length).toBeGreaterThan(0);
    for (const [id] of frames) {
      const svg = prepareFrame(read.document, id, 'svg');
      expect(frameSvg(svg)).toMatch(/^<svg /);
      expect(frameHtml(prepareFrame(read.document, id, 'html'))).toContain('<!doctype html>');
      const { report } = reportFrame(svg, 'svg');
      const substituted = report.layers.filter((l) => l.reason?.includes('not in its font'));
      expect(substituted).toEqual([]);
    }
  });
});
