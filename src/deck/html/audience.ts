/**
 * The audience projection of a resolved deck: what a shared file may carry.
 * Hidden slides, hidden objects, speaker notes and timing targets are dropped
 * before anything is rendered, so nothing private can reach the output.
 */

import type { ResolvedDeck, ResolvedObject, ResolvedSlide } from '../geometry.js';

export interface AudienceSlide
  extends Pick<ResolvedSlide, 'id' | 'layout' | 'background' | 'stepCount'> {
  /** Index of the slide in the source deck, for diagnostics. */
  source: number;
  /** Visible objects, in reading order. */
  objects: (ResolvedObject & { paint: number })[];
}

export function audienceSlides(deck: ResolvedDeck): AudienceSlide[] {
  return deck.slides.flatMap((slide, source) => {
    if (slide.hidden) return [];
    const objects = slide.readingOrder.flatMap((id) => {
      const paint = slide.objects.findIndex((o) => o.id === id);
      const object = slide.objects[paint];
      return object === undefined || object.hidden ? [] : [{ ...object, paint }];
    });
    return [
      {
        id: slide.id,
        layout: slide.layout,
        background: slide.background,
        stepCount: slide.stepCount,
        source,
        objects,
      },
    ];
  });
}
