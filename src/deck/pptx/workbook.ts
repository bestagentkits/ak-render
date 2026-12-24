/** The embedded workbook behind a chart, so its data can be edited in Office. */

import type { ChartObject } from '../types.js';
import { contentTypes, esc, HEADER, NS_R, OOXML, RELS_TYPE, relationships } from './xml.js';
import { zip } from './zip.js';

const NS_X = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

export function columnName(index: number): string {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

const textCell = (ref: string, value: string): string =>
  `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;

/** Categories in column A, one series per column, series names in row 1. */
export function workbook(chart: ChartObject): Uint8Array {
  const rows = [
    `<row r="1">${chart.series.map((s, i) => textCell(`${columnName(i + 1)}1`, s.name)).join('')}</row>`,
    ...chart.categories.map((category, r) => {
      const values = chart.series.map(
        (s, i) => `<c r="${columnName(i + 1)}${r + 2}"><v>${s.values[r]}</v></c>`,
      );
      return `<row r="${r + 2}">${textCell(`A${r + 2}`, category)}${values.join('')}</row>`;
    }),
  ];
  const parts: [string, string][] = [
    [
      '[Content_Types].xml',
      contentTypes({ rels: RELS_TYPE, xml: 'application/xml' }, [
        ['xl/workbook.xml', `${OOXML}.spreadsheetml.sheet.main+xml`],
        ['xl/worksheets/sheet1.xml', `${OOXML}.spreadsheetml.worksheet+xml`],
        ['xl/styles.xml', `${OOXML}.spreadsheetml.styles+xml`],
      ]),
    ],
    [
      '_rels/.rels',
      relationships([{ id: 'rId1', type: 'officeDocument', target: 'xl/workbook.xml' }]),
    ],
    [
      'xl/workbook.xml',
      `${HEADER}<workbook xmlns="${NS_X}" xmlns:r="${NS_R}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      relationships([
        { id: 'rId1', type: 'worksheet', target: 'worksheets/sheet1.xml' },
        { id: 'rId2', type: 'styles', target: 'styles.xml' },
      ]),
    ],
    [
      'xl/styles.xml',
      `${HEADER}<styleSheet xmlns="${NS_X}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    ],
    [
      'xl/worksheets/sheet1.xml',
      `${HEADER}<worksheet xmlns="${NS_X}"><sheetData>${rows.join('')}</sheetData></worksheet>`,
    ],
  ];
  const encoder = new TextEncoder();
  return zip(parts.map(([name, xml]) => ({ name, data: encoder.encode(xml) })));
}
