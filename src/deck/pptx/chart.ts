/** A native DrawingML chart whose caches mirror the embedded workbook. */

import type { TickBounds } from '../../render/chart-scales.js';
import { tickFormat } from '../chart-format.js';
import { isRightToLeft } from '../direction.js';
import { seriesSlot } from '../series-colors.js';
import type { ChartObject } from '../types.js';
import type { ChartPlan } from './chart-layout.js';
import {
  colorXml,
  hex,
  inkOn,
  lineXml,
  type Palette,
  seriesColorXml,
  seriesMark,
  slideSeries,
  textColorXml,
} from './color.js';
import { connectorXml, type Identity, shapeXml } from './shapes.js';
import { points } from './text.js';
import { columnName } from './workbook.js';
import { esc, HEADER, NS_A, NS_C, NS_R } from './xml.js';

const seriesFill = (i: number, total: number, palette: Palette, alpha = 100): string =>
  `<a:solidFill>${seriesColorXml(i, total, palette, alpha)}</a:solidFill>`;

function seriesLine(i: number, total: number, palette: Palette): string {
  const { mark } = seriesMark(i, total, palette);
  const dash = mark === 0 ? '' : `<a:prstDash val="${DASH[mark]}"/>`;
  return `<a:ln w="${3 * 9525}">${seriesFill(i, total, palette)}${dash}</a:ln>`;
}

/** DrawingML dash and point-marker names by series mark. */
const DASH = ['solid', 'dash', 'sysDot', 'dashDot'] as const;
const SYMBOL = ['circle', 'square', 'diamond', 'triangle'] as const;

/** The edge of a marked fill; an unmarked one keeps `plain`. */
function edge(i: number, total: number, palette: Palette, plain = ''): string {
  const { mark, ink } = seriesMark(i, total, palette);
  return mark === 0
    ? plain
    : `<a:ln w="${2 * 9525}"><a:solidFill><a:srgbClr val="${ink}"/></a:solidFill><a:prstDash val="${DASH[mark]}"/></a:ln>`;
}

/** How one bar series is painted; a drawn legend key is painted the same. */
function barStyle(i: number, total: number, palette: Palette) {
  return { fill: seriesFill(i, total, palette), line: edge(i, total, palette) };
}

const KEY_SIDE = 10;
const LINE_KEY = 20;
const MARKER_SHAPE = ['ellipse', 'rect', 'diamond', 'triangle'] as const;

/**
 * The key of entry `i` of a drawn legend, centred on `at.y`: a square for a
 * bar or slice, else the series line, with its marker on a line chart.
 */
export function keyShapes(
  chart: ChartObject,
  i: number,
  palette: Palette,
  at: { x: number; y: number },
  identity: (part: string) => Identity,
): { xml: string; w: number } {
  const round = chart.chart === 'pie' || chart.chart === 'doughnut';
  const total = round ? chart.categories.length : chart.series.length;
  const box = (x: number, side: number) => ({
    x,
    y: at.y - side / 2,
    w: side,
    h: side,
    rotation: 0,
  });
  if (chart.chart !== 'line' && chart.chart !== 'area') {
    const style = barStyle(i, total, palette);
    const xml = shapeXml({
      identity: identity(''),
      frame: box(at.x, KEY_SIDE),
      preset: 'rect',
      ...style,
    });
    return { xml, w: KEY_SIDE };
  }
  const line = connectorXml(
    identity(''),
    { x: at.x, y: at.y - 2, w: LINE_KEY, h: 4, rotation: 0 },
    seriesLine(i, total, palette),
  );
  if (chart.chart === 'area') return { xml: line, w: LINE_KEY };
  const marker = shapeXml({
    identity: identity(' marker'),
    frame: box(at.x + LINE_KEY / 2 - 4, 8),
    preset: MARKER_SHAPE[seriesMark(i, total, palette).mark] as string,
    fill: seriesFill(i, total, palette),
    line: '',
  });
  return { xml: line + marker, w: LINE_KEY };
}

function strRef(formula: string, values: readonly string[]): string {
  const points = values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join('');
  return `<c:strRef><c:f>${formula}</c:f><c:strCache><c:ptCount val="${values.length}"/>${points}</c:strCache></c:strRef>`;
}

function numRef(formula: string, values: readonly number[]): string {
  const points = values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('');
  return `<c:numRef><c:f>${formula}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${points}</c:numCache></c:numRef>`;
}

const flags = (value: boolean, percent: boolean): string =>
  `<c:showLegendKey val="0"/><c:showVal val="${value ? 1 : 0}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${percent ? 1 : 0}"/><c:showBubbleSize val="0"/>`;

