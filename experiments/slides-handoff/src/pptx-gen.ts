// Spike: the same ResolvedDeck through PptxGenJS, for comparison.
import PptxGenJS from 'pptxgenjs';
import { type ResolvedDeck, TEXT_INSET } from '../../../src/deck/index.ts';
import type { ImageData } from './pptx-native.ts';

const inch = (units: number) => units / 96;
const pt = (units: number) => units * 0.75;

export async function writeGenPptx(
  deck: ResolvedDeck,
  meta: { title: string },
  images: ReadonlyMap<string, ImageData>,
  options: { notes?: boolean } = {},
): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = meta.title;
  pptx.theme = { headFontFace: deck.theme.heading.family, bodyFontFace: deck.theme.body.family };
  const hex = (role: keyof ResolvedDeck['theme']['light']) => deck.theme.light[role].slice(1, 7);
  for (const slide of deck.slides) {
    const s = pptx.addSlide();
    s.background = { color: hex(slide.background) };
    s.hidden = slide.hidden;
    if (options.notes && slide.notes) s.addNotes(slide.notes);
    for (const o of slide.objects) {
      const box = { x: inch(o.frame.x), y: inch(o.frame.y), w: inch(o.frame.w), h: inch(o.frame.h), rotate: o.frame.rotation, objectName: o.id };
      const src = o.source;
      const textOptions = o.text && {
        fontSize: pt(o.text.fontSize), bold: o.text.weight === 700, color: hex(o.text.color),
        align: o.text.align, valign: o.text.valign, margin: pt(TEXT_INSET.x), fit: 'none' as const,
        fontFace: o.text.font.family, lineSpacing: pt(o.text.fontSize * o.text.lineHeight),
      };
      const runs = o.text?.paragraphs.flatMap((p) => {
        const spans = typeof p.text === 'string' ? [{ text: p.text, marks: [] as string[] }] : p.text;
        return spans.map((span, i) => ({
          text: span.text,
          options: {
            bold: o.text?.weight === 700 || span.marks?.includes('strong') === true,
            ...(p.level === undefined ? {} : { bullet: true, indentLevel: p.level }),
            breakLine: i === spans.length - 1,
          },
        }));
      });
      if (src.type === 'text' && runs) s.addText(runs, { ...box, ...textOptions });
      else if (src.type === 'shape') {
        const names = { rect: 'rect', 'round-rect': 'roundRect', ellipse: 'ellipse', triangle: 'triangle', line: 'line', arrow: 'rightArrow' } as const;
        const shape = names[src.shape] as PptxGenJS.SHAPE_NAME;
        const fill = src.fill ?? 'accent';
        const paint = { ...(fill === 'none' ? {} : { fill: { color: hex(fill) } }), ...(src.stroke && src.stroke !== 'none' ? { line: { color: hex(src.stroke), width: pt(src.strokeWidth ?? 2) } } : {}) };
        if (runs) s.addText(runs, { ...box, ...textOptions, ...paint, shape });
        else s.addShape(shape, { ...box, ...paint });
      } else if (src.type === 'image') {
        const image = images.get(src.src?.slice(6) ?? '');
        if (image) s.addImage({ ...box, data: `image/${image.ext};base64,${Buffer.from(image.bytes).toString('base64')}`, altText: src.alt ?? '', ...(src.fit === 'cover' ? { sizing: { type: 'cover', w: box.w, h: box.h } } : {}) });
      } else if (src.type === 'table' && o.table) {
        const rows = [src.columns, ...src.rows].map((row, r) => row.map((cell) => ({ text: String(cell), options: { bold: r === 0, color: hex(r === 0 ? 'accent-contrast' : 'text'), fill: { color: hex(r === 0 ? 'accent' : 'surface') } } })));
        s.addTable(rows, { x: box.x, y: box.y, w: box.w, colW: o.table.columnWidths.map(inch), rowH: o.table.rowHeights.map(inch), fontSize: pt(o.table.fontSize), fontFace: o.table.font.family, border: { pt: 0.75, color: hex('border') }, objectName: o.id });
      } else if (src.type === 'chart') {
        const types = { column: 'bar', bar: 'bar', line: 'line', area: 'area', pie: 'pie', doughnut: 'doughnut' } as const;
        s.addChart(types[src.chart] as PptxGenJS.CHART_NAME, src.series.map((x) => ({ name: x.name, labels: src.categories, values: x.values })), { ...box, barDir: src.chart === 'bar' ? 'bar' : 'col', showLegend: true, legendPos: 'b', chartColors: [hex('accent'), hex('info'), hex('success')], altText: src.alt ?? '' });
      }
    }
  }
  return (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;
}
