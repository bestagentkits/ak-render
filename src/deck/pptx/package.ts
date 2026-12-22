/** Assemble slides, media and charts into one presentation package. */

import { STAGE, toEmu } from '../stage.js';
import { layoutXml, masterXml, notesMasterXml, themeXml } from './boilerplate.js';
import type { Palette } from './color.js';
import {
  contentTypes,
  esc,
  HEADER,
  OOXML,
  PML,
  RELS_TYPE,
  type Relationship,
  relationships,
} from './xml.js';
import { zip } from './zip.js';

export interface SlidePart {
  xml: string;
  /** Everything but the layout and notes relationships, ids from rId2. */
  rels: Relationship[];
  layout: 1 | 2;
  notesXml?: string;
}

export interface PackageInput {
  slides: SlidePart[];
  media: { name: string; data: Uint8Array }[];
  charts: { xml: string; workbook: Uint8Array }[];
  palette: Palette;
  headingFont: string;
  bodyFont: string;
  title: string;
  author?: string;
  description?: string;
  lang: string;
}

const PML_TYPE = `${OOXML}.presentationml`;
const CHART_TYPE = `${OOXML}.drawingml.chart+xml`;
const THEME_TYPE = `${OOXML}.theme+xml`;
/** Fixed, so the same deck always gives the same bytes. */
const CREATED = '1980-01-01T00:00:00Z';

