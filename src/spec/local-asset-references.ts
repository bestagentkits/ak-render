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

/**
 * Where a local reference lands relative to the spec's directory: `found` (a
 * regular file inside it), `missing` (inside it, but no file there) or
 * `outside` (an absolute path, a `..` segment or a link that leaves it, which a
 * check must report without looking at the file, so the answer reveals nothing
 * about files outside the directory).
 */
export type LocalAssetStatus = 'found' | 'missing' | 'outside';

/** Answers where a local image or media reference lands; see `createLocalAssetCheck`. */
export type LocalAssetCheck = (reference: string) => LocalAssetStatus;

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
 * find, and one fixed warning per reference that leaves the spec directory
 * (its wording never depends on whether that file exists). Models are left to
 * the model resolver, which already fails a missing file, and a
 * provider-labelled source is only linked, never loaded.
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
      if (!isLocalAssetReference(asset.reference)) continue;
      const status = check(asset.reference);
      if (status === 'found') continue;
      const element = asset.capability === 'images' ? 'image' : 'media element';
      missing.push({
        code: 'SPEC_VALIDATION_ERROR',
        severity: 'warning',
        message:
          status === 'outside'
            ? `local ${asset.field} "${asset.reference}" points outside the spec directory, so it is not checked and audit-ui cannot load it; the page may show a broken ${element}`
            : `local ${asset.field} "${asset.reference}" does not exist relative to the spec, so the page shows a broken ${element}`,
        path: asset.path,
        nodeId: node.id,
        details: {
          reference: asset.reference,
          fix:
            status === 'outside'
              ? 'copy the file into the spec directory and reference it by a relative path without ".." or a leading "/"'
              : 'put the file at that path relative to the spec file, or change the path to a file that exists there',
        },
      });
    }
  }
  return missing;
}
