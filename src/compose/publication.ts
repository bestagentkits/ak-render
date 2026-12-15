/**
 * The publication family of compose intents.
 *
 * One schema (`publication-slots.ts`), one set of checks and one expansion
 * serve every variant. A variant is data: its name, summary, default theme and
 * the labels of the furniture it adds (briefs rail, insights, data, engagement,
 * sources). A new variant, such as an industry briefing or a research digest,
 * is one more entry here; it never copies render logic.
 */

import type { DiagnosticBag } from '../diagnostics.js';
import type { JsonValue } from '../json.js';
import { checkPublication } from './publication-check.js';
import { expandPublication, type PublicationLabels } from './publication-expand.js';
import { PUBLICATION_SLOTS, type PublicationContent } from './publication-slots.js';
import type { SlotField } from './slot-schema.js';

export interface PublicationVariant {
  summary: string;
  defaultTheme: string;
  labels: PublicationLabels;
}

/** The first publication variant: a daily or weekly news digest. */
export const NEWS_DIGEST: PublicationVariant = {
  summary:
    'News front page from an issue and ordered stories with prominence: masthead, lead/top/brief hierarchy, topic sections, insights, datasets, per-platform engagement and numbered sources.',
  defaultTheme: 'newspaper',
  labels: {
    briefs: 'In brief',
    more: 'More stories',
    insights: 'Takeaways',
    data: 'By the numbers',
    engagement: 'Reader engagement',
    sources: 'Sources',
  },
};

/** The compose registry entry of a publication variant. */
export function publicationIntent(variant: PublicationVariant): {
  summary: string;
  defaultTheme: string;
  slots: SlotField;
  expand: (content: unknown, theme: string, bag: DiagnosticBag) => Record<string, JsonValue>;
} {
  return {
    summary: variant.summary,
    defaultTheme: variant.defaultTheme,
    slots: PUBLICATION_SLOTS,
    expand: (content, theme, bag) => {
      const typed = content as PublicationContent;
      checkPublication(typed, 'content', bag);
      return expandPublication(typed, theme, variant.labels);
    },
  };
}
