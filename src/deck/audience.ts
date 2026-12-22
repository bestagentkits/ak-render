/**
 * The audience copy of a deck: what may be shown, shared or embedded in a
 * published file. Speaker notes, timing, locks, hidden slides, hidden objects
 * and any asset only they used are removed. Ids are written out first, and a
 * hidden object never took layout space, so everything left keeps its id and
 * position.
 */

import { assetReferenceId, referencedAssetIds } from '../spec/embedded-assets.js';
import { normalizeSpec } from '../spec/normalize.js';
import { withDeckIds } from './identity.js';
import type { DeckDocument } from './types.js';

/**
 * The assets the slides use, read from asset fields only: visible text that
 * happens to spell `asset:<id>` must not carry a private file into the copy.
 */
function usedAssetIds(deck: DeckDocument): Set<string> {
  const used = new Set<string>();
  for (const object of deck.slides.flatMap((slide) => slide.objects ?? [])) {
    if (object.type === 'image') {
      const id = assetReferenceId(object.src);
      if (id !== undefined) used.add(id);
    } else if (object.type === 'block' && referencedAssetIds(object.block).size > 0) {
      // The page compiler knows which props of a widget take a file.
      const page = normalizeSpec({
        version: 1,
        meta: { title: deck.meta.title },
        assets: deck.assets,
        blocks: [object.block],
      });
      for (const id of page.usedAssets) used.add(id);
    }
  }
  return used;
}

export function audienceDeck(deck: DeckDocument): DeckDocument {
  const copy = withDeckIds(deck);
  copy.slides = copy.slides.filter((slide) => slide.hidden !== true);
  for (const slide of copy.slides) {
    delete slide.notes;
    delete slide.duration;
    delete slide.hidden;
    if (slide.objects === undefined) continue;
    slide.objects = slide.objects.filter((object) => object.hidden !== true);
    for (const object of slide.objects) {
      delete object.locks;
      delete object.hidden;
    }
    const kept = new Set(slide.objects.map((object) => object.id));
    if (slide.readingOrder !== undefined) {
      slide.readingOrder = slide.readingOrder.filter((id) => kept.has(id));
    }
  }
  if (copy.assets !== undefined) {
    const used = usedAssetIds(copy);
    const assets = Object.entries(copy.assets).filter(([id]) => used.has(id));
    if (assets.length === 0) delete copy.assets;
    else copy.assets = Object.fromEntries(assets);
  }
  return copy;
}
