/**
 * Assets nothing uses are left out of what leaves the machine: a removed
 * picture stays in the design file's asset table, and must not travel with it.
 * The design file itself is never changed.
 */
import { DEFAULT_FONT_FAMILY } from '../../design/default-font.js';
import type { DesignDocument } from '../../design/types.js';
import { isPlainObject } from '../../json.js';
import { type CanvasIoDiagnostic, warning } from './diagnostics.js';

const familyKey = (name: string) => name.normalize('NFC').toLowerCase();

/**
 * The design without the assets nothing names. Any string or key anywhere that
 * equals an asset's id, or a font's family, keeps it, whatever field holds it:
 * losing bytes in use is worse than carrying an extra asset. An asset's own
 * entry does not count.
 */
export function withoutUnusedAssets(document: DesignDocument): {
  document: DesignDocument;
  left: number;
} {
  const assets = document.assets ?? {};
  const families = new Map<string, string[]>();
  let longest = 0;
  for (const [id, { family }] of Object.entries(assets)) {
    longest = Math.max(longest, id.length);
    // Only a font's family is checked by the design; elsewhere it can be anything.
    if (typeof family !== 'string') continue;
    const key = familyKey(family);
    families.set(key, [...(families.get(key) ?? []), id]);
    longest = Math.max(longest, family.length);
  }
  const used = new Set<string>(families.get(familyKey(DEFAULT_FONT_FAMILY)));

  /** `own` is the asset whose entry holds the text. */
  const note = (text: string, own?: string) => {
    // Composing or lower-casing changes a length by less than this.
    if (text.length > longest * 3) return;
    if (text !== own && Object.hasOwn(assets, text)) used.add(text);
    if (families.size > 0)
      for (const id of families.get(familyKey(text)) ?? []) if (id !== own) used.add(id);
  };
  const walk = (root: unknown, own?: string) => {
    const stack = [root];
    while (stack.length > 0) {
      const value = stack.pop();
      if (typeof value === 'string') note(value, own);
      else if (Array.isArray(value)) for (const item of value) stack.push(item);
      else if (isPlainObject(value))
        for (const [key, item] of Object.entries(value)) {
          note(key, own);
          stack.push(item);
        }
    }
  };
  for (const [key, value] of Object.entries(document)) if (key !== 'assets') walk(value);
  for (const [id, asset] of Object.entries(assets)) walk(asset, id);

  const kept = Object.entries(assets).filter(([id]) => used.has(id));
  const left = Object.keys(assets).length - kept.length;
  if (left === 0) return { document, left };
  const next = { ...document };
  if (kept.length > 0) next.assets = Object.fromEntries(kept);
  else delete next.assets;
  return { document: next, left };
}

export const unusedWarning = (left: number): CanvasIoDiagnostic =>
  warning(
    'DESIGN_ASSET',
    '$.assets',
    `${left} asset(s) that nothing uses are left out; the design file keeps them`,
  );
