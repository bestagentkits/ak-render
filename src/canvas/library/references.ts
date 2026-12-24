/** Which tokens and assets the layers and tokens of a design still name. */
import { isTokenRef } from '../../design/dependencies.js';
import type {
  DesignDocument,
  DesignNode,
  InstanceNode,
  TextRun,
  TextStyle,
  Token,
} from '../../design/types.js';

export interface Named {
  tokens: Set<string>;
  assets: Set<string>;
}

/** Token names and asset ids (or font families) anywhere in `value`. */
export function namesIn(value: unknown, into: Named, assets: AssetNames): void {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const at = stack.pop();
    if (typeof at === 'string') {
      for (const id of assets.get(at) ?? []) into.assets.add(id);
      continue;
    }
    if (typeof at !== 'object' || at === null) continue;
    if (isTokenRef(at)) into.tokens.add(at.token);
    // Keys too: instance overrides and unknown fields may name an asset by key.
    for (const [key, item] of Object.entries(at)) {
      for (const id of assets.get(key) ?? []) into.assets.add(id);
      stack.push(item);
    }
  }
}

/** Asset ids and font families, each leading to the assets it can mean. */
export type AssetNames = ReadonlyMap<string, readonly string[]>;

export function assetNames(doc: DesignDocument): AssetNames {
  const names = new Map<string, string[]>();
  const add = (name: string, id: string) => {
    const found = names.get(name);
    if (found) found.push(id);
    else names.set(name, [id]);
  };
  for (const [id, asset] of Object.entries(doc.assets ?? {})) {
    add(id, id);
    // Every weight and slant of a family goes with its name.
    if (asset.family !== undefined) add(asset.family, id);
  }
  return names;
}

/** Whether a layer refers to the asset `id` itself, not only to its family. */
export function namesAsset(node: DesignNode, id: string): boolean {
  const into: Named = { tokens: new Set(), assets: new Set() };
  namesIn(node, into, new Map([[id, [id]]]));
  return into.assets.has(id);
}

/** `tokens` and everything they alias, in any mode. */
export function withAliases(
  tokens: Readonly<Record<string, Token>>,
  names: Iterable<string>,
): Set<string> {
  const out = new Set<string>();
  const stack = [...names];
  while (stack.length > 0) {
    const name = stack.pop() as string;
    if (out.has(name)) continue;
    out.add(name);
    const token = Object.hasOwn(tokens, name) ? tokens[name] : undefined;
    for (const value of [token?.value, ...Object.values(token?.modes ?? {})])
      if (isTokenRef(value)) stack.push(value.token);
  }
  return out;
}

export function namedBy(nodes: Iterable<DesignNode>, assets: AssetNames): Named {
  const into: Named = { tokens: new Set(), assets: new Set() };
  for (const node of nodes) namesIn(node, into, assets);
  return into;
}

/**
 * The tokens and assets that layers and the tokens `staying` still name, walked
 * until nothing more is found: a kept token keeps what it names.
 */
export function stillNamed(
  nodes: Iterable<DesignNode>,
  tokens: Readonly<Record<string, Token>>,
  staying: Iterable<string>,
  assets: AssetNames,
): Named {
  const found = namedBy(nodes, assets);
  const kept = new Set(staying);
  const stack = [...kept, ...found.tokens];
  const walked = new Set<string>();
  while (stack.length > 0) {
    const name = stack.pop() as string;
    if (walked.has(name) || !Object.hasOwn(tokens, name)) continue;
    walked.add(name);
    const into: Named = { tokens: new Set(), assets: found.assets };
    namesIn(tokens[name], into, assets);
    for (const next of into.tokens) {
      found.tokens.add(next);
      stack.push(next);
    }
  }
  return found;
}

/**
 * The assets the fields that reference assets name: pictures by id, and fonts
 * by family wherever a text style or a font token gives one. A word that only
 * happens to equal an id or a family takes nothing with it.
 */
export function referencedAssets(
  nodes: Iterable<DesignNode>,
  tokens: Iterable<Token>,
  doc: DesignDocument,
): Set<string> {
  const families = new Map<string, string[]>();
  for (const [id, { family }] of Object.entries(doc.assets ?? {})) {
    if (family === undefined) continue;
    const held = families.get(family);
    if (held) held.push(id);
    else families.set(family, [id]);
  }
  const out = new Set<string>();
  const picture = (id: unknown) => {
    if (typeof id === 'string' && Object.hasOwn(doc.assets ?? {}, id)) out.add(id);
  };
  const font = (family: unknown) => {
    // Every weight and slant of a family goes with its name.
    if (typeof family === 'string') for (const id of families.get(family) ?? []) out.add(id);
  };
  const styled = (held: { textStyle?: TextStyle; runs?: TextRun[] }) => {
    font(held.textStyle?.fontFamily);
    for (const run of held.runs ?? []) font(run.textStyle?.fontFamily);
  };
  for (const node of nodes) {
    // Fields of whichever kind of layer this is.
    const fields = node as unknown as {
      asset?: string;
      preview?: string;
      textStyle?: TextStyle;
      runs?: TextRun[];
      overrides?: InstanceNode['overrides'];
      nested?: InstanceNode['nested'];
      orphaned?: InstanceNode['orphaned'];
    };
    picture(fields.asset);
    picture(fields.preview);
    styled(fields);
    for (const { override } of [
      ...Object.values(fields.overrides ?? {}).map((o) => ({ override: o })),
      ...(fields.nested ?? []),
      ...(fields.orphaned ?? []),
    ]) {
      picture(override.asset);
      styled(override);
    }
  }
  for (const token of tokens)
    if (token.type === 'font')
      for (const value of [token.value, ...Object.values(token.modes ?? {})]) font(value);
  return out;
}
