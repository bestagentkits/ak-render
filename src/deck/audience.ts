/**
 * The audience copy of a deck: what may be shown, shared or embedded in a
 * published file. Speaker notes, timing, locks, hidden slides, hidden objects
 * and any asset only they used are removed. Ids are written out first, and a
 * hidden object never took layout space, so everything left keeps its id and
 * position.
 */

import { referencedAssetIds } from '../spec/embedded-assets.js';
import { withDeckIds } from './identity.js';
import type { DeckDocument } from './types.js';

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
    // What the remaining slides (widgets at any depth) and the theme refer to.
    const used = referencedAssetIds([copy.slides, copy.theme]);
    const assets = Object.entries(copy.assets).filter(([id]) => used.has(id));
    if (assets.length === 0) delete copy.assets;
    else copy.assets = Object.fromEntries(assets);
  }
  return copy;
}
