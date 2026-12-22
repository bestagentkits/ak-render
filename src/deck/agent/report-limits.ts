/**
 * What a report may hold before it is parsed. The CommonMark parser costs more
 * than linear time in the length of a block, in lines that continue a quote or
 * list item unmarked, and in list items over the whole document; these bounds
 * keep the slowest report that passes to a few seconds. Far above what a
 * written report reaches.
 */

export const REPORT_LIMITS = {
  chars: 100_000,
  listItems: 3000,
  /** Quote and list markers that open on one line. */
  lineDepth: 16,
  /** Unmarked lines continuing a quote or list item, before a blank line. */
  lazyLines: 200,
  /** Runs of `*`, `_` or `~` in one passage. */
  markers: 500,
} as const;

const MARKER = /[ \t]{0,3}(>|[-*+](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$))[ \t]?/y;
const RUNS = /\*+|_+|~+/gu;

/** Why the report is too much to read, or undefined. Lines count from 1. */
export function beyondReading(source: string): string | undefined {
  if (source.length > REPORT_LIMITS.chars) {
    return `needs Markdown of at most ${REPORT_LIMITS.chars} characters; outline one part at a time`;
  }
  const lines = source.split('\n');
  let items = 0;
  let lazy = 0;
  let contained = false;
  let markers = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as string;
    const at = `at line ${i + 1}`;
    if (line.trim() === '') {
      lazy = 0;
      contained = false;
      markers = 0;
      continue;
    }
    let depth = 0;
    MARKER.lastIndex = 0;
    for (let found = MARKER.exec(line); found !== null; found = MARKER.exec(line)) {
      depth += 1;
      if (found[1] !== '>') items += 1;
      if (depth > REPORT_LIMITS.lineDepth) return `nests quotes or lists too deeply ${at}`;
    }
    if (items > REPORT_LIMITS.listItems) {
      return `has more than ${REPORT_LIMITS.listItems} list items ${at}; outline one part at a time`;
    }
    if (depth > 0) contained = true;
    else if (contained) lazy += 1;
    if (lazy > REPORT_LIMITS.lazyLines) {
      return `continues a quote or list item over more than ${REPORT_LIMITS.lazyLines} unmarked lines ${at}; add a blank line`;
    }
    // A list item, heading or table row starts its own text.
    if (depth > 0 || /^[ \t]{0,3}[#|]/u.test(line)) markers = 0;
    markers += line.match(RUNS)?.length ?? 0;
    if (markers > REPORT_LIMITS.markers) {
      return `has too many emphasis markers in one passage ${at}`;
    }
  }
  return undefined;
}
