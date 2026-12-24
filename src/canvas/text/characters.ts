/** Character classes that decide what is drawn, how wide it is and where a line may break. */

export const NEWLINE = /^(?:\r\n|[\n\r\v\f\u0085\u2028\u2029])$/;
/** Breakable spaces; they hang past the end of a wrapped line. */
export const SPACE = /^[ \t\u1680\u2000-\u2006\u2008-\u200a\u205f\u3000]/;
/**
 * Spaces of a fixed share of the em, or of another character's width, which
 * most faces have no glyph for. NFC turns U+2000 and U+2001 into U+2002 and U+2003.
 */
export const SPECIAL_SPACE = /^[\u2000-\u200a\u202f]$/;
/** Characters that forbid a break on either side. */
export const GLUE = /[\u00a0\u2007\u2011\u202f\u2060\ufeff]/;
export const HYPHEN = /[-\u2010\u2013\u2014]$/;
export const BIDI_CONTROL = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
export const RTL =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;
/** Letters whose form, and so width, depends on the letters they join. */
export const JOINING =
  /(?=\p{L})[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Adlam}]/u;
/** Never drawn: controls, format characters that only steer layout, and noncharacters. */
export const HIDDEN =
  /[\p{Cc}\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufffe\uffff]/gu;
export const LONE_SURROGATE = /\p{Surrogate}/gu;
/** Drawn when a font has them, but never given an advance of their own. */
export const IGNORABLE = /\u200c|\u200d|[\ufe00-\ufe0f]|[\u{e0000}-\u{e0fff}]/u;
export const MARK = /\p{M}/u;
export const LETTER = /\p{L}/u;

/** Wide characters: a line may break around them and a missing one takes one em. */
export const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uff60\p{Emoji_Presentation}\p{Regional_Indicator}]|\p{Extended_Pictographic}\ufe0f/u;
/** Marks that take no advance of their own, as a browser's shaper has it. */
export const NONSPACING = /[\p{Mn}\p{Me}]/u;
