/** Which fonts text names, and how the faces a design carries are told apart and ordered. */
import { resolveTokens } from './resolve.js';
import type { Asset, DesignDocument, TextRun } from './types.js';

/** The family a text style names, its token resolved. */
export function familyOf(doc: DesignDocument, style: unknown): string | undefined {
  return (resolveTokens(doc, style) as { fontFamily?: string } | undefined)?.fontFamily;
}

/** The families the runs of a list name. */
export function runFamilies(doc: DesignDocument, runs: unknown): string[] {
  const out = new Set<string>();
  for (const run of (runs ?? []) as TextRun[]) {
    const family = familyOf(doc, run.textStyle);
    if (family !== undefined) out.add(family);
  }
  return [...out];
}

/** What tells one face of a family from another, whatever id its asset has. */
export const faceKey = (asset: Asset): string =>
  `${asset.fontStyle} ${asset.weight} ${asset.sha256} ${asset.size}`;
