/** Turns a text into measured grapheme clusters. */

import { graphemeBoundaries } from '../../graphemes.js';
import {
  BIDI_CONTROL,
  HIDDEN,
  IGNORABLE,
  JOINING,
  LONE_SURROGATE,
  MARK,
  NEWLINE,
  NONSPACING,
  SPACE,
  SPECIAL_SPACE,
  WIDE,
} from './characters.js';
import type { DiagnosticCollector } from './diagnostics.js';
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
  /** A special space: its width is set, and nothing is drawn for it. */
  gap?: true;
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

/** Ems of the spaces defined as a share of the em; U+2000 to U+2006, U+2009, U+200A. */
const EM_SHARE: Record<number, number> = {
  8192: 2,
  8193: 1,
  8194: 2,
  8195: 1,
  8196: 3,
  8197: 4,
  8198: 6,
  8201: 5,
  8202: 16,
};

/**
 * The width a browser's shaper gives a space a face has no glyph for, in font
 * units. The bundled subsets disagree on the few they do have, which would let
 * the neighbouring letters decide the width, so those are not used either.
 */
function spaceWidth(code: number, { face, style }: Segment): number | undefined {
  const own = (c: number) => face.advance(c, style.fontWeight);
  if (face.source !== 'bundled' && own(code) !== undefined) return undefined;
  const space = own(0x20);
  const share = EM_SHARE[code];
  if (share !== undefined) return Math.floor((face.unitsPerEm + Math.floor(share / 2)) / share);
  if (space === undefined) return undefined;
  if (code === 0x202f) return Math.floor(space / 2);
  // A figure space is as wide as a digit, a punctuation space as a period.
  return own(code === 0x2007 ? 0x30 : 0x2e) ?? space;
}

/** U+2011 as a hyphen the face does have, so that no other font draws it. */
function hyphens(shaped: string, { face, style }: Segment): string {
  if (!shaped.includes('\u2011') || face.advance(0x2011, style.fontWeight) !== undefined)
    return shaped;
  const hyphen = face.advance(0x2010, style.fontWeight) === undefined ? '-' : '\u2010';
  return shaped.replaceAll('\u2011', hyphen);
}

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
      const clean = source.replace(HIDDEN, '').replace(LONE_SURROGATE, '\ufffd').normalize('NFC');
      if (clean === '') {
        out.push(base);
        continue;
      }
      const kind = SPACE.test(source) ? 'space' : 'text';
      const width = SPECIAL_SPACE.test(clean)
        ? spaceWidth(clean.codePointAt(0) as number, segment)
        : undefined;
      if (width !== undefined) {
        const advance = Math.max(0, width * scale + style.letterSpacing);
        out.push({ ...base, shaped: clean, kind, advance, gap: true });
        continue;
      }
      const shaped = hyphens(clean, segment);
      const { units, missing } = advanceOf(shaped, segment);
      if (missing)
        report.add('missing-glyph', `"${face.family}" has no glyph for this`, start, end);
      else if (JOINING.test(shaped))
        report.add(
          'joined-width-estimated',
          'joined letters are measured one by one; the drawn run is fitted to that width',
          start,
          end,
        );
      out.push({
        ...base,
        shaped,
        kind,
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
