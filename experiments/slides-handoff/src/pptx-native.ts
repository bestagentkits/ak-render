// Spike: narrow in-house PresentationML writer over ResolvedDeck.
import {
  type ResolvedDeck,
  type ResolvedObject,
  type ResolvedSlide,
  type ResolvedText,
  TEXT_INSET,
  toEmu,
} from '../../../src/deck/index.ts';
import type { ChartObject } from '../../../src/deck/types.ts';
import { zip, type ZipEntry } from './zip.ts';

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const OOXML = 'application/vnd.openxmlformats-officedocument';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export interface ImageData {
  bytes: Uint8Array;
  ext: string;
}

const esc = (s: string): string =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const SCHEME: Record<string, string> = {
  text: 'dk1', background: 'lt1', muted: 'dk2', surface: 'lt2', accent: 'accent1', info: 'accent2',
  success: 'accent3', warning: 'accent4', danger: 'accent5', border: 'accent6', 'accent-contrast': 'lt1',
};
const color = (role: string): string => `<a:solidFill><a:schemeClr val="${SCHEME[role]}"/></a:solidFill>`;

const rels = (list: [type: string, target: string][]): string =>
  `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
    .map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${target}"/>`)
    .join('')}</Relationships>`;

const xfrm = (o: ResolvedObject, tag = 'a:xfrm'): string => {
  const f = o.frame;
  const rot = f.rotation === 0 ? '' : ` rot="${Math.round(f.rotation * 60000)}"`;
  return `<${tag}${rot}><a:off x="${toEmu(f.x)}" y="${toEmu(f.y)}"/><a:ext cx="${toEmu(f.w)}" cy="${toEmu(f.h)}"/></${tag}>`;
};

const centipoints = (units: number): number => Math.round(units * 75);

function runs(value: unknown, size: number, bold: boolean, fill: string, lang: string): string {
  const spans = typeof value === 'string' ? [{ text: value }] : (value as { text: string; marks?: string[] }[]);
  return spans
    .map((span: { text: string; marks?: string[] }) => {
      const b = bold || span.marks?.includes('strong') ? ' b="1"' : ' b="0"';
      const i = span.marks?.includes('em') ? ' i="1"' : '';
      const mono = span.marks?.includes('code') ? '<a:latin typeface="JetBrains Mono"/>' : '';
      return `<a:r><a:rPr lang="${lang}" sz="${centipoints(size)}"${b}${i} dirty="0">${fill}${mono}</a:rPr><a:t>${esc(span.text)}</a:t></a:r>`;
    })
    .join('');
}

function body(text: ResolvedText, lang: string, tag = 'p:txBody'): string {
  const anchor = { top: 't', middle: 'ctr', bottom: 'b' }[text.valign];
  const algn = { left: 'l', center: 'ctr', right: 'r' }[text.align];
  const font = text.paragraphs.length && text.font ? (text.fontSize >= 32 ? '+mj-lt' : '+mn-lt') : '+mn-lt';
  const paragraphs = text.paragraphs
    .map((p, i) => {
      const list = p.level !== undefined;
      const indent = list ? toEmu(1.2 * text.fontSize) : 0;
      const marL = list ? ` marL="${indent * ((p.level as number) + 1)}" indent="-${indent}"` : '';
      const before = list && i > 0 ? `<a:spcBef><a:spcPts val="${centipoints(text.fontSize * 0.4)}"/></a:spcBef>` : '';
      const bullet = list ? '<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>' : '<a:buNone/>';
      const fill = `${color(text.color)}<a:latin typeface="${font}"/>`;
      return `<a:p><a:pPr algn="${algn}"${marL}><a:lnSpc><a:spcPts val="${centipoints(text.fontSize * text.lineHeight)}"/></a:lnSpc>${before}${bullet}</a:pPr>${runs(p.text, text.fontSize, text.weight === 700, fill, lang)}</a:p>`;
    })
    .join('');
  return `<${tag}><a:bodyPr wrap="square" lIns="${toEmu(TEXT_INSET.x)}" rIns="${toEmu(TEXT_INSET.x)}" tIns="${toEmu(TEXT_INSET.y)}" bIns="${toEmu(TEXT_INSET.y)}" anchor="${anchor}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraphs}</${tag}>`;
}

