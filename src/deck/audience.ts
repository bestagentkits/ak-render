/**
 * The audience copy of a deck: what may be shown, shared or embedded in a
 * published file. Speaker notes, timing, locks, hidden slides, hidden objects
 * where a design frame came from and any asset only they used are removed. Ids are written out first, and a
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

/**
 * A design frame's pinned copy is what a slide shows. Where it came from (a
 * path on the author's disk) and what a refresh may change are not.
 */
function withoutFrameSources(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutFrameSources);
  if (typeof value !== 'object' || value === null) return value;
  const record = value as Record<string, unknown>;
  const frame = record.type === 'canvas-frame';
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => !frame || (key !== 'source' && key !== 'locks'))
      .map(([key, child]) => [key, withoutFrameSources(child)]),
  );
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
      if (object.type === 'block') {
        object.block = withoutFrameSources(object.block) as Record<string, unknown>;
      }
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
