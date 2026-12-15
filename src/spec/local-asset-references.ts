/**
 * Local asset references that point at no file.
 *
 * A page compiled to disk loads `assets/cover.svg` relative to where it is
 * opened, so a reference to a file that is not beside the spec renders as a
 * broken image with no diagnostic. This module finds those references through
 * the same schema walk the network policy uses (`assetReferences`) and reports
 * each one at its own JSON path. It never touches the disk itself: the caller
 * passes a `LocalAssetCheck`, which the CLI and the local MCP server build with
 * `createLocalAssetCheck(baseDir)`. Without one (the hosted renderer, a
 * library compile of a spec object) nothing is checked.
 */

import type { Diagnostic } from '../diagnostics.js';
import type { IrDocument } from '../ir.js';
import type { BlockRegistry } from '../registry/block-module.js';
import { assetReferences } from './asset-references.js';
import { isRemote } from './network-policy.js';

/** True when a local reference, relative to the spec's directory, names a file. */
export type LocalAssetCheck = (reference: string) => boolean;

/**
 * True for a reference the page loads from beside itself: not a URL with a
 * scheme (`https:`, `data:`), not protocol-relative, not a bare fragment.
 */
export function isLocalAssetReference(reference: string): boolean {
  const trimmed = reference.trim();
  if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('//')) return false;
  return !isRemote(trimmed);
}

/**
 * One warning per local image or media reference whose file `check` cannot
 * find. Models are left to the model resolver, which already fails a missing
 * file, and a provider-labelled source is only linked, never loaded.
 */
export function missingLocalAssets(
  ir: IrDocument,
  registry: BlockRegistry,
  check: LocalAssetCheck,
): Diagnostic[] {
  const missing: Diagnostic[] = [];
  for (const node of ir.nodes) {
    const definition = registry.byType.get(node.type);
    if (definition === undefined) continue;
    for (const asset of assetReferences(definition.props, node.props, node.path)) {
      if (asset.capability === 'models' || asset.linkOnly === true) continue;
      if (!isLocalAssetReference(asset.reference) || check(asset.reference)) continue;
      missing.push({
        code: 'SPEC_VALIDATION_ERROR',
        severity: 'warning',
        message: `local ${asset.field} "${asset.reference}" does not exist relative to the spec, so the page shows a broken ${asset.capability === 'images' ? 'image' : 'media element'}`,
        path: asset.path,
        nodeId: node.id,
        details: {
          reference: asset.reference,
          fix: 'put the file at that path relative to the spec file, or change the path to a file that exists there',
        },
      });
    }
  }
  return missing;
}