const PRESET: Record<string, string> = { rect: 'rect', 'round-rect': 'roundRect', ellipse: 'ellipse', triangle: 'triangle', line: 'line', arrow: 'rightArrow' };

const nv = (id: number, o: ResolvedObject, alt: string | undefined): string =>
  `<p:cNvPr id="${id}" name="${esc(o.id)}"${alt === undefined ? '' : ` descr="${esc(alt)}"`}/>`;

function shape(o: ResolvedObject, id: number, lang: string): string {
  const s = o.source;
  const title = o.slot === 'title' && s.type === 'text';
  const geometry = s.type === 'shape' ? PRESET[s.shape] : 'rect';
  let paint = '<a:noFill/>';
  if (s.type === 'shape') {
    const fill = s.fill ?? 'accent';
    const stroke = s.stroke ?? (s.shape === 'line' ? 'accent' : 'none');
    paint = (fill === 'none' || s.shape === 'line' ? '<a:noFill/>' : color(fill)) +
      (stroke === 'none' ? '<a:ln><a:noFill/></a:ln>' : `<a:ln w="${toEmu(s.strokeWidth ?? 2)}">${color(stroke)}</a:ln>`);
  }
  const txBox = s.type === 'text' && !title ? ' txBox="1"' : '';
  return `<p:sp><p:nvSpPr>${nv(id, o, s.type === 'shape' ? s.alt : undefined)}<p:cNvSpPr${txBox}/><p:nvPr>${title ? '<p:ph type="title"/>' : ''}</p:nvPr></p:nvSpPr><p:spPr>${xfrm(o)}<a:prstGeom prst="${geometry}"><a:avLst/></a:prstGeom>${paint}</p:spPr>${o.text ? body(o.text, lang) : ''}</p:sp>`;
}

/** `cover` crops the source instead of distorting it. */
function crop(o: ResolvedObject, image: ImageData): string {
  if (o.source.type !== 'image' || o.source.fit !== 'cover' || image.ext !== 'png') return '';
  const view = Buffer.from(image.bytes);
  const ratio = view.readUInt32BE(16) / view.readUInt32BE(20);
  const box = o.frame.w / o.frame.h;
  if (ratio > box) {
    const side = Math.round((1 - box / ratio) * 50000);
    return `<a:srcRect l="${side}" r="${side}"/>`;
  }
  const side = Math.round((1 - ratio / box) * 50000);
  return `<a:srcRect t="${side}" b="${side}"/>`;
}

