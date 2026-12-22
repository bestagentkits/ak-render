/**
 * What a report may hold before it is parsed. The CommonMark parser costs more
 * than linear time in the quotes and lists it has to carry, in lines that
 * continue them unmarked and in the emphasis runs of one passage. Those are
 * totalled here, over the lines the parser will read as prose: code is cheap
 * and never carried, so it counts toward none of them.
 */

import { type Line, readLines } from './report-lines.js';

export const REPORT_LIMITS = {
  chars: 100_000,
  /**
   * Quote and list markers in all, counted on every line that writes them, so
   * one bound covers many short quotes, deep nesting and long lists alike.
   */
  containers: 3000,
  /** Quote and list markers on one line. */
  lineDepth: 16,
  /** Unmarked lines continuing a quote or list item, before a blank line. */
  lazyLines: 200,
  /** Runs of `*`, `_` or `~` in one passage or table cell. */
  markers: 500,
} as const;

/** A run of `_` inside a word opens and closes nothing. */
const RUNS = /\*+|~+|(?<![\p{L}\p{N}_])_+|_+(?![\p{L}\p{N}_])/gu;
const CELL = /(?<!\\)\|/u;

const runs = (text: string): number => text.match(RUNS)?.length ?? 0;

/** Why the report is too much to read, or undefined. Lines count from 1. */
export function beyondReading(source: string): string | undefined {
  if (source.length > REPORT_LIMITS.chars) {
    return `needs Markdown of at most ${REPORT_LIMITS.chars} characters; outline one part at a time`;
  }
  let containers = 0;
  let lazy = 0;
  let contained = false;
  let markers = 0;
  let number = 0;
  for (const line of readLines(source) as Iterable<Line>) {
    number += 1;
    const at = `at line ${number}`;
    if (line.kind === 'blank') {
      lazy = 0;
      contained = false;
      markers = 0;
      continue;
    }
    containers += line.markers;
    if (line.markers > REPORT_LIMITS.lineDepth) return `nests quotes or lists too deeply ${at}`;
    if (containers > REPORT_LIMITS.containers) {
      return `has more than ${REPORT_LIMITS.containers} quote and list markers ${at}; outline one part at a time`;
    }
    if (line.kind === 'code' || line.kind === 'break') {
      lazy = 0;
      contained = false;
      markers = 0;
      continue;
    }
    if (line.markers > 0) contained = true;
    else if (contained) lazy += 1;
    if (lazy > REPORT_LIMITS.lazyLines) {
      return `continues a quote or list item over more than ${REPORT_LIMITS.lazyLines} unmarked lines ${at}; add a blank line`;
    }
    if (line.kind === 'row') {
      markers = 0;
      for (const cell of line.text.split(CELL)) {
        if (runs(cell) > REPORT_LIMITS.markers) return `has too many emphasis markers ${at}`;
      }
      continue;
    }
    // A list item, quote or heading starts its own text.
    if (line.starts) markers = 0;
    markers += runs(line.text);
    if (markers > REPORT_LIMITS.markers) {
      return `has too many emphasis markers in one passage ${at}`;
    }
  }
  return undefined;
}
