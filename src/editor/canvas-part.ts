/**
 * The part of an editable page's compiler that draws canvas frames. It follows
 * the compiler in one script, and only a page that has a frame keeps it.
 */

// Joined at run time, so that the compiler's own code never holds the mark.
export const CANVAS_PART = ['/*! ak', 'canvas frame drawing */'].join('-');

/** The compiler without the part that draws canvas frames. */
export function withoutCanvasPart(compiler: string): string {
  const at = compiler.indexOf(`\n${CANVAS_PART}\n`);
  return at < 0 ? compiler : compiler.slice(0, at);
}