function picture(o: ResolvedObject, id: number, rId: string, image: ImageData): string {
  const alt = o.source.type === 'image' ? o.source.alt : undefined;
  return `<p:pic><p:nvPicPr>${nv(id, o, alt)}<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}"/>${crop(o, image)}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(o)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

function table(o: ResolvedObject, id: number, lang: string): string {
  if (o.source.type !== 'table' || !o.table) return '';
  const t = o.table;
  const rows = [o.source.columns, ...o.source.rows]
    .map((row, r) => {
      const cells = row
        .map((cell) => {
          const fill = r === 0 ? color('accent') : color('surface');
          const text = color(r === 0 ? 'accent-contrast' : 'text');
          const line = `<a:solidFill><a:schemeClr val="accent6"/></a:solidFill>`;
          const borders = ['lnL', 'lnR', 'lnT', 'lnB'].map((k) => `<a:${k} w="9525">${line}</a:${k}>`).join('');
          const margin = toEmu(8);
          return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${runs(String(cell), t.fontSize, r === 0, `${text}<a:latin typeface="+mn-lt"/>`, lang)}</a:p></a:txBody><a:tcPr marL="${margin}" marR="${margin}" marT="${margin}" marB="${margin}">${borders}${fill}</a:tcPr></a:tc>`;
        })
        .join('');
      return `<a:tr h="${toEmu(t.rowHeights[r] as number)}">${cells}</a:tr>`;
    })
    .join('');
  return `<p:graphicFrame><p:nvGraphicFramePr>${nv(id, o, o.source.alt)}<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(o, 'p:xfrm')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${t.columnWidths.map((w) => `<a:gridCol w="${toEmu(w)}"/>`).join('')}</a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

const column = (i: number): string => String.fromCharCode(65 + i);

/** The chart's editable workbook: categories in A, one series per column. */
function workbook(c: ChartObject): Buffer {
  const text = (ref: string, v: string) => `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
  const rows = [
    `<row r="1">${c.series.map((s, i) => text(`${column(i + 1)}1`, s.name)).join('')}</row>`,
    ...c.categories.map((name, r) => `<row r="${r + 2}">${text(`A${r + 2}`, name)}${c.series.map((s, i) => `<c r="${column(i + 1)}${r + 2}"><v>${s.values[r]}</v></c>`).join('')}</row>`),
  ].join('');
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  return zip([
    ['[Content_Types].xml', `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${OOXML}.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${OOXML}.spreadsheetml.worksheet+xml"/></Types>`],
    ['_rels/.rels', rels([['officeDocument', 'xl/workbook.xml']])],
    ['xl/workbook.xml', `${DECL}<workbook xmlns="${main}" xmlns:r="${REL}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', rels([['worksheet', 'worksheets/sheet1.xml']])],
    ['xl/worksheets/sheet1.xml', `${DECL}<worksheet xmlns="${main}"><sheetData>${rows}</sheetData></worksheet>`],
  ]);
}

function chartPart(c: ChartObject, lang: string): string {
  const n = c.categories.length;
  const pie = c.chart === 'pie' || c.chart === 'doughnut';
  const cache = (tag: string, ref: string, values: (string | number)[]) =>
    `<c:${tag}><c:${tag === 'val' ? 'numRef' : 'strRef'}><c:f>Sheet1!${ref}</c:f><c:${tag === 'val' ? 'numCache' : 'strCache'}>${tag === 'val' ? '<c:formatCode>General</c:formatCode>' : ''}<c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(String(v))}</c:v></c:pt>`).join('')}</c:${tag === 'val' ? 'numCache' : 'strCache'}></c:${tag === 'val' ? 'numRef' : 'strRef'}></c:${tag}>`;
  const series = c.series
    .map((s, i) => {
      const col = column(i + 1);
      const fill = `<c:spPr>${color(['accent', 'info', 'success', 'warning', 'danger', 'muted'][i % 6] as string)}${c.chart === 'line' ? `<a:ln w="38100">${color(['accent', 'info', 'success', 'warning', 'danger', 'muted'][i % 6] as string)}</a:ln>` : ''}</c:spPr>`;
      return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${cache('tx', `$${col}$1`, [s.name])}${pie ? '' : fill}${cache('cat', `$A$2:$A$${n + 1}`, c.categories)}${cache('val', `$${col}$2:$${col}$${n + 1}`, s.values)}</c:ser>`;
    })
    .join('');
  const ax = '<c:axId val="1"/><c:axId val="2"/>';
  const plot = {
    column: `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}${ax}</c:barChart>`,
    bar: `<c:barChart><c:barDir val="bar"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}${ax}</c:barChart>`,
    line: `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>${ax}</c:lineChart>`,
    area: `<c:areaChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}${ax}</c:areaChart>`,
    pie: `<c:pieChart><c:varyColors val="1"/>${series}</c:pieChart>`,
    doughnut: `<c:doughnutChart><c:varyColors val="1"/>${series}<c:holeSize val="55"/></c:doughnutChart>`,
  }[c.chart];
  const axis = (kind: 'catAx' | 'valAx', id: number, cross: number, pos: string) =>
    `<c:${kind}><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${pos}"/>${kind === 'valAx' ? '<c:majorGridlines/><c:numFmt formatCode="General" sourceLinked="1"/>' : ''}<c:crossAx val="${cross}"/></c:${kind}>`;
  const axes = pie ? '' : axis('catAx', 1, 2, c.chart === 'bar' ? 'l' : 'b') + axis('valAx', 2, 1, c.chart === 'bar' ? 'b' : 'l');
  return `${DECL}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ${NS}><c:roundedCorners val="0"/><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>${plot}${axes}</c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1400">${color('text')}<a:latin typeface="+mn-lt"/></a:defRPr></a:pPr><a:endParaRPr lang="${lang}"/></a:p></c:txPr><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
}

const tree = (content: string): string =>
  `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${content}</p:spTree></p:cSld>`;

function themeXml(deck: ResolvedDeck): string {
  const c = deck.theme.light;
  const clr = (tag: string, hex: string) => `<a:${tag}><a:srgbClr val="${hex.slice(1, 7).toUpperCase()}"/></a:${tag}>`;
  const font = (tag: string, face: string) => `<a:${tag}><a:latin typeface="${esc(face)}"/><a:ea typeface=""/><a:cs typeface=""/></a:${tag}>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const three = (x: string) => x.repeat(3);
  return `${DECL}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${esc(deck.theme.name)}"><a:themeElements><a:clrScheme name="deck">${clr('dk1', c.text)}${clr('lt1', c.background)}${clr('dk2', c.muted)}${clr('lt2', c.surface)}${clr('accent1', c.accent)}${clr('accent2', c.info)}${clr('accent3', c.success)}${clr('accent4', c.warning)}${clr('accent5', c.danger)}${clr('accent6', c.border)}${clr('hlink', c.accent)}${clr('folHlink', c.accent)}</a:clrScheme><a:fontScheme name="deck">${font('majorFont', deck.theme.heading.family)}${font('minorFont', deck.theme.body.family)}</a:fontScheme><a:fmtScheme name="deck"><a:fillStyleLst>${three(fill)}</a:fillStyleLst><a:lnStyleLst>${three(`<a:ln w="9525">${fill}</a:ln>`)}</a:lnStyleLst><a:effectStyleLst>${three('<a:effectStyle><a:effectLst/></a:effectStyle>')}</a:effectStyleLst><a:bgFillStyleLst>${three(fill)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

const CLRMAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';
const ph = (id: number, type: string, x: number, y: number, w: number, h: number, idx?: number) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${type}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${type}"${idx ? ` idx="${idx}"` : ''}/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${toEmu(x)}" y="${toEmu(y)}"/><a:ext cx="${toEmu(w)}" cy="${toEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>`;

/** Notes are included only when asked: they are private by default. */
export function writeNativePptx(
  deck: ResolvedDeck,
  meta: { title: string; lang?: string; author?: string },
  images: ReadonlyMap<string, ImageData>,
  options: { notes?: boolean } = {},
): Buffer {
  const lang = meta.lang === 'vi' ? 'vi-VN' : (meta.lang ?? 'en-US');
  const entries: ZipEntry[] = [];
  const overrides: [string, string][] = [];
  const add = (name: string, xml: string, type?: string) => {
    entries.push([name, xml]);
    if (type) overrides.push([`/${name}`, type]);
  };
  let chartNo = 0;
  const media = new Map<string, string>();
  const slides = deck.slides;
  const withNotes = options.notes === true && slides.some((s) => s.notes);

  slides.forEach((slide: ResolvedSlide, i) => {
    const relList: [string, string][] = [['slideLayout', '../slideLayouts/slideLayout1.xml']];
    const rel = (type: string, target: string) => `rId${relList.push([type, target])}`;
    let nextId = 2;
    const content = slide.objects
      .map((o) => {
        const id = nextId++;
        const s = o.source;
        if (s.type === 'image') {
          const assetId = s.src?.slice('asset:'.length) ?? '';
          const image = images.get(assetId);
          if (!image) return '';
          if (!media.has(assetId)) {
            const name = `image${media.size + 1}.${image.ext}`;
            media.set(assetId, name);
            entries.push([`ppt/media/${name}`, image.bytes]);
          }
          return picture(o, id, rel('image', `../media/${media.get(assetId)}`), image);
        }
        if (s.type === 'table') return table(o, id, lang);
        if (s.type === 'chart') {
          const n = ++chartNo;
          add(`ppt/charts/chart${n}.xml`, chartPart(s, lang), `${OOXML}.drawingml.chart+xml`);
          add(`ppt/charts/_rels/chart${n}.xml.rels`, rels([['package', `../embeddings/workbook${n}.xlsx`]]));
          entries.push([`ppt/embeddings/workbook${n}.xlsx`, workbook(s)]);
          return `<p:graphicFrame><p:nvGraphicFramePr>${nv(id, o, s.alt)}<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(o, 'p:xfrm')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rel('chart', `../charts/chart${n}.xml`)}"/></a:graphicData></a:graphic></p:graphicFrame>`;
        }
        if (s.type === 'block') return ''; // reported as unsupported by the caller
        return shape(o, id, lang);
      })
      .join('');
    if (withNotes && slide.notes) {
      rel('notesSlide', `../notesSlides/notesSlide${i + 1}.xml`);
      const noteParagraphs = slide.notes.split('\n').map((l) => `<a:p><a:r><a:rPr lang="${lang}"/><a:t>${esc(l)}</a:t></a:r></a:p>`).join('');
      add(`ppt/notesSlides/notesSlide${i + 1}.xml`, `${DECL}<p:notes ${NS}>${tree(`<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${noteParagraphs}</p:txBody></p:sp>`)}</p:notes>`, `${OOXML}.presentationml.notesSlide+xml`);
      add(`ppt/notesSlides/_rels/notesSlide${i + 1}.xml.rels`, rels([['notesMaster', '../notesMasters/notesMaster1.xml'], ['slide', `../slides/slide${i + 1}.xml`]]));
    }
    const bg = `<p:bg><p:bgPr>${color(slide.background)}<a:effectLst/></p:bgPr></p:bg>`;
    add(`ppt/slides/slide${i + 1}.xml`, `${DECL}<p:sld ${NS}${slide.hidden ? ' show="0"' : ''}>${tree(content).replace('<p:cSld>', `<p:cSld>${bg}`)}</p:sld>`, `${OOXML}.presentationml.slide+xml`);
    add(`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels(relList));
  });

  add('ppt/slideMasters/slideMaster1.xml', `${DECL}<p:sldMaster ${NS}>${tree(ph(2, 'title', 80, 56, 1120, 112) + ph(3, 'body', 80, 200, 1120, 456, 1))}<p:clrMap ${CLRMAP}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`, `${OOXML}.presentationml.slideMaster+xml`);
  add('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['slideLayout', '../slideLayouts/slideLayout1.xml'], ['theme', '../theme/theme1.xml']]));
  add('ppt/slideLayouts/slideLayout1.xml', `${DECL}<p:sldLayout ${NS} type="titleOnly">${tree(ph(2, 'title', 80, 56, 1120, 112))}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`, `${OOXML}.presentationml.slideLayout+xml`);
  add('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['slideMaster', '../slideMasters/slideMaster1.xml']]));
  add('ppt/theme/theme1.xml', themeXml(deck), `${OOXML}.theme+xml`);
  if (withNotes) {
    add('ppt/notesMasters/notesMaster1.xml', `${DECL}<p:notesMaster ${NS}>${tree(ph(2, 'body', 80, 400, 560, 320, 1))}<p:clrMap ${CLRMAP}/></p:notesMaster>`, `${OOXML}.presentationml.notesMaster+xml`);
    add('ppt/notesMasters/_rels/notesMaster1.xml.rels', rels([['theme', '../theme/theme2.xml']]));
    add('ppt/theme/theme2.xml', themeXml(deck), `${OOXML}.theme+xml`);
  }

  const presRels: [string, string][] = [['slideMaster', 'slideMasters/slideMaster1.xml'], ...slides.map((_, i): [string, string] => ['slide', `slides/slide${i + 1}.xml`])];
  const notesRel = withNotes ? `<p:notesMasterIdLst><p:notesMasterId r:id="rId${presRels.push(['notesMaster', 'notesMasters/notesMaster1.xml'])}"/></p:notesMasterIdLst>` : '';
  presRels.push(['theme', 'theme/theme1.xml']);
  add('ppt/presentation.xml', `${DECL}<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${notesRel}<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${toEmu(1280)}" cy="${toEmu(720)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`, `${OOXML}.presentationml.presentation.main+xml`);
  add('ppt/_rels/presentation.xml.rels', rels(presRels));
  add('docProps/core.xml', `${DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(meta.title)}</dc:title>${meta.author ? `<dc:creator>${esc(meta.author)}</dc:creator>` : ''}<dc:language>${lang}</dc:language></cp:coreProperties>`, 'application/vnd.openxmlformats-package.core-properties+xml');
  add('_rels/.rels', rels([['officeDocument', 'ppt/presentation.xml'], ['http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml']]));

  const defaults = [['rels', 'application/vnd.openxmlformats-package.relationships+xml'], ['xml', 'application/xml'], ['png', 'image/png'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['xlsx', `${OOXML}.spreadsheetml.sheet`]];
  entries.unshift(['[Content_Types].xml', `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${defaults.map(([e, t]) => `<Default Extension="${e}" ContentType="${t}"/>`).join('')}${overrides.map(([n, t]) => `<Override PartName="${n}" ContentType="${t}"/>`).join('')}</Types>`]);
  return zip(entries);
}