const labelText = (color: string): string =>
  `<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200" b="1"><a:solidFill>${color}</a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;

/** One entry per point: the label the plan kept, or an explicit deletion. */
function dataLabels(chart: ChartObject, index: number, palette: Palette, plan: ChartPlan): string {
  const labels = plan.labels[index] ?? [];
  if (labels.every((label) => label === undefined)) return '';
  const round = chart.chart === 'pie' || chart.chart === 'doughnut';
  const points = labels.map((label, i) => {
    if (label === undefined) return `<c:dLbl><c:idx val="${i}"/><c:delete val="1"/></c:dLbl>`;
    // Text on a filled mark takes a colour that reads on that fill.
    const fill = slideSeries(palette)[
      round ? seriesSlot(i, labels.length) : seriesSlot(index, chart.series.length)
    ] as string;
    const color =
      round || label.position === 'inEnd'
        ? `<a:srgbClr val="${hex(inkOn(fill, palette))}"/>`
        : colorXml('text', palette);
    const position = label.position ? `<c:dLblPos val="${label.position}"/>` : '';
    const moved = label.offset
      ? `<c:layout><c:manualLayout><c:x val="${label.offset.x}"/><c:y val="${label.offset.y}"/></c:manualLayout></c:layout>`
      : '';
    return `<c:dLbl><c:idx val="${i}"/>${moved}<c:numFmt formatCode="${esc(label.format)}" sourceLinked="0"/>${labelText(color)}${position}${flags(!round, round)}</c:dLbl>`;
  });
  return `<c:dLbls>${points.join('')}${flags(false, false)}</c:dLbls>`;
}

function seriesXml(chart: ChartObject, index: number, palette: Palette, plan: ChartPlan): string {
  const series = chart.series[index] as ChartObject['series'][number];
  const column = columnName(index + 1);
  const last = chart.categories.length + 1;
  const round = chart.chart === 'pie' || chart.chart === 'doughnut';
  const line = chart.chart === 'line';
  const n = chart.series.length;
  const style =
    chart.chart === 'area'
      ? // The line is the one drawn on top of every fill, in `areaLines`.
        `<c:spPr>${seriesFill(index, n, palette, 35)}<a:ln><a:noFill/></a:ln></c:spPr>`
      : line
        ? `<c:spPr>${seriesLine(index, n, palette)}</c:spPr><c:marker><c:symbol val="${SYMBOL[seriesMark(index, n, palette).mark]}"/><c:size val="6"/><c:spPr>${seriesFill(index, n, palette)}</c:spPr></c:marker>`
        : round
          ? ''
          : `<c:spPr>${barStyle(index, n, palette).fill}${barStyle(index, n, palette).line}</c:spPr>`;
  const slices = round
    ? chart.categories
        .map(
          (_, i) =>
            `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr>${seriesFill(i, chart.categories.length, palette)}${edge(i, chart.categories.length, palette, lineXml('background', 2, palette))}</c:spPr></c:dPt>`,
        )
        .join('')
    : '';
  const bar = chart.chart === 'column' || chart.chart === 'bar';
  return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/><c:tx>${strRef(`Sheet1!$${column}$1`, [series.name])}</c:tx>${style}${bar ? '<c:invertIfNegative val="0"/>' : ''}${slices}${chart.chart === 'area' ? '' : dataLabels(chart, index, palette, plan)}<c:cat>${strRef(`Sheet1!$A$2:$A$${last}`, chart.categories)}</c:cat><c:val>${numRef(`Sheet1!$${column}$2:$${column}$${last}`, series.values)}</c:val>${line ? '<c:smooth val="0"/>' : ''}</c:ser>`;
}

/**
 * The lines of an area chart, through the same cells, over every fill so each
 * keeps its own colour. Their labels sit at the points, which an application
 * does not do for the labels of a fill.
 */
function areaLines(chart: ChartObject, palette: Palette, plan: ChartPlan): string {
  const last = chart.categories.length + 1;
  const total = chart.series.length;
  const lines = chart.series.map((series, index) => {
    const column = columnName(index + 1);
    const n = total + index;
    return `<c:ser><c:idx val="${n}"/><c:order val="${n}"/><c:tx>${strRef(`Sheet1!$${column}$1`, [series.name])}</c:tx><c:spPr>${seriesLine(index, total, palette)}</c:spPr><c:marker><c:symbol val="none"/></c:marker>${dataLabels(chart, index, palette, plan)}<c:cat>${strRef(`Sheet1!$A$2:$A$${last}`, chart.categories)}</c:cat><c:val>${numRef(`Sheet1!$${column}$2:$${column}$${last}`, series.values)}</c:val><c:smooth val="0"/></c:ser>`;
  });
  return `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${lines.join('')}<c:marker val="1"/>${AXIS_IDS}</c:lineChart>`;
}

const AXIS_IDS = '<c:axId val="1001"/><c:axId val="1002"/>';

