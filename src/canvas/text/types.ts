/**
 * Shared types of canvas typography. Browser-safe: nothing under this folder
 * except `node-fonts.ts` imports a Node built-in.
 *
 * All offsets are UTF-16 code units of the author's text, as in `TextRun`.
 * The stored text is never rewritten; `shaped` strings are for drawing only.
 */
import type { TextNode, TextRun, TextStyle } from '../../design/types.js';

/** What `layoutText` reads; a `TextNode` with its tokens resolved fits. */
export interface TextBlock {
  text: string;
  textStyle?: TextStyle | undefined;
  runs?: TextRun[] | undefined;
  align?: TextNode['align'] | undefined;
  verticalAlign?: TextNode['verticalAlign'] | undefined;
}

/** The box to set text in. No width means no wrapping; no height means no vertical overflow. */
export interface TextBox {
  width?: number | undefined;
  height?: number | undefined;
}

export interface EmbeddingRights {
  /** May the font bytes travel inside an editable package or SVG? */
  editable: boolean;
  /** May the font be embedded in a PDF or used to rasterise a PNG? */
  print: boolean;
  /** Recorded; AK never subsets, so it blocks nothing. */
  noSubsetting: boolean;
  /** Why something is refused. */
  reason?: 'restricted' | 'bitmap-only' | 'preview-print' | 'no-os2';
}

/** Measurements of one face, in font units. */
export interface FontMetrics {
  /** `bundled:<family>` or `asset:<sha256>`, followed by what a design declares for it. */
  id: string;
  family: string;
  source: 'bundled' | 'asset';
  unitsPerEm: number;
  /** Above the baseline, positive. */
  ascender: number;
  /** Below the baseline, positive. */
  descender: number;
  weightMin: number;
  weightMax: number;
  italic: boolean;
  rights: EmbeddingRights;
  /** How high and low any glyph may paint at a weight; `bottom` is positive below. */
  ink(weight: number): { top: number; bottom: number };
  /** `ink` is an estimate for this face, not measured from its outlines. */
  inkEstimated?: true;
  /** Advance width of a code point, or undefined when the face has no glyph. */
  advance(codePoint: number, weight: number): number | undefined;
}

export interface FontSubstitution {
  /** The family the author asked for. */
  requested: string;
  /** The family used to measure and draw. */
  used: string;
  reason: 'missing-family' | 'alias';
}

export interface FontMatch {
  face: FontMetrics;
  substitution?: FontSubstitution;
}

export interface FontRegistry {
  resolve(family: string | undefined, weight: number, italic: boolean): FontMatch;
  /** The face a fragment's `style.faceId` names. */
  face(id: string): FontMetrics | undefined;
}

export interface ResolvedTextStyle {
  /** The family of the face in use. */
  family: string;
  faceId: string;
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  lineHeight: number;
  letterSpacing: number;
  color?: string;
  decoration: 'none' | 'underline' | 'strikethrough';
}

export type TextDiagnosticCode =
  | 'missing-glyph'
  | 'font-substituted'
  | 'no-italic-face'
  | 'weight-unavailable'
  | 'font-embedding-restricted'
  | 'control-character'
  | 'bidi-control'
  | 'joined-width-estimated'
  | 'lone-surrogate'
  | 'run-splits-grapheme'
  | 'unresolved-token'
  | 'text-too-long'
  | 'overflow'
  | 'unsafe-link'
  | 'diagnostics-truncated';

export interface TextDiagnostic {
  code: TextDiagnosticCode;
  message: string;
  start: number;
  end: number;
}

/** A stretch of one line drawn with one style, as one positioned `<tspan>`. */
export interface TextFragment {
  start: number;
  end: number;
  /** Left edge, from the box's left edge. */
  x: number;
  /** Advance including letter spacing. */
  width: number;
  /**
   * The string to draw: NFC, without characters that must not be drawn.
   * The stored text keeps its own form.
   */
  shaped: string;
  style: ResolvedTextStyle;
  /** Reach of this run's glyphs above and below its line's baseline. */
  ink?: { above: number; below: number };
  /** Set right to left: `x` is still its left edge and `shaped` is in text order. */
  rtl?: true;
  /** True when the face has no glyph for it and the width is an estimate. */
  missing?: true;
  /** A tab: it takes space and draws nothing. */
  tab?: true;
  /** A special space set by width alone: it draws nothing. */
  gap?: true;
  /** Link target of the whole fragment, one a design accepts. */
  href?: string;
}

/** A place the caret can stand: a grapheme boundary and its x. */
export interface CaretStop {
  offset: number;
  x: number;
  /** The far edge of what follows this stop; set on text with right-to-left letters. */
  end?: number;
}

export interface TextLine {
  /** The source range of the line, trailing spaces and the break included. */
  start: number;
  end: number;
  /** End of the last character the caret can sit after on this line. */
  contentEnd: number;
  x: number;
  /** Top of the line box and the baseline, from the box's top edge. */
  top: number;
  height: number;
  baseline: number;
  /** Width without the spaces that hang past the end. */
  width: number;
  fragments: TextFragment[];
  stops: CaretStop[];
  /** `wrap` lines continue the same paragraph. */
  breakKind: 'hard' | 'wrap' | 'end';
}

export interface TextLayout {
  lines: TextLine[];
  /** Widest line and total height of the line boxes: what a hugging box would take. */
  width: number;
  height: number;
  /**
   * Where glyphs may be painted, which leaves the box when the line height is
   * tight (stacked Vietnamese marks). A renderer must not clip inside this.
   */
  ink: { top: number; bottom: number };
  overflow: { x: boolean; y: boolean };
  /** Ranges no face covers, merged. */
  missing: Array<{ start: number; end: number; text: string }>;
  substitutions: FontSubstitution[];
  diagnostics: TextDiagnostic[];
}

export type LayoutText = (block: TextBlock, box: TextBox, fonts: FontRegistry) => TextLayout;