export function buildPackage(input: PackageInput): Uint8Array {
  const parts: [string, string | Uint8Array][] = [];
  const overrides: [string, string][] = [];
  const add = (name: string, data: string | Uint8Array, type?: string): void => {
    parts.push([name, data]);
    if (type !== undefined) overrides.push([name, type]);
  };
  const rels = (part: string, list: Relationship[]): void => {
    const cut = part.lastIndexOf('/');
    add(`${part.slice(0, cut)}/_rels/${part.slice(cut + 1)}.rels`, relationships(list));
  };
  const hasNotes = input.slides.some((slide) => slide.notesXml !== undefined);
  const theme = themeXml(input.palette, input.headingFont, input.bodyFont);

  add(
    '_rels/.rels',
    relationships([
      { id: 'rId1', type: 'officeDocument', target: 'ppt/presentation.xml' },
      {
        id: 'rId2',
        type: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
        target: 'docProps/core.xml',
      },
      { id: 'rId3', type: 'extended-properties', target: 'docProps/app.xml' },
    ]),
  );
  const author = input.author === undefined ? '' : `<dc:creator>${esc(input.author)}</dc:creator>`;
  const description =
    input.description === undefined
      ? ''
      : `<dc:description>${esc(input.description)}</dc:description>`;
  add(
    'docProps/core.xml',
    `${HEADER}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(input.title)}</dc:title>${description}${author}<dc:language>${input.lang}</dc:language><dcterms:created xsi:type="dcterms:W3CDTF">${CREATED}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${CREATED}</dcterms:modified></cp:coreProperties>`,
    'application/vnd.openxmlformats-package.core-properties+xml',
  );
  add(
    'docProps/app.xml',
    `${HEADER}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>AK Render</Application></Properties>`,
    `${OOXML}.extended-properties+xml`,
  );

  const notesRel = 'rId6';
  const slideRel = (i: number) => `rId${i + 7}`;
  const notesList = hasNotes
    ? `<p:notesMasterIdLst><p:notesMasterId r:id="${notesRel}"/></p:notesMasterIdLst>`
    : '';
  const ids = input.slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="${slideRel(i)}"/>`);
  add(
    'ppt/presentation.xml',
    `${HEADER}<p:presentation ${PML} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${notesList}<p:sldIdLst>${ids.join('')}</p:sldIdLst><p:sldSz cx="${toEmu(STAGE.width)}" cy="${toEmu(STAGE.height)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    `${PML_TYPE}.presentation.main+xml`,
  );
  rels('ppt/presentation.xml', [
    { id: 'rId1', type: 'slideMaster', target: 'slideMasters/slideMaster1.xml' },
    { id: 'rId2', type: 'theme', target: 'theme/theme1.xml' },
    { id: 'rId3', type: 'presProps', target: 'presProps.xml' },
    { id: 'rId4', type: 'viewProps', target: 'viewProps.xml' },
    { id: 'rId5', type: 'tableStyles', target: 'tableStyles.xml' },
    ...(hasNotes
      ? [{ id: notesRel, type: 'notesMaster', target: 'notesMasters/notesMaster1.xml' }]
      : []),
    ...input.slides.map((_, i) => ({
      id: slideRel(i),
      type: 'slide',
      target: `slides/slide${i + 1}.xml`,
    })),
  ]);
  add('ppt/presProps.xml', `${HEADER}<p:presentationPr ${PML}/>`, `${PML_TYPE}.presProps+xml`);
  add('ppt/viewProps.xml', `${HEADER}<p:viewPr ${PML}/>`, `${PML_TYPE}.viewProps+xml`);
  add(
    'ppt/tableStyles.xml',
    `${HEADER}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
    `${PML_TYPE}.tableStyles+xml`,
  );
  add('ppt/theme/theme1.xml', theme, THEME_TYPE);
  add('ppt/slideMasters/slideMaster1.xml', masterXml(), `${PML_TYPE}.slideMaster+xml`);
  rels('ppt/slideMasters/slideMaster1.xml', [
    { id: 'rId1', type: 'slideLayout', target: '../slideLayouts/slideLayout1.xml' },
    { id: 'rId2', type: 'slideLayout', target: '../slideLayouts/slideLayout2.xml' },
    { id: 'rId3', type: 'theme', target: '../theme/theme1.xml' },
  ]);
  for (const [n, kind] of [
    [1, 'titleOnly'],
    [2, 'blank'],
  ] as const) {
    const name = `ppt/slideLayouts/slideLayout${n}.xml`;
    add(name, layoutXml(kind), `${PML_TYPE}.slideLayout+xml`);
    rels(name, [{ id: 'rId1', type: 'slideMaster', target: '../slideMasters/slideMaster1.xml' }]);
  }
  if (hasNotes) {
    add('ppt/notesMasters/notesMaster1.xml', notesMasterXml(), `${PML_TYPE}.notesMaster+xml`);
    rels('ppt/notesMasters/notesMaster1.xml', [
      { id: 'rId1', type: 'theme', target: '../theme/theme2.xml' },
    ]);
    add('ppt/theme/theme2.xml', theme, THEME_TYPE);
  }
  input.slides.forEach((slide, i) => {
    const n = i + 1;
    const name = `ppt/slides/slide${n}.xml`;
    add(name, slide.xml, `${PML_TYPE}.slide+xml`);
    const list: Relationship[] = [
      { id: 'rId1', type: 'slideLayout', target: `../slideLayouts/slideLayout${slide.layout}.xml` },
      ...slide.rels,
    ];
    if (slide.notesXml !== undefined) {
      const notes = `ppt/notesSlides/notesSlide${n}.xml`;
      list.push({
        id: `rId${list.length + 1}`,
        type: 'notesSlide',
        target: `../notesSlides/notesSlide${n}.xml`,
      });
      add(notes, slide.notesXml, `${PML_TYPE}.notesSlide+xml`);
      rels(notes, [
        { id: 'rId1', type: 'notesMaster', target: '../notesMasters/notesMaster1.xml' },
        { id: 'rId2', type: 'slide', target: `../slides/slide${n}.xml` },
      ]);
    }
    rels(name, list);
  });
  input.charts.forEach((chart, i) => {
    const n = i + 1;
    add(`ppt/charts/chart${n}.xml`, chart.xml, CHART_TYPE);
    rels(`ppt/charts/chart${n}.xml`, [
      { id: 'rId1', type: 'package', target: `../embeddings/workbook${n}.xlsx` },
    ]);
    add(`ppt/embeddings/workbook${n}.xlsx`, chart.workbook);
  });
  for (const item of input.media) add(`ppt/media/${item.name}`, item.data);

  const types = contentTypes(
    {
      rels: RELS_TYPE,
      xml: 'application/xml',
      png: 'image/png',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      xlsx: `${OOXML}.spreadsheetml.sheet`,
    },
    overrides,
  );
  const encoder = new TextEncoder();
  return zip(
    [['[Content_Types].xml', types] as const, ...parts].map(([name, data]) => ({
      name: name as string,
      data: typeof data === 'string' ? encoder.encode(data) : data,
    })),
  );
}