function axes(chart: ChartObject, palette: Palette, bounds: TickBounds): string {
  const horizontal = chart.chart === 'bar';
  const grid = lineXml('border', 1, palette);
  const common = (id: number, other: number, pos: string, scaling: string, ticks: string) => {
    const value = id === 1002;
    // Written like the web deck's ticks.
    const format = `<c:majorGridlines><c:spPr>${grid}</c:spPr></c:majorGridlines><c:numFmt formatCode="${esc(tickFormat(bounds).numberFormat)}" sourceLinked="0"/>`;
    return `<c:axId val="${id}"/><c:scaling>${scaling}</c:scaling><c:delete val="0"/><c:axPos val="${pos}"/>${value ? format : ''}<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="${ticks}"/><c:spPr>${value ? '<a:ln><a:noFill/></a:ln>' : grid}</c:spPr><c:crossAx val="${other}"/><c:crosses val="${value && horizontal ? 'max' : 'autoZero'}"/>`;
  };
  // A horizontal bar chart lists its first category at the top, so its value
  // axis crosses at the last one to stay below the plot. Below zero the
  // names move to the low edge, clear of the marks.
  const category = common(
    1001,
    1002,
    horizontal ? 'l' : 'b',
    `<c:orientation val="${horizontal ? 'maxMin' : 'minMax'}"/>`,
    bounds.min < 0 ? 'low' : 'nextTo',
  );
  const value = common(
    1002,
    1001,
    horizontal ? 'b' : 'l',
    `<c:orientation val="minMax"/><c:max val="${bounds.max}"/><c:min val="${bounds.min}"/>`,
    'nextTo',
  );
  // The web deck runs an area from edge to edge.
  const between = chart.chart === 'area' ? 'midCat' : 'between';
  return `<c:catAx>${category}<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx><c:valAx>${value}<c:crossBetween val="${between}"/><c:majorUnit val="${bounds.step}"/></c:valAx>`;
}

function plotXml(chart: ChartObject, palette: Palette, plan: ChartPlan): string {
  const series = chart.series.map((_, i) => seriesXml(chart, i, palette, plan)).join('');
  const scales = plan.bounds === undefined ? '' : axes(chart, palette, plan.bounds);
  switch (chart.chart) {
    case 'column':
    case 'bar':
      return `<c:barChart><c:barDir val="${chart.chart === 'bar' ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="70"/><c:overlap val="0"/>${AXIS_IDS}</c:barChart>${scales}`;
    case 'line':
      return `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>${AXIS_IDS}</c:lineChart>${scales}`;
    case 'area':
      return `<c:areaChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}${AXIS_IDS}</c:areaChart>${areaLines(chart, palette, plan)}${scales}`;
    case 'pie':
      return `<c:pieChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/></c:pieChart>`;
    case 'doughnut':
      return `<c:doughnutChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/><c:holeSize val="64"/></c:doughnutChart>`;
  }
}

/** The plot area as fractions of the frame, so marks are where the plan says. */
function layoutXml(plan: ChartPlan, frame: { w: number; h: number }): string {
  const { x, y, w, h } = plan.plot;
  return `<c:layout><c:manualLayout><c:layoutTarget val="inner"/><c:xMode val="edge"/><c:yMode val="edge"/><c:x val="${x / frame.w}"/><c:y val="${y / frame.h}"/><c:w val="${w / frame.w}"/><c:h val="${h / frame.h}"/></c:manualLayout></c:layout>`;
}

const textProps = (size: number, palette: Palette): string =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${points(size)}"><a:solidFill>${textColorXml('muted', palette)}</a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;

/** The legend in the box the plan reserved for it. */
function legendXml(
  chart: ChartObject,
  plan: ChartPlan,
  frame: { w: number; h: number },
  palette: Palette,
): string {
  const { legend } = plan;
  if (legend === undefined || legend.drawn !== undefined) return '';
  const { x, y, w, h } = legend.box;
  const layout = `<c:layout><c:manualLayout><c:xMode val="edge"/><c:yMode val="edge"/><c:x val="${x / frame.w}"/><c:y val="${y / frame.h}"/><c:w val="${w / frame.w}"/><c:h val="${h / frame.h}"/></c:manualLayout></c:layout>`;
  // One entry per area series: its line's, so the key is the line's colour.
  const unseen =
    chart.chart === 'area'
      ? chart.series
          .map((_, i) => `<c:legendEntry><c:idx val="${i}"/><c:delete val="1"/></c:legendEntry>`)
          .join('')
      : '';
  return `<c:legend><c:legendPos val="${legend.side}"/>${unseen}${layout}<c:overlay val="0"/>${textProps(legend.size, palette)}</c:legend>`;
}

/** `workbookRel` is the relationship id of the embedded workbook. */
export function chartXml(
  chart: ChartObject,
  palette: Palette,
  workbookRel: string,
  plan: ChartPlan,
  frame: { w: number; h: number },
): string {
  const title =
    chart.title === undefined
      ? '<c:autoTitleDeleted val="1"/>'
      : `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr${isRightToLeft(chart.title) ? ' rtl="1"' : ''}><a:defRPr sz="1500" b="1"/></a:pPr><a:r><a:rPr lang="en-US" sz="1500" b="1"/><a:t>${esc(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`;
  const legend = legendXml(chart, plan, frame, palette);
  const text = textProps(16, palette);
  return `${HEADER}<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:date1904 val="0"/><c:roundedCorners val="0"/><c:chart>${title}<c:plotArea>${layoutXml(plan, frame)}${plotXml(chart, palette, plan)}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${text}<c:externalData r:id="${workbookRel}"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
}
