/**
 * What of a Markdown report a reader of it sees: without front matter and
 * without HTML comments, which authors use for notes to themselves.
 */

import { parse } from 'yaml';
import { isPlainObject } from '../../json.js';

function withoutFrontMatter(source: string): string {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u.exec(
    source,
  );
  if (match === null) return source;
  try {
    // A rule followed by prose is not front matter; a mapping of fields is.
    return isPlainObject(parse(match[1] as string)) ? source.slice(match[0].length) : source;
  } catch {
    return source;
  }
}

/**
 * Comments removed, except where they are quoted as code. One that is never
 * closed hides the rest, so that nothing meant to be hidden is shown.
 */
function withoutComments(source: string): { text: string; unclosed: boolean } {
  const out: string[] = [];
  let fence: string | undefined;
  let hidden = false;
  for (const line of source.split(/\r?\n/u)) {
    const marker = hidden ? undefined : /^[ \t]*(```|~~~)/u.exec(line)?.[1];
    if (marker !== undefined && (fence === undefined || fence === marker)) {
      fence = fence === undefined ? marker : undefined;
      out.push(line);
      continue;
    }
    if (fence !== undefined) {
      out.push(line);
      continue;
    }
    let kept = '';
    let at = 0;
    while (at < line.length) {
      if (hidden) {
        const end = line.indexOf('-->', at);
        if (end < 0) break;
        hidden = false;
        at = end + 3;
        continue;
      }
      // Whichever comes first: a whole code span, or the start of a comment.
      const next = /(`+)[\s\S]*?\1|<!--/u.exec(line.slice(at));
      if (next === null) {
        kept += line.slice(at);
        break;
      }
      const code = next[0] !== '<!--';
      kept += line.slice(at, at + next.index + (code ? next[0].length : 0));
      at += next.index + next[0].length;
      hidden = !code;
    }
    out.push(kept);
  }
  return { text: out.join('\n'), unclosed: hidden };
}

export const visibleReport = (source: string): { text: string; unclosed: boolean } =>
  withoutComments(withoutFrontMatter(source));
