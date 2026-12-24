/** Putting a reviewed token file into a design. The file is untrusted input. */
import type { Command } from '../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { scanJson } from '../../design/parse.js';
import type { DesignDocument, Token } from '../../design/types.js';
import { isPlainObject } from '../../json.js';
import { jsonEqual } from '../../spec/json-patch.js';
import { TOKEN_SCAN_LIMITS, TOKEN_SET_KIND } from './token-scan.js';
import { tokenProblem } from './token-values.js';

export type TokenSetResult =
  | { ok: true; tokens: Record<string, Token>; sources: Record<string, string> }
  | { ok: false; message: string };

export function parseTokenSet(text: string): TokenSetResult {
  const refuse = (message: string): TokenSetResult => ({ ok: false, message });
  if (text.length > DESIGN_LIMITS.sourceLength) return refuse('the token file is too large');
  if (scanJson(text).problem) return refuse('duplicate keys, or too large or deep');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse('not valid JSON');
  }
  if (!isPlainObject(value) || value.kind !== TOKEN_SET_KIND || value.version !== 1)
    return refuse(`not a token file: kind must be ${TOKEN_SET_KIND}, version 1`);
  if (!isPlainObject(value.tokens)) return refuse('the token file has no tokens object');
  const entries = Object.entries(value.tokens);
  if (entries.length > TOKEN_SCAN_LIMITS.tokens) return refuse('too many tokens');
  const tokens: Array<[string, Token]> = [];
  const sources: Array<[string, string]> = [];
  for (const [name, entry] of entries) {
    if (!isPlainObject(entry)) return refuse('every token is an object');
    const { source, ...token } = entry;
    tokens.push([name, token as unknown as Token]);
    if (typeof source === 'string') sources.push([name, source.slice(0, 300)]);
  }
  // Built from entries, so a key such as `__proto__` stays a key.
  return { ok: true, tokens: Object.fromEntries(tokens), sources: Object.fromEntries(sources) };
}

export interface TokenApplication {
  commands: Command[];
  added: string[];
  replaced: string[];
  /** The design has its own value under this name, and it stays. */
  kept: string[];
  unchanged: string[];
}

export function applyTokens(
  doc: DesignDocument,
  tokens: Readonly<Record<string, Token>>,
  options: { replace?: boolean } = {},
): { ok: true; result: TokenApplication } | { ok: false; message: string } {
  const result: TokenApplication = {
    commands: [],
    added: [],
    replaced: [],
    kept: [],
    unchanged: [],
  };
  const merged = new Map(Object.entries(doc.tokens ?? {}));
  for (const [name, token] of Object.entries(tokens)) {
    const held = merged.get(name);
    if (held && jsonEqual(held, token)) result.unchanged.push(name);
    else if (held && !options.replace) result.kept.push(name);
    else {
      (held ? result.replaced : result.added).push(name);
      merged.set(name, token);
      result.commands.push({ type: 'setToken', name, token });
    }
  }
  const problem = tokenProblem(Object.fromEntries(merged));
  if (problem !== undefined) return { ok: false, message: problem };
  return { ok: true, result };
}
