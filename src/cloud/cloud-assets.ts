/** Files a Cloud document cannot take with it. This walk never accesses the file system. */
import type { DeckDocument } from '../deck/types.js';
import { isDeckSpec } from '../document/document-kind.js';
import { DEFAULT_REGISTRY } from '../registry/registry.js';
import { assetReferences } from '../spec/asset-references.js';
import { isLocalAssetReference } from '../spec/local-asset-references.js';
import { normalizeSpec } from '../spec/normalize.js';

/** A page may load a remote image. A deck has to work offline, even its hidden slides. */
export function unportableReferences(spec: unknown): string[] {
  const found = new Set<string>();
  const deck = isDeckSpec(spec) ? (spec as DeckDocument) : undefined;
  const page =
    deck === undefined
      ? spec
      : {
          version: 1,
          meta: { title: deck.meta.title },
          assets: deck.assets ?? {},
          blocks: deck.slides.flatMap((slide) =>
            (slide.objects ?? []).flatMap((object) =>
              object.type === 'block' ? [object.block] : [],
            ),
          ),
        };
  for (const node of normalizeSpec(page).ir.nodes) {
    const definition = DEFAULT_REGISTRY.byType.get(node.type);
    if (definition === undefined) continue;
    const loaded = assetReferences(definition.props, node.props, node.path)
      .filter((asset) => asset.linkOnly !== true)
      .map((asset) => asset.reference);
    if (node.type === 'point-cloud-3d' && typeof node.props.src === 'string') {
      loaded.push(node.props.src);
    }
    for (const reference of loaded) {
      if (
        deck ? !/^(?:data:|asset:|#)/iu.test(reference.trim()) : isLocalAssetReference(reference)
      ) {
        found.add(reference);
      }
    }
  }
  return [...found];
}
