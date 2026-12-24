/**
 * `@font-face` rules of several drawings on one page or deck. Drawings that use
 * the same font files declare the same family but each only the faces it uses,
 * so a family keeps every rule any of them declares, each once. The order of a
 * drawing's rules is kept: where two rules cover one character the later wins,
 * so a bundled family's Vietnamese subset must stay after its Latin one.
 * Browser-safe.
 */

/** `held` with the new rules of `added`, each before the rule that follows it there. */
function merged(held: readonly string[], added: readonly string[]): string[] {
  const out = [...held];
  let next = out.length;
  for (const rule of [...added].reverse()) {
    const found = out.indexOf(rule);
    if (found >= 0) next = found;
    else out.splice(next, 0, rule);
  }
  return out;
}

export function mergeFontFaces(into: Map<string, string>, from: ReadonlyMap<string, string>): void {
  for (const [family, rules] of from)
    into.set(family, merged(into.get(family)?.split('\n') ?? [], rules.split('\n')).join('\n'));
}
