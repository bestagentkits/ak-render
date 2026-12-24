/**
 * `@font-face` rules of several drawings on one page or deck. Drawings that use
 * the same font files declare the same family but each only the faces it uses,
 * so a family keeps every rule any of them declares, in an order that does not
 * depend on which drawing came first. Each rule is one line, and a licence
 * comment sorts before the rules it covers. Browser-safe.
 */

export function mergeFontFaces(into: Map<string, string>, from: ReadonlyMap<string, string>): void {
  for (const [family, rules] of from) {
    const lines = new Set([...(into.get(family)?.split('\n') ?? []), ...rules.split('\n')]);
    into.set(family, [...lines].sort().join('\n'));
  }
}
