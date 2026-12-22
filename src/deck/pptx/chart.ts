/** A native DrawingML chart whose caches mirror the embedded workbook. */

import type { ChartObject, ColorRole } from '../types.js';
import { alphaColorXml, colorXml, fillXml, lineXml, type Palette, SERIES_ROLES } from './color.js';
import { isRightToLeft } from './text.js';
import { columnName } from './workbook.js';
import { esc, HEADER, NS_A, NS_C, NS_R } from './xml.js';

const seriesRole = (i: number) => SERIES_ROLES[i % SERIES_ROLES.length] ?? 'accent';

function strRef(formula: string, values: readonly string[]): string {
  const points = values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join('');
  return `<c:strRef><c:f>${formula}</c:f><c:strCache><c:ptCount val="${values.length}"/>${points}</c:strCache></c:strRef>`;
}

function numRef(formula: string, values: readonly number[]): string {
  const points = values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('');
  return `<c:numRef><c:f>${formula}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${points}</c:numCache></c:numRef>`;
}

/** The web deck hides value labels once they would collide. */
const LABEL_BUDGET = 24;

const flags = (value: boolean, percent: boolean): string =>
  `<c:showLegendKey val="0"/><c:showVal val="${value ? 1 : 0}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${percent ? 1 : 0}"/><c:showBubbleSize val="0"/>`;

const labelText = (role: ColorRole, palette: Palette): string =>
  `<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200" b="1"><a:solidFill>${colorXml(role, palette)}</a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;

/** Values where the web deck prints them; shares on the slices of a pie. */
function dataLabels(chart: ChartObject, index: number, palette: Palette): string {
  if (chart.chart === 'pie' || chart.chart === 'doughnut') {
    const values = chart.series[index]?.values ?? [];
    const total = values.reduce((sum, v) => sum + v, 0);
    const whole = values.every((v) => Math.round((v / (total || 1)) * 1000) % 10 === 0);
    // The empty last section hides the label of an empty slice.
    const format = whole ? '0%;;;' : '0.0%;;;';
    return `<c:dLbls><c:numFmt formatCode="${format}" sourceLinked="0"/>${labelText('accent-contrast', palette)}${flags(false, true)}</c:dLbls>`;
  }
  if (chart.categories.length * chart.series.length > LABEL_BUDGET) return '';
  const grouped = chart.series.every((s) => s.values.every(Number.isInteger));
  const format = grouped ? '#,##0' : 'General';
  // Area charts accept no label position.
  const position =
    chart.chart === 'area' ? '' : `<c:dLblPos val="${chart.chart === 'line' ? 't' : 'outEnd'}"/>`;
  return `<c:dLbls><c:numFmt formatCode="${format}" sourceLinked="0"/>${labelText('text', palette)}${position}${flags(true, false)}</c:dLbls>`;
}

function seriesXml(chart: ChartObject, index: number, palette: Palette): string {
  const series = chart.series[index] as ChartObject['series'][number];
  const column = columnName(index + 1);
  const last = chart.categories.length + 1;
  const role = seriesRole(index);
  const round = chart.chart === 'pie' || chart.chart === 'doughnut';
  const line = chart.chart === 'line';
  const style =
    chart.chart === 'area'
      ? `<c:spPr><a:solidFill>${alphaColorXml(role, palette, 35)}</a:solidFill>${lineXml(role, 3, palette)}</c:spPr>`
      : line
        ? `<c:spPr>${lineXml(role, 3, palette)}</c:spPr><c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${fillXml(role, palette)}</c:spPr></c:marker>`
        : round
          ? ''
          : `<c:spPr>${fillXml(role, palette)}</c:spPr>`;
  const slices = round
    ? chart.categories
        .map(
          (_, i) =>
            `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr>${fillXml(seriesRole(i), palette)}${lineXml('background', 2, palette)}</c:spPr></c:dPt>`,
        )
        .join('')
    : '';
  const bar = chart.chart === 'column' || chart.chart === 'bar';
  return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/><c:tx>${strRef(`Sheet1!$${column}$1`, [series.name])}</c:tx>${style}${bar ? '<c:invertIfNegative val="0"/>' : ''}${slices}${dataLabels(chart, index, palette)}<c:cat>${strRef(`Sheet1!$A$2:$A$${last}`, chart.categories)}</c:cat><c:val>${numRef(`Sheet1!$${column}$2:$${column}$${last}`, series.values)}</c:val>${line ? '<c:smooth val="0"/>' : ''}</c:ser>`;
}

const AXIS_IDS = '<c:axId val="1001"/><c:axId val="1002"/>';

function axes(horizontal: boolean, palette: Palette): string {
  const grid = lineXml('border', 1, palette);
  const common = (id: number, other: number, pos: string, order = 'minMax') =>
    `<c:axId val="${id}"/><c:scaling><c:orientation val="${order}"/></c:scaling><c:delete val="0"/><c:axPos val="${pos}"/>${id === 1002 ? `<c:majorGridlines><c:spPr>${grid}</c:spPr></c:majorGridlines><c:numFmt formatCode="General" sourceLinked="1"/>` : ''}<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr>${id === 1001 ? grid : '<a:ln><a:noFill/></a:ln>'}</c:spPr><c:crossAx val="${other}"/><c:crosses val="autoZero"/>`;
  // A horizontal bar chart lists its first category at the top.
  return `<c:catAx>${common(1001, 1002, horizontal ? 'l' : 'b', horizontal ? 'maxMin' : 'minMax')}<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx><c:valAx>${common(1002, 1001, horizontal ? 'b' : 'l')}<c:crossBetween val="between"/></c:valAx>`;
}

function plotXml(chart: ChartObject, palette: Palette): string {
  const series = chart.series.map((_, i) => seriesXml(chart, i, palette)).join('');
  switch (chart.chart) {
    case 'column':
    case 'bar':
      return `<c:barChart><c:barDir val="${chart.chart === 'bar' ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="70"/>${AXIS_IDS}</c:barChart>${axes(chart.chart === 'bar', palette)}`;
    case 'line':
      return `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>${AXIS_IDS}</c:lineChart>${axes(false, palette)}`;
    case 'area':
      return `<c:areaChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}${AXIS_IDS}</c:areaChart>${axes(false, palette)}`;
    case 'pie':
      return `<c:pieChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/></c:pieChart>`;
    case 'doughnut':
      return `<c:doughnutChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/><c:holeSize val="64"/></c:doughnutChart>`;
  }
}

/** `workbookRel` is the relationship id of the embedded workbook. */
export function chartXml(chart: ChartObject, palette: Palette, workbookRel: string): string {
  const title =
    chart.title === undefined
      ? '<c:autoTitleDeleted val="1"/>'
      : `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr${isRightToLeft(chart.title) ? ' rtl="1"' : ''}><a:defRPr sz="1500" b="1"/></a:pPr><a:r><a:rPr lang="en-US" sz="1500" b="1"/><a:t>${esc(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`;
  const round = chart.chart === 'pie' || chart.chart === 'doughnut';
  const legend =
    round || chart.series.length > 1
      ? `<c:legend><c:legendPos val="${round ? 'r' : 't'}"/><c:overlay val="0"/></c:legend>`
      : '';
  const text = `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200"><a:solidFill>${colorXml('muted', palette)}</a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
  return `${HEADER}<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:date1904 val="0"/><c:roundedCorners val="0"/><c:chart>${title}<c:plotArea><c:layout/>${plotXml(chart, palette)}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${text}<c:externalData r:id="${workbookRel}"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
}
