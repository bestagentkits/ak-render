import { describe, expect, it } from 'vitest';
import { buildExportReport, checkExportReport, frameLayers } from '../../src/canvas/io/report.js';
import { resolveLayout } from '../../src/canvas/layout/resolve.js';
import { createFontRegistry } from '../../src/canvas/text/fonts.js';
import { createTextMeasurer } from '../../src/canvas/text/measure.js';
import { card } from './design-fixture.js';

const editable = () => ({ outcome: 'editable' as const });

function built() {
  const result = buildExportReport(card(), { format: 'svg', frameId: 'board', judge: editable });
  if (!result.ok) throw new Error(result.problems.join());
  return result.report;
}

describe('canvas export report', () => {
  it('names every layer of the frame once, inside instances too', () => {
    const report = built();
    expect(report.layers.map((layer) => layer.id)).toEqual([
      'board',
      'panel',
      'title',
      'mark',
      'photo',
      'use',
      'use/label',
      'chart',
    ]);
    expect(checkExportReport(card(), report)).toEqual([]);
  });

  it('omits hidden layers and what is inside them without asking', () => {
    const document = card();
    document.nodes.panel = { ...document.nodes.panel, hidden: true } as never;
    const asked: string[] = [];
    const result = buildExportReport(document, {
      format: 'svg',
      frameId: 'board',
      judge: (layer) => {
        asked.push(layer.id);
        return { outcome: 'editable' };
      },
    });
    expect(asked).toEqual(['board', 'use', 'use/label', 'chart']);
    expect(result.ok && result.report.layers.filter((l) => l.outcome === 'omitted')).toHaveLength(
      4,
    );
  });

  it('finds what is missing, doubled, unknown or unexplained', () => {
    const report = built();
    const [first, ...rest] = report.layers;
    const problems = checkExportReport(card(), {
      ...report,
      layers: [
        ...rest,
        rest[0] as never,
        { id: 'board2', outcome: 'editable' },
        { id: 'chart', outcome: 'rasterized' },
      ],
    }).join('\n');
    expect(problems).toContain(`"${first?.id}" is not reported`);
    expect(problems).toContain('"panel" is reported twice');
    expect(problems).toContain('"board2" is not a layer');
    expect(problems).toContain('"chart" is rasterized without a reason');
    const unexplained = buildExportReport(card(), {
      format: 'png',
      frameId: 'board',
      judge: () => ({ outcome: 'rasterized' }),
    });
    expect(unexplained.ok).toBe(false);
  });

  it('refuses a layer that is not a frame', () => {
    for (const id of ['title', 'nope', '__proto__']) expect(frameLayers(card(), id).ok).toBe(false);
  });

  it('uses the ids the resolved layout uses', () => {
    const document = card();
    const layout = resolveLayout(document, createTextMeasurer(document, createFontRegistry()));
    const frame = frameLayers(document, 'board');
    expect(frame.ok && frame.layers.every((layer) => layout.nodes.has(layer.id))).toBe(true);
  });
});
