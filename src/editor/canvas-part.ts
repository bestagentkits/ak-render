/**
 * The part of an editable page's compiler that draws canvas frames. It follows
 * the compiler in one script. A page is compiled with it only when the page, or
 * the history it carries, has a frame; rebuilding a page never takes it away,
 * because History or a draft can bring the frame back.
 */

// Joined at run time, so that the compiler's own code never holds the mark.
export const CANVAS_PART = ['/*! ak', 'canvas frame drawing */'].join('-');

/** The compiler without the part that draws canvas frames. */
export function withoutCanvasPart(compiler: string): string {
  const at = compiler.indexOf(`\n${CANVAS_PART}\n`);
  return at < 0 ? compiler : compiler.slice(0, at);
}

/** True when a value, such as a page's history, holds a canvas frame block. */
export function holdsFrame(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  if ((value as { type?: unknown }).type === 'canvas-frame') return true;
  return Object.values(value).some(holdsFrame);
}
