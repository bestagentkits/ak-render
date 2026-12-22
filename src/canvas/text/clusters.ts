/** Turns a text into measured grapheme clusters. */
import {
  BIDI_CONTROL,
  HIDDEN,
  IGNORABLE,
  LONE_SURROGATE,
  MARK,
  NEWLINE,
  NONSPACING,
  RTL,
  SPACE,
  WIDE,
} from './characters.js';
import type { DiagnosticCollector } from './diagnostics.js';
import { graphemeBoundaries } from './graphemes.js';
import type { Segment, Styles } from './style.js';

export interface Cluster {
  start: number;
  end: number;
  /** The source characters of the cluster. */
  source: string;
  shaped: string;
  /** Pixels, letter spacing included. */
  advance: number;
  segment: Segment;
  kind: 'text' | 'space' | 'tab' | 'newline' | 'hidden';
  missing: boolean;
  /** Combining marks NFC could not compose, which may paint above or below. */
  stacked: { above: number; below: number };
}

/** Marks of a shaped cluster, split by where canonical ordering says they sit. */
function stacking(shaped: string): Cluster['stacked'] {
  const out = { above: 0, below: 0 };
  for (const char of shaped) {
    if (!NONSPACING.test(char)) continue;
    // Canonical ordering moves a mark of a lower class in front of the acute.
    if (`a\u0301${char}`.normalize('NFD').endsWith(char)) out.above += 1;
    else out.below += 1;
  }
  return out;
}

/** A tab is this many spaces wide; there are no tab stops. */
const TAB_SPACES = 4;

function advanceOf(shaped: string, segment: Segment): { units: number; missing: boolean } {
  const { face, style } = segment;
  let units = 0;
  let missing = false;
  for (const char of shaped) {
    if (IGNORABLE.test(char)) continue;
    const found = face.advance(char.codePointAt(0) as number, style.fontWeight);
    if (found === undefined) missing = true;
    else if (!NONSPACING.test(char)) units += found;
  }
  if (!missing) return { units, missing };
  // No glyph: estimate the whole cluster, since a fallback font shapes it as one.
  if (WIDE.test(shaped)) return { units: face.unitsPerEm, missing };
  const bases = [...shaped].filter((c) => !MARK.test(c) && !IGNORABLE.test(c)).length;
  return { units: 0.6 * Math.max(1, bases) * face.unitsPerEm, missing };
}

function checkSource(
  source: string,
  start: number,
  end: number,
  report: DiagnosticCollector,
): void {
  if (LONE_SURROGATE.test(source))
    report.add('lone-surrogate', 'half of a surrogate pair; drawn as U+FFFD', start, end);
  LONE_SURROGATE.lastIndex = 0;
  if (BIDI_CONTROL.test(source))
    report.add('bidi-control', 'a direction control is not applied or drawn', start, end);
  else if (/\p{Cc}/u.test(source) && !NEWLINE.test(source) && source !== '\t')
    report.add('control-character', 'a control character is not drawn', start, end);
  if (RTL.test(source))
    report.add('rtl-unsupported', 'right-to-left text is set left to right', start, end);
}

/** The clusters of `text`, each in the style of its first code unit. */
export function shapeClusters(
  text: string,
  styles: Styles,
  report: DiagnosticCollector,
  runStarts: ReadonlySet<number>,
): Cluster[] {
  const boundaries = graphemeBoundaries(text);
  const out: Cluster[] = [];
  const inside = new Set(runStarts);
  for (let i = 0; i + 1 < boundaries.length; i += 1) {
    const start = boundaries[i] as number;
    const end = boundaries[i + 1] as number;
    inside.delete(start);
    const source = text.slice(start, end);
    const segment = styles.at(start);
    const { style, face } = segment;
    const scale = style.fontSize / face.unitsPerEm;
    const base: Cluster = {
      start,
      end,
      source,
      shaped: '',
      advance: 0,
      segment,
      kind: 'hidden',
      missing: false,
      stacked: { above: 0, below: 0 },
    };
    checkSource(source, start, end, report);
    if (NEWLINE.test(source)) out.push({ ...base, kind: 'newline' });
    else if (source === '\t') {
      const space = face.advance(32, style.fontWeight) ?? face.unitsPerEm / 4;
      out.push({
        ...base,
        kind: 'tab',
        advance: Math.max(0, TAB_SPACES * (space * scale + style.letterSpacing)),
      });
    } else {
      const shaped = source.replace(HIDDEN, '').replace(LONE_SURROGATE, '\ufffd').normalize('NFC');
      if (shaped === '') {
        out.push(base);
        continue;
      }
      const { units, missing } = advanceOf(shaped, segment);
      if (missing)
        report.add('missing-glyph', `"${face.family}" has no glyph for this`, start, end);
      out.push({
        ...base,
        shaped,
        kind: SPACE.test(source) ? 'space' : 'text',
        advance: Math.max(0, units * scale + style.letterSpacing),
        missing,
        stacked: stacking(shaped),
      });
    }
  }
  for (const start of inside)
    if (start > 0 && start < text.length)
      report.add('run-splits-grapheme', 'a style run starts inside a character', start, start);
  return out;
}
