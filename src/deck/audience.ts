/**
 * The audience copy of a deck: what may be shown, shared or embedded in a
 * published file. Speaker notes, timing, locks, hidden slides, hidden objects
 * and any asset only they used are removed. Ids are written out first, and a
 * hidden object never took layout space, so everything left keeps its id and
 * position.
 */

import { pruneAssets } from '../spec/embedded-assets.js';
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
  return pruneAssets(copy);
}
