/**
 * Assets nothing uses are left out of what leaves the machine: a removed
 * picture stays in the design file's asset table, and must not travel with it.
 * The design file itself is never changed.
 */
import { DEFAULT_FONT_FAMILY } from '../../design/default-font.js';
import { familyOf } from '../../design/font-faces.js';
import type { DesignDocument } from '../../design/types.js';
import { isPlainObject } from '../../json.js';
import { type CanvasIoDiagnostic, warning } from './diagnostics.js';

const BASE_FIELDS = [
  'id type name x y width height rotation flipX flipY opacity hidden locks fills strokes',
  'radius shadows constraints layoutItem motion links children layout clip text textStyle runs',
  'align verticalAlign shape sides subpaths fillRule asset fit crop alt component overrides',
  'ref preview',
]
  .join(' ')
  .split(' ');
const NODE_FIELDS = new Set(BASE_FIELDS);
const NODE_TYPES = new Set(
  'artboard frame group component text shape path image instance widget'.split(' '),
);
const ROOT_FIELDS = new Set('format version id name children nodes tokens assets'.split(' '));

const familyKey = (name: string) => name.normalize('NFC').toLowerCase();

/** The design without the assets no layer, component, token or unknown field names. */
export function withoutUnusedAssets(document: DesignDocument): {
  document: DesignDocument;
  left: number;
} {
  const assets = document.assets ?? {};
  const ids = new Set<string>();
  const families = new Set<string>([familyKey(DEFAULT_FONT_FAMILY)]);

  /** Every string under what this version does not know may be a reference. */
  const unknown: unknown[] = [];
  /** References by the fields that hold them, wherever they sit. */
  const stack: unknown[] = [document.nodes, document.tokens];
  while (stack.length > 0) {
    const value = stack.pop();
    if (Array.isArray(value)) for (const item of value) stack.push(item);
    else if (isPlainObject(value))
      for (const [key, item] of Object.entries(value)) {
        if ((key === 'asset' || key === 'preview') && typeof item === 'string') ids.add(item);
        else if (key === 'textStyle') {
          const family = familyOf(document, item);
          if (family !== undefined) families.add(familyKey(family));
          stack.push(item);
        } else stack.push(item);
      }
  }
  for (const node of Object.values(document.nodes)) {
    if (!NODE_TYPES.has(node.type)) unknown.push(node);
    else
      for (const [key, value] of Object.entries(node))
        if (!NODE_FIELDS.has(key)) unknown.push(value);
  }
  for (const [key, value] of Object.entries(document))
    if (!ROOT_FIELDS.has(key)) unknown.push(value);
  for (const token of Object.values(document.tokens ?? {}))
    if (token.type === 'font' && typeof token.value === 'string')
      families.add(familyKey(token.value));
  const note = (name: string) => {
    if (Object.hasOwn(assets, name)) ids.add(name);
  };
  while (unknown.length > 0) {
    const value = unknown.pop();
    if (typeof value === 'string') note(value);
    else if (Array.isArray(value)) for (const item of value) unknown.push(item);
    else if (isPlainObject(value))
      for (const [key, item] of Object.entries(value)) {
        note(key);
        unknown.push(item);
      }
  }

  const kept = Object.entries(assets).filter(
    ([id, asset]) =>
      ids.has(id) || (asset.family !== undefined && families.has(familyKey(asset.family))),
  );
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
