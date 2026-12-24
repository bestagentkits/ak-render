/** Font families a library names and neither it nor the design supplies. */
import { isTokenRef } from '../../design/dependencies.js';
import { subtreeIds } from '../../design/tree.js';
import type { DesignDocument, Token } from '../../design/types.js';
import { BUNDLED_FACES } from '../text/fonts.js';
import type { Embedded } from './embed.js';
import { withAliases } from './references.js';
import type { Library } from './types.js';

/** Names that ask for whatever the system has, not for a file. */
const GENERIC = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'math',
  'emoji',
]);

/** Every `fontFamily` anywhere in `value`: the names, and the tokens that hold names. */
function asked(value: unknown, families: Set<string>, tokens: Set<string>): void {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const at = stack.pop();
    if (typeof at !== 'object' || at === null) continue;
    for (const [key, item] of Object.entries(at)) {
      if (key !== 'fontFamily') stack.push(item);
      else if (typeof item === 'string') families.add(item);
      else if (isTokenRef(item)) tokens.add(item.token);
    }
  }
}

export function fontsNotSupplied(
  library: Library,
  roots: readonly string[],
  embedded: Embedded,
  design: DesignDocument,
): string[] {
  const families = new Set<string>();
  const tokens = new Set<string>(
    Object.entries(library.tokens ?? {})
      .filter(([, token]) => token.type === 'font')
      .map(([name]) => name),
  );
  const taken = { children: embedded.roots, nodes: embedded.nodes } as unknown as DesignDocument;
  for (const root of roots)
    for (const id of subtreeIds(taken, root)) asked(embedded.nodes[id], families, tokens);
  const held: Readonly<Record<string, Token>> = design.tokens ?? {};
  for (const name of withAliases(held, tokens)) {
    const token = Object.hasOwn(held, name) ? held[name] : undefined;
    for (const value of [token?.value, ...Object.values(token?.modes ?? {})])
      if (typeof value === 'string') families.add(value);
  }
  const supplied = new Set<string>(Object.values(design.assets ?? {}).map((a) => String(a.family)));
  for (const { family } of BUNDLED_FACES) supplied.add(family).add(family.replace(/^AK /, ''));
  return [...families]
    .filter((family) => !supplied.has(family) && !GENERIC.has(family.toLowerCase()))
    .sort();
}
