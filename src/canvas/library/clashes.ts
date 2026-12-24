/**
 * Where what a release brings cannot stand beside what the design keeps as its
 * own. The design's tokens are never changed: what arrives takes the value the
 * release itself gives it instead.
 */
import { dependencyGraph, findCycles, isTokenRef } from '../../design/dependencies.js';
import { resolveToken } from '../../design/resolve.js';
import type { DesignDocument, DesignNode, Token } from '../../design/types.js';
import { isPlainObject } from '../../json.js';

export interface Inlined {
  /** The token that arrives with a literal, or the layer whose reference did. */
  id: string;
  /** The design's token a layer would have named. */
  token?: string;
  reason: 'alias-cycle' | 'token-type';
}

type Tokens = Record<string, Token>;

/** What a token stands for among the release's own, in no mode or in one. */
const literal = (release: Tokens, name: string, mode?: string) =>
  resolveToken(
    { tokens: release, ...(mode === undefined ? {} : { mode }) } as DesignDocument,
    name,
  );

/** The token with every reference replaced by what the release gives it. */
function flattened(release: Tokens, name: string): Token | undefined {
  const modes = new Set<string>();
  const seen = new Set<string>();
  const follow = (at: string) => {
    const token = Object.hasOwn(release, at) ? release[at] : undefined;
    if (!token || seen.has(at)) return;
    seen.add(at);
    for (const mode of Object.keys(token.modes ?? {})) modes.add(mode);
    for (const value of [token.value, ...Object.values(token.modes ?? {})])
      if (isTokenRef(value)) follow(value.token);
  };
  follow(name);
  const value = literal(release, name);
  const each = [...modes].sort().map((mode) => [mode, literal(release, name, mode)] as const);
  if (value === undefined || each.some(([, held]) => held === undefined)) return undefined;
  const { type } = release[name] as Token;
  return {
    type,
    value,
    ...(each.length > 0 ? { modes: Object.fromEntries(each) as NonNullable<Token['modes']> } : {}),
  };
}

/**
 * Arriving aliases that would close a loop through a token the design keeps, or
 * name one of another type, as literals. `tokens` is the design's map as it
 * would be; `arriving` the names in it that hold what the release says.
 */
export function unclashAliases(
  tokens: Tokens,
  arriving: ReadonlySet<string>,
  release: Tokens,
): Map<string, { token: Token; reason: Inlined['reason'] }> {
  const out = new Map<string, { token: Token; reason: Inlined['reason'] }>();
  const held: Tokens = { ...tokens };
  const open = new Set(arriving);
  for (;;) {
    const bad = new Map<string, Inlined['reason']>();
    for (const name of open) {
      const token = held[name] as Token;
      for (const value of [token.value, ...Object.values(token.modes ?? {})]) {
        if (!isTokenRef(value) || !Object.hasOwn(held, value.token)) continue;
        if (held[value.token]?.type !== token.type) bad.set(name, 'token-type');
      }
    }
    for (const cycle of findCycles(dependencyGraph({ tokens: held, nodes: {} } as never)))
      for (const [i, key] of cycle.entries()) {
        const from = key.slice('token:'.length);
        const to = (cycle[(i + 1) % cycle.length] as string).slice('token:'.length);
        if (open.has(from) && !open.has(to)) bad.set(from, 'alias-cycle');
      }
    let changed = false;
    for (const [name, reason] of bad) {
      open.delete(name);
      const token = flattened(release, name);
      if (!token) continue;
      held[name] = token;
      out.set(name, { token, reason });
      changed = true;
    }
    if (!changed) return out;
  }
}

/**
 * Give the layers that name one of `names` the release's literal, where the
 * design's own token of that name is of another type. Returns what was done.
 */
export function inlineTokens(
  nodes: Record<string, DesignNode>,
  ids: Iterable<string>,
  names: ReadonlySet<string>,
  release: Tokens,
): Inlined[] {
  const done: Inlined[] = [];
  if (names.size === 0) return done;
  for (const id of ids) {
    const used = new Set<string>();
    const walk = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(walk);
      if (!isPlainObject(value)) return value;
      if (isTokenRef(value) && names.has(value.token)) {
        const found = literal(release, value.token);
        if (found === undefined) return value;
        used.add(value.token);
        return found;
      }
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    };
    const node = walk(nodes[id]) as DesignNode;
    if (used.size === 0) continue;
    nodes[id] = node;
    for (const token of [...used].sort()) done.push({ id, token, reason: 'token-type' });
  }
  return done;
}
