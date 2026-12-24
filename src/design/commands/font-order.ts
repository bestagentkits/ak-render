/**
 * The order to load the fonts of a design in. Loading stops at a budget shared
 * by all of them, so it takes first what locked text is set in, then what other
 * text is set in. Neither asset ids nor the order of keys decides, and fonts
 * added for other text cannot push out a face a style lock holds.
 */
import { DEFAULT_FONT_FAMILY } from '../default-font.js';
import { faceKey, familyOf, runFamilies } from '../font-faces.js';
import { childIds, nodeOf } from '../tree.js';
import type { Asset, DesignDocument, PathOverride } from '../types.js';
import { ownLocks } from './locks.js';

/** Layers a style lock covers, the definitions that locked instances show included. */
export function styleLockedLayers(doc: DesignDocument): Set<string> {
  const covered = new Set<string>();
  const pending = Object.values(doc.nodes ?? {})
    .filter((node) => ownLocks(node).includes('style'))
    .map((node) => node.id);
  while (pending.length > 0) {
    const id = pending.pop() as string;
    const node = nodeOf(doc, id);
    if (!node || covered.has(id)) continue;
    covered.add(id);
    // One at a time: a spread of a large child list overflows the stack.
    for (const child of childIds(node)) pending.push(child);
    if (node.type === 'instance') pending.push(node.component as string);
  }
  return covered;
}

/** 0 for a family locked text is set in, 1 for any other that text is set in. */
function ranks(doc: DesignDocument): Map<string, number> {
  const locked = styleLockedLayers(doc);
  const out = new Map<string, number>();
  const lists = new Map<unknown, string[]>();
  const use = (rank: number, style: unknown, runs: unknown) => {
    let named = lists.get(runs);
    if (!named) {
      named = runFamilies(doc, runs);
      lists.set(runs, named);
    }
    for (const family of [familyOf(doc, style) ?? DEFAULT_FONT_FAMILY, ...named])
      out.set(family, Math.min(rank, out.get(family) ?? rank));
  };
  for (const node of Object.values(doc.nodes ?? {})) {
    const rank = locked.has(node.id) ? 0 : 1;
    if (node.type === 'text') use(rank, node.textStyle, node.runs);
    if (node.type !== 'instance') continue;
    const patches = [
      ...Object.values((node.overrides ?? {}) as Record<string, object>),
      ...((node.nested ?? []) as PathOverride[]).map((entry) => entry.override),
    ];
    for (const patch of patches) {
      const { textStyle, runs } = patch as { textStyle?: unknown; runs?: unknown };
      if (textStyle !== undefined || runs !== undefined) use(rank, textStyle, runs);
    }
  }
  return out;
}

/** Font assets with their ids, in loading order. */
export function fontLoadOrder(doc: DesignDocument): Array<[string, Asset]> {
  const used = ranks(doc);
  return Object.entries(doc.assets ?? {})
    .filter(([, asset]) => asset.mime.startsWith('font/'))
    .map(([id, asset]) => {
      const family = String(asset.family);
      // Of two copies of one face, the one that carries its bytes comes first.
      const key = `${used.get(family) ?? 2}\0${family}\0${faceKey(asset)}\0${asset.data ? 0 : 1}`;
      return { key, entry: [id, asset] as [string, Asset] };
    })
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ entry }) => entry);
}
