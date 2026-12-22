/**
 * What a report may hold before it is parsed. The CommonMark parser costs more
 * than linear time in the quotes and lists it has to carry, in lines that
 * continue them unmarked and in the emphasis runs of one passage. Those are
 * totalled here, over the lines the parser will read as prose: code is cheap
 * and never carried, so it counts toward none of them.
 */

import { type Line, readLines } from './report-lines.js';
import { isBlank } from './report-space.js';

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
  /**
   * Lines of `=` or `-` alone, which make a heading of the line above: what the
   * parser spends grows with the square of them.
   */
  underlines: 1000,
  /**
   * `[` and `]` in one passage or table cell, and `<` outside HTML blocks:
   * each one left open makes the parser read on to find its end.
   */
  brackets: 4000,
  angles: 1000,
} as const;

/** A run of `_` inside a word opens and closes nothing. */
const RUNS = /\*+|~+|_+/gu;
const WORD = /[\p{L}\p{N}]/u;
const CELL = /(?<!\\)\|/u;
const UNDERLINE = /^ {0,3}(?:=+|-+) *$/u;

function runs(text: string): number {
  let count = 0;
  for (const { 0: run, index } of text.matchAll(RUNS)) {
    const inside =
      run[0] === '_' &&
      WORD.test(text.slice(Math.max(index - 2, 0), index).slice(-1)) &&
      WORD.test(text.slice(index + run.length, index + run.length + 2).slice(0, 1));
    if (!inside) count += 1;
  }
  return count;
}
const bracketsIn = (text: string): number => text.split(/[[\]]/u).length - 1;
const anglesIn = (text: string): number => text.split('<').length - 1;

/** A string the parser is not given, and why. */
export class ReportTooCostly extends Error {}

const tooLong = `needs Markdown of at most ${REPORT_LIMITS.chars} characters; outline one part at a time`;

type Check = (source: string, firstLine?: number, inline?: boolean) => void;

function refuse(message: string): never {
  throw new ReportTooCostly(message);
}

/**
 * The limits of text read with no block but paragraphs: every line of it is
 * prose, whatever it starts with.
 */
function passages(source: string, firstLine: number): void {
  let markers = 0;
  let brackets = 0;
  let angles = 0;
  for (const [index, line] of source.split('\n').entries()) {
    if (isBlank(line)) {
      markers = 0;
      brackets = 0;
      angles = 0;
      continue;
    }
    const at = `at line ${firstLine + index}`;
    markers += runs(line);
    brackets += bracketsIn(line);
    angles += anglesIn(line);
    if (markers > REPORT_LIMITS.markers)
      refuse(`has too many emphasis markers in one passage ${at}`);
    if (brackets > REPORT_LIMITS.brackets) refuse(`has too many brackets in one passage ${at}`);
    if (angles > REPORT_LIMITS.angles) refuse(`has too many \`<\` in one passage ${at}`);
  }
}

/**
 * The limits of one report. Every string goes through the returned check before
 * the parser reads it: the report, and any text of it that is read again. The
 * quote and list markers of all of them are totalled together.
 */
export function readingBudget(): Check {
  let containers = 0;
  let underlines = 0;
  return (source, firstLine = 1, inline = false) => {
    if (source.length > REPORT_LIMITS.chars) refuse(tooLong);
    if (inline) return passages(source, firstLine);
    let lazy = 0;
    let contained = false;
    let markers = 0;
    let brackets = 0;
    let angles = 0;
    let number = firstLine - 1;
    for (const line of readLines(source) as Iterable<Line>) {
      number += 1;
      const at = `at line ${number}`;
      const restart = () => {
        markers = 0;
        brackets = 0;
        angles = 0;
      };
      // A line of markers alone writes them too.
      containers += line.markers;
      if (line.markers > REPORT_LIMITS.lineDepth) refuse(`nests quotes or lists too deeply ${at}`);
      if (containers > REPORT_LIMITS.containers) {
        refuse(
          `has more than ${REPORT_LIMITS.containers} quote and list markers ${at}; outline one part at a time`,
        );
      }
      if (line.kind !== 'code' && UNDERLINE.test(line.text)) underlines += 1;
      if (underlines > REPORT_LIMITS.underlines) {
        refuse(`has more than ${REPORT_LIMITS.underlines} heading underlines ${at}`);
      }
      if (line.kind === 'blank' || line.kind === 'code' || line.kind === 'break') {
        lazy = 0;
        contained = false;
        restart();
        continue;
      }
      // A line indented to its list item's text is part of it, not a lazy line.
      if (line.markers > 0) contained = true;
      else if (contained && !line.inside) lazy += 1;
      if (lazy > REPORT_LIMITS.lazyLines) {
        refuse(
          `continues a quote or list item over more than ${REPORT_LIMITS.lazyLines} unmarked lines ${at}; add a blank line`,
        );
      }
      if (line.kind === 'row') {
        restart();
        for (const cell of line.text.split(CELL)) {
          if (runs(cell) > REPORT_LIMITS.markers) refuse(`has too many emphasis markers ${at}`);
          if (bracketsIn(cell) > REPORT_LIMITS.brackets) refuse(`has too many brackets ${at}`);
          if (anglesIn(cell) > REPORT_LIMITS.angles) refuse(`has too many \`<\` ${at}`);
        }
        continue;
      }
      // A list item, quote or heading starts its own text.
      if (line.starts) restart();
      markers += runs(line.text);
      brackets += bracketsIn(line.text);
      if (!line.raw) angles += anglesIn(line.text);
      if (markers > REPORT_LIMITS.markers)
        refuse(`has too many emphasis markers in one passage ${at}`);
      if (brackets > REPORT_LIMITS.brackets) {
        refuse(`has too many brackets in one passage ${at}; add a blank line`);
      }
      if (angles > REPORT_LIMITS.angles) {
        refuse(`has too many \`<\` in one passage ${at}; add a blank line`);
      }
    }
  };
}
