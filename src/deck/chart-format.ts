/**
 * How slide charts write numbers, in the web deck and the PowerPoint export
 * alike. Small values keep significant digits and large ticks take a unit, so
 * a value is never shown as zero or with digits cut off.
 */

import { type NumberMarks, withMarks } from '../data/number-marks.js';
import { formatNumber, type TickBounds } from '../render/chart-scales.js';

const exponential = (value: number, marks?: NumberMarks): string =>
  withMarks(value.toExponential(2).replace(/\.?0+e/u, 'e'), marks);

const grouped = (fixed: string, marks?: NumberMarks): string => {
  const [whole = '0', fraction] = fixed.split('.');
  const spaced = whole.replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
  return withMarks(fraction === undefined ? spaced : `${spaced}.${fraction}`, marks);
};

/** A value: two decimals from 1 up, three significant digits below. */
export function formatValue(value: number, marks?: NumberMarks): string {
  const size = Math.abs(value);
  if (size === 0 || size >= 1) return formatNumber(value, marks);
  return size >= 1e-6
    ? withMarks(String(Number(value.toPrecision(3))), marks)
    : exponential(value, marks);
}

/**
 * The spreadsheet format that prints a value as `formatValue` does. A format
 * code is always written the English way: the application that opens the file
 * shows it with the reader's marks.
 */
export function valueNumberFormat(value: number): string {
  const shown = formatValue(value);
  const [mantissa = '', power] = shown.split('e');
  const decimals = mantissa.split('.')[1]?.length ?? 0;
  const digits = decimals === 0 ? '0' : `0.${'0'.repeat(decimals)}`;
  if (power !== undefined) return `${digits}E+0`;
  return decimals === 0 ? '#,##0' : `#,##${digits}`;
}

/** The fewest decimals that write a tick step exactly. */
function stepDecimals(step: number): number {
  for (let places = 0; places < 12; places += 1) {
    const scaled = step * 10 ** places;
    if (Math.round(scaled) !== 0 && Math.abs(scaled - Math.round(scaled)) < 1e-6 * scaled) {
      return places;
    }
  }
  return 12;
}

const UNITS = [
  { size: 1e12, name: 'T', commas: ',,,,' },
  { size: 1e9, name: 'B', commas: ',,,' },
  { size: 1e6, name: 'M', commas: ',,' },
] as const;

/**
 * Positive, negative and zero sections of a number format. Zero is written
 * bare, and the negative section carries its own sign: a section chosen by a
 * condition prints none.
 */
const signed = (format: string): string => `${format};-${format};0`;

export interface TickFormat {
  format: (value: number) => string;
  /** The same as a spreadsheet number format. */
  numberFormat: string;
}

/** Axis ticks: distinct for every step, and in millions and up when large. */
export function tickFormat(bounds: TickBounds, marks?: NumberMarks): TickFormat {
  const top = Math.max(Math.abs(bounds.min), Math.abs(bounds.max));
  const zero = (value: number): boolean => Math.abs(value) < bounds.step / 1000;
  if (top >= 1e15 || bounds.step < 1e-6) {
    return {
      format: (value) => (zero(value) ? '0' : exponential(value, marks)),
      numberFormat: signed('0.##E+0'),
    };
  }
  const unit = UNITS.find((candidate) => top >= candidate.size);
  if (unit !== undefined) {
    const places = stepDecimals(bounds.step / unit.size);
    const digits = places === 0 ? '0' : `0.${'0'.repeat(places)}`;
    return {
      format: (value) =>
        zero(value) ? '0' : `${grouped((value / unit.size).toFixed(places), marks)}${unit.name}`,
      numberFormat: signed(`#,##${digits}${unit.commas}"${unit.name}"`),
    };
  }
  const places = stepDecimals(bounds.step);
  const whole = places === 0 && Number.isInteger(bounds.min);
  return {
    format: (value) => {
      if (zero(value)) return '0';
      const fixed = value.toFixed(places);
      return grouped(places === 0 ? fixed : fixed.replace(/\.?0+$/u, ''), marks);
    },
    numberFormat: whole ? '#,##0' : 'General',
  };
}

/**
 * A value label: as the axis writes large numbers (`2.01T`), and `formatValue`
 * for everything smaller, with the spreadsheet format that prints the same.
 */
export function valueLabel(
  value: number,
  bounds: TickBounds,
  marks?: NumberMarks,
): { text: string; numberFormat: string } {
  const top = Math.max(Math.abs(bounds.min), Math.abs(bounds.max));
  if (top >= 1e15 && Math.abs(value) >= 1e13) {
    const plain = exponential(value);
    const places = (plain.split('e')[0] ?? '').split('.')[1]?.length ?? 0;
    const text = exponential(value, marks);
    return { text, numberFormat: `${places === 0 ? '0' : `0.${'0'.repeat(places)}`}E+0` };
  }
  const unit = top >= 1e15 ? undefined : UNITS.find((candidate) => top >= candidate.size);
  // A value tiny against the axis unit would read as zero in it.
  if (unit === undefined || Math.abs(value) < unit.size / 100) {
    return { text: formatValue(value, marks), numberFormat: valueNumberFormat(value) };
  }
  const short = String(Number((value / unit.size).toFixed(2)));
  const places = short.split('.')[1]?.length ?? 0;
  const digits = places === 0 ? '0' : `0.${'0'.repeat(places)}`;
  return {
    text: `${grouped(short, marks)}${unit.name}`,
    numberFormat: `#,##${digits}${unit.commas}"${unit.name}"`,
  };
}

/** Why a chart has fewer labels than points. */
export const LABEL_RULE =
  'a series is labelled at every point only when all fit, otherwise at its highest, lowest and last (an area chart with several series: the top edge and each last point)';

/** A value label that was not drawn, by the names the author gave. */
export interface OmittedLabel {
  series: string;
  category: string;
}

/** The sentence both adapters use when value labels are left out. */
export function omittedSentence(
  omitted: readonly OmittedLabel[],
  total: number,
  why = LABEL_RULE,
  kept = 'the values stay in the chart data',
): string {
  const bySeries = new Map<string, string[]>();
  for (const { series, category } of omitted) {
    bySeries.set(series, [...(bySeries.get(series) ?? []), category]);
  }
  const names = [...bySeries]
    .map(([series, categories]) => `${series} at ${categories.join(', ')}`)
    .join('; ');
  return `${omitted.length} of ${total} value labels are left out because ${why} (${names}); ${kept}`;
}
