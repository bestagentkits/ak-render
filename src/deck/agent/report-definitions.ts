/**
 * The lines the parser can read as the start of a link definition, which cost
 * it far more to go back over than lines of text do. Found line by line, ahead
 * of the parser: where this cannot tell, a line counts as one.
 */

/** Quote, list and footnote markers, with the space around them. */
const PREFIX =
  /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t])|\[\^(?:\\[\s\S]|[^\\\] \t[])+\]:))*[ \t]*/u;
/**
 * A label, its destination, then the end of the line or the start of a title.
 * `[^` and a label without a space is a footnote, counted as a marker.
 */
const DEFINITION =
  /^\[(?!\^(?:\\[\s\S]|[^\\\] \t\n[])+\]:)(?:\\[\s\S]|[^\\[\]]){0,999}\]:[ \t]*(?:\n[ \t]*)?(?:<(?:\\[^\n]|[^<>\\\n])*>|[^ \t\n<][^ \t\n]*)(?:[ \t]*(?:\n|$)|[ \t]+["'(])/u;
/** The most a label and a destination take, over all their lines. */
const REACH = 1200;
/** What a label reads up to its first bracket that is not escaped. */
const BRACKET = /^(?:\\[\s\S]|[^\\[\]])*[[\]]/u;

/** Where that bracket stands, or -1. */
const bracket = (text: string) => (BRACKET.exec(text)?.[0].length ?? 0) - 1;

/** Where the markers of a line end. */
const marked = (line: string, first: boolean) =>
  PREFIX.exec(first ? line.replace(/^\uFEFF/u, '') : line)?.[0].length ?? 0;

/** The line as text of its paragraph: what began a definition is a letter. */
export function defused(line: string, index: number): string {
  const at = line.indexOf('[', marked(line, index === 0));
  return at < 0 ? line : `${line.slice(0, at)}x${line.slice(at + 1)}`;
}

/** Whether each line starts a link definition, code or not. */
export function definitionLines(lines: readonly string[]): boolean[] {
  const bare = lines.map((line, index) => line.slice(marked(line, index === 0)));
  return bare.map((first, index) => {
    if (!first.startsWith('[')) return false;
    let text = first;
    const opened = bracket(first.slice(1));
    let close = opened < 0 ? -1 : opened + 1;
    let destined = false;
    // Its label goes on to a bracket, and its destination may stand below.
    for (let next = index + 1; next < bare.length && text.length < REACH; next += 1) {
      if (close >= 0) {
        if (destined || !/^\]:[ \t]*$/u.test(text.slice(close))) break;
        destined = true;
      }
      // A marker that cannot interrupt a paragraph is text of it.
      const more = bare[next] || (lines[next] as string).trim();
      if (more === '') break;
      const found = close < 0 ? bracket(more) : -1;
      if (found >= 0) close = text.length + 1 + found;
      text += `\n${more}`;
    }
    return DEFINITION.test(text);
  });
}
