/** The style of every position of a text: the block style with runs on top. */

import { DEFAULT_FONT_FAMILY } from '../../design/default-font.js';
import type { TextStyle } from '../../design/types.js';
import type { DiagnosticCollector } from './diagnostics.js';
import type {
  FontMetrics,
  FontRegistry,
  FontSubstitution,
  ResolvedTextStyle,
  TextBlock,
} from './types.js';

export const TEXT_DEFAULTS = {
  fontSize: 16,
  fontWeight: 400,
  lineHeight: 1.4,
  letterSpacing: 0,
} as const;

export interface Segment {
  style: ResolvedTextStyle;
  face: FontMetrics;
}

export interface Styles {
  /** The style at a UTF-16 offset; offsets must not go backwards between calls. */
  at(offset: number): Segment;
  substitutions: FontSubstitution[];
}

export function createStyles(
  block: TextBlock,
  fonts: FontRegistry,
  report: DiagnosticCollector,
): Styles {
  const substitutions = new Map<string, FontSubstitution>();
  const runs = block.runs ?? [];
  const cache = new Map<TextStyle | undefined, Segment>();

  const resolve = (run: TextStyle | undefined, start: number, end: number): Segment => {
    const merged: TextStyle = { ...block.textStyle, ...run };
    const literal = <T extends string | number>(value: unknown): T | undefined => {
      if (typeof value === 'object' && value !== null)
        report.add('unresolved-token', 'a token was not resolved; the default is used', start, end);
      return typeof value === 'object' ? undefined : (value as T | undefined);
    };
    const finite = (value: unknown, fallback: number, min: number, max: number): number => {
      const n = literal<number>(value);
      return typeof n === 'number' && Number.isFinite(n)
        ? Math.min(max, Math.max(min, n))
        : fallback;
    };
    const family = literal<string>(merged.fontFamily) ?? DEFAULT_FONT_FAMILY;
    const weight = finite(merged.fontWeight, TEXT_DEFAULTS.fontWeight, 1, 1000);
    const italic = merged.italic === true;
    const { face, substitution } = fonts.resolve(family, weight, italic);
    if (substitution) {
      substitutions.set(`${substitution.requested}|${substitution.used}`, substitution);
      report.add(
        'font-substituted',
        `"${substitution.requested}" is not available; "${substitution.used}" is used`,
        start,
        end,
      );
    }
    if (italic && !face.italic)
      report.add('no-italic-face', `"${face.family}" has no italic; it is set upright`, start, end);
    if (weight < face.weightMin || weight > face.weightMax)
      report.add('weight-unavailable', `"${face.family}" has no weight ${weight}`, start, end);
    if (!face.rights.editable)
      report.add(
        'font-embedding-restricted',
        `"${face.family}" may not be embedded ${face.rights.print ? 'in editable files' : 'in any export'}`,
        start,
        end,
      );
    const color = literal<string>(merged.color);
    return {
      face,
      style: {
        family: face.family,
        faceId: face.id,
        fontSize: finite(merged.fontSize, TEXT_DEFAULTS.fontSize, 1, 10_000),
        fontWeight: Math.min(face.weightMax, Math.max(face.weightMin, weight)),
        italic: italic && face.italic,
        lineHeight: finite(merged.lineHeight, TEXT_DEFAULTS.lineHeight, 0.1, 20),
        letterSpacing: finite(merged.letterSpacing, TEXT_DEFAULTS.letterSpacing, -1000, 1000),
        ...(color === undefined ? {} : { color }),
        decoration: merged.decoration ?? 'none',
      },
    };
  };

  let next = 0;
  return {
    at(offset) {
      while (next < runs.length && (runs[next]?.end ?? 0) <= offset) next += 1;
      const run = runs[next];
      const inside = run && run.start <= offset ? run : undefined;
      let found = cache.get(inside?.textStyle);
      if (!found) {
        found = resolve(
          inside?.textStyle,
          inside?.start ?? offset,
          inside?.end ?? block.text.length,
        );
        cache.set(inside?.textStyle, found);
      }
      return found;
    },
    get substitutions() {
      return [...substitutions.values()];
    },
  };
}
