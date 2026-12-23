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
  /^\[(?!\^(?:\\[\s\S]|[^\\\] \t\n[])+\]:)(?:\\[\s\S]|[^\\[\]]){0,999}\]:[ \t]*\n?[ \t]*(?:<(?:\\[^\n]|[^<>\\\n])*>|[^ \t\n<][^ \t\n]*)(?:[ \t]*(?:\n|$)|[ \t]+["'(])/u;
/** The most a label and a destination take, over all their lines. */
const REACH = 1200;

/** A fence at the margin opens code wherever the parser is, HTML aside. */
const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})/u;
/** A fence set in from the margin, which may or may not be one. */
const INDENTED_FENCE = /^ {1,3}(?:```|~~~)/u;
const CLOSING = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;
/** Where HTML that runs past blank lines begins, and what ends it. */
const RAW: readonly [RegExp, RegExp][] = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?=[\s>]|$)/iu, /<\/(?:script|pre|style|textarea)>/iu],
  [/^ {0,3}<!--/u, /-->/u],
  [/^ {0,3}<\?/u, /\?>/u],
  [/^ {0,3}<!\[CDATA\[/u, /\]\]>/u],
  [/^ {0,3}<![A-Za-z]/u, />/u],
];

/**
 * Which lines are code in a fence at the margin. It stops telling, for the rest
 * of the text, at the first fence that HTML or an indent leaves in doubt.
 */
function fenced(lines: readonly string[]): boolean[] {
  const code: boolean[] = [];
  let fence = '';
  let raw: RegExp | undefined;
  let html = false;
  for (const line of lines) {
    if (fence !== '') {
      code.push(true);
      const closing = CLOSING.exec(line)?.[1];
      if (closing?.startsWith(fence)) fence = '';
      continue;
    }
    code.push(false);
    if (FENCE.test(line) || INDENTED_FENCE.test(line)) {
      if (raw !== undefined || html || INDENTED_FENCE.test(line)) break;
      fence = (FENCE.exec(line) as RegExpExecArray)[1] as string;
      continue;
    }
    if (raw === undefined) {
      const start = RAW.find(([opening]) => opening.test(line));
      if (start !== undefined) raw = start[1];
      else if (/^ {0,3}</u.test(line)) html = true;
    }
    if (raw?.test(line)) raw = undefined;
    if (/^[ \t]*$/u.test(line)) html = false;
  }
  return code;
}

/** Whether each line starts a link definition. */
export function definitionLines(lines: readonly string[]): boolean[] {
  const code = fenced(lines);
  const bare = lines.map((line, index) =>
    line.slice(PREFIX.exec(index === 0 ? line.replace(/^\uFEFF/u, '') : line)?.[0].length ?? 0),
  );
  return bare.map((first, index) => {
    if (code[index] || !first.startsWith('[')) return false;
    let text = first;
    // Its label or destination may go on; a new label cannot be part of this one.
    for (let next = index + 1; next < bare.length && text.length < REACH; next += 1) {
      const more = bare[next] as string;
      if (more === '') break;
      text += `\n${more}`;
      if (more.includes(']') || more.startsWith('[') || /\]:[ \t]*$/u.test(first)) break;
    }
    return DEFINITION.test(text);
  });
}
