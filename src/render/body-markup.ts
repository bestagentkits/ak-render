/**
 * Finding the compiler's own markup in a compiled body, for a sheet that only
 * some variants need. Authored text has `<` and `>` escaped but keeps its
 * quotes, so a literal such as `class="ak-kind"` can sit in a paragraph; only
 * one inside a tag turns a sheet on.
 */
export function holdsMarkup(body: string, markup: string): boolean {
  for (let at = body.indexOf(markup); at >= 0; at = body.indexOf(markup, at + 1)) {
    if (body.lastIndexOf('<', at) > body.lastIndexOf('>', at)) return true;
  }
  return false;
}
