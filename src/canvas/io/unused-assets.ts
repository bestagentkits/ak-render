/**
 * Assets nothing uses are left out of what leaves the machine: a removed
 * picture stays in the design file's asset table, and must not travel with it.
 * The design file itself is never changed.
 */
import type { DesignDocument } from '../../design/types.js';
import { usedAssets } from '../image/asset-use.js';
import { type CanvasIoDiagnostic, warning } from './diagnostics.js';

/**
 * The design without the assets nothing names.
 */
export function withoutUnusedAssets(document: DesignDocument): {
  document: DesignDocument;
  left: number;
} {
  const assets = document.assets ?? {};
  const used = usedAssets(document);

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
