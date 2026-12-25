/** Room inside a text frame, shared by the geometry and what measures its cards. */

/** Text insets inside a frame; adapters must use the same ones. */
export const TEXT_INSET = { x: 8, y: 4 } as const;
/** The widest a line of body text runs, in ems of its size: about 75 characters. */
export const PROSE_EM = 36;

/**
 * Whether a frame holds prose: the reading measure applies only where there is
 * room for some lines. A caption, footer or label uses the width of its frame.
 */
export const holdsProse = (height: number, size: number, lineHeight: number): boolean =>
  height - 2 * TEXT_INSET.y >= 3 * size * lineHeight;

/**
 * The width the words of a line get, as the stylesheet draws it: what is left of
 * `inner` beside the margin of its list level, kept to the reading measure where
 * `capped`, less the space for a bullet or number.
 */
export const lineRoom = (
  inner: number,
  size: number,
  { margin = 0, pad = 0, capped = false } = {},
): number => Math.min(inner - margin, capped ? PROSE_EM * size : Number.POSITIVE_INFINITY) - pad;
/** Indent of one list level, in multiples of the font size. */
export const LIST_INDENT = 1.2;
