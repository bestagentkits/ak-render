/**
 * The highlights slot: the points a reader gets before anything else, drawn as
 * a numbered list. Every intent that takes them shares this shape and this
 * expansion; only a publication has stories a point can link to.
 */

import type { JsonValue } from '../json.js';
import { NODE_ID_PATTERN } from '../registry/prop-schema.js';
import type { Chrome } from '../render/chrome-strings.js';
import { propMaxLength as cap } from './block-limits.js';
import type { SlotField } from './slot-schema.js';

/** Longest story id: the headline's anchor adds `-title` and stays within the id cap. */
export const STORY_ID_MAX = 48;

/** More points than this read as a second table of contents. */
const HIGHLIGHTS_MAX = 8;

export interface Highlight {
  text: string;
  story?: string;
}

const TEXT: SlotField = {
  kind: 'string',
  required: true,
  max: cap('digest-list', 'items', 'title'),
};

const STORY_REFERENCE: SlotField = {
  kind: 'string',
  max: STORY_ID_MAX,
  pattern: NODE_ID_PATTERN,
  description: 'Story this point links to: its id, or story-N for the Nth.',
};

export function highlightsSlot(linksStories: boolean): SlotField {
  return {
    kind: 'list',
    min: 1,
    max: HIGHLIGHTS_MAX,
    description: 'Key points first, numbered, in the words given.',
    of: {
      kind: 'object',
      fields: linksStories ? { text: TEXT, story: STORY_REFERENCE } : { text: TEXT },
    },
  };
}

/** The numbered list; `href` gives the link of a point that names a story. */
export function highlightsBlock(
  highlights: readonly Highlight[],
  chrome: Chrome,
  href: (reference: string) => string | undefined = () => undefined,
): JsonValue {
  return {
    type: 'digest-list',
    id: 'highlights',
    variant: 'highlights',
    title: chrome('Highlights'),
    items: highlights.map(({ text, story }) => {
      const link = story === undefined ? undefined : href(story);
      return link === undefined ? { title: text } : { title: text, href: link };
    }),
  };
}
