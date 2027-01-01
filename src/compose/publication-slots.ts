/**
 * Typed slots of the publication family of compose intents.
 *
 * A publication is an issue (masthead metadata), an ordered list of stories
 * with a stated prominence, and optional editorial furniture around them:
 * topic sections, insights, tabular datasets, per-platform engagement
 * observations and numbered sources. Every variant (`news-digest` first) shares
 * this schema and one expansion; a variant changes only its labels, summary and
 * default theme. Each text cap is read from the block prop the slot fills, so
 * an input the schema accepts expands without a spec diagnostic.
 */

import { DATA_LIMITS } from '../data/dataset-types.js';
import { NODE_ID_PATTERN } from '../registry/prop-schema.js';
import { ENTRY_STATUSES, type EntryStatus, MAX_STATUSES } from '../render/annotations.js';
import { SOURCE_KINDS, type SourceKind } from '../render/citations.js';
import { MAX_SIGNALS, SIGNAL_BASES, type Signal } from '../render/signals.js';
import { LOCALE_PATTERN, META_LIMITS } from '../spec/normalize.js';
import { propMaxLength as cap } from './block-limits.js';
import type { SlotField } from './slot-schema.js';
import { type Highlight, highlightsSlot, STORY_ID_MAX } from './summary-slots.js';

export const PROMINENCES = ['lead', 'top', 'standard', 'brief'] as const;
export type Prominence = (typeof PROMINENCES)[number];

/** Platforms whose counts an engagement observation may carry; one per observation. */
export const ENGAGEMENT_PLATFORMS = [
  'x',
  'threads',
  'bluesky',
  'mastodon',
  'linkedin',
  'youtube',
  'reddit',
  'hackernews',
  'other',
] as const;
export const ENGAGEMENT_BASES = ['reported', 'inferred'] as const;
export const INSIGHT_BASES = ['sourced', 'assessment'] as const;
export const DATASET_COLUMN_TYPES = ['text', 'number', 'percent', 'date'] as const;
export const DATASET_CHART_KINDS = ['bar', 'line', 'area', 'stacked-bar'] as const;

/** Item caps keep a composed issue readable and inside the blocks it fills. */
export const PUBLICATION_LIMITS = {
  stories: 40,
  leads: 2,
  tops: 6,
  briefs: 30,
  sections: 12,
  storySources: 12,
  engagement: 6,
  insights: 12,
  datasets: 6,
  columns: 12,
  rows: DATA_LIMITS.maxRows,
  sources: 60,
} as const;

const L = PUBLICATION_LIMITS;

/** A masthead section label's cap (a `oneOf` prop, so not read by `propMaxLength`). */
const SECTION_LABEL_MAX = 40;

/** An editors' note longer than this is a story. */
const NOTE_MAX = 600;

/** Largest magnitude of a dataset number; far beyond any reported figure. */
export const VALUE_LIMIT = 1e15;

const ID = (description: string, max = 64): SlotField => ({
  kind: 'string',
  required: true,
  max,
  pattern: NODE_ID_PATTERN,
  description,
});

const COUNT = (description: string): SlotField => ({
  kind: 'number',
  integer: true,
  min: 0,
  max: VALUE_LIMIT,
  description,
});

const SOURCE_IDS = (max: number, description: string): SlotField => ({
  kind: 'list',
  max,
  unique: true,
  of: { kind: 'string', max: 64, pattern: NODE_ID_PATTERN },
  description,
});

/** Longest name of an `other` platform; it titles that platform's table. */
const PLATFORM_NAME_MAX = 40;

const ENGAGEMENT: SlotField = {
  kind: 'object',
  description:
    'Counts one platform reported (or the author inferred) for this story. Counts from different platforms are never added or ranked together.',
  fields: {
    platform: { kind: 'string', required: true, enum: ENGAGEMENT_PLATFORMS },
    platformName: {
      kind: 'string',
      max: PLATFORM_NAME_MAX,
      description:
        'Required when platform is other: its name, e.g. Substack. Each name is ranked on its own.',
    },
    basis: {
      kind: 'string',
      required: true,
      enum: ENGAGEMENT_BASES,
      description: 'reported: shown by the platform; inferred: the author estimated it.',
    },
    url: { kind: 'string', description: 'The discussion or post the counts belong to.' },
    asOf: { kind: 'string', max: DATA_LIMITS.maxStringLength, description: 'When counted.' },
    views: COUNT('Views or plays.'),
    likes: COUNT('Likes; points or upvotes on Hacker News and Reddit.'),
    reposts: COUNT('Reposts, retweets or boosts.'),
    replies: COUNT('Replies; comments on Hacker News, Reddit and YouTube.'),
  },
};

/** Bars of one comparison; more read as a table, which `datasets` is for. */
const COMPARE_ITEMS = 12;
/** Longest unit of a comparison; the chart title carries it in brackets. */
const UNIT_MAX = 24;

const FIGURES: SlotField = {
  kind: 'list',
  min: 1,
  max: 6,
  description: 'Key figures as the source states them; never computed.',
  of: {
    kind: 'object',
    fields: {
      label: { kind: 'string', required: true, max: cap('stats', 'items', 'label') },
      value: { kind: 'string', required: true, max: cap('stats', 'items', 'value') },
    },
  },
};

const COMPARE: SlotField = {
  kind: 'object',
  description: 'One measure across named items, drawn as bars.',
  fields: {
    title: {
      kind: 'string',
      required: true,
      max: cap('chart', 'title') - UNIT_MAX - ' ()'.length,
    },
    unit: { kind: 'string', max: UNIT_MAX },
    items: {
      kind: 'list',
      required: true,
      min: 2,
      max: COMPARE_ITEMS,
      of: {
        kind: 'object',
        fields: {
          label: { kind: 'string', required: true, max: cap('chart', 'labels') },
          value: { kind: 'number', required: true, min: -VALUE_LIMIT, max: VALUE_LIMIT },
        },
      },
    },
    highlight: {
      kind: 'string',
      max: cap('chart', 'highlight'),
      description: 'Label of the item the story is about.',
    },
  },
};

const QUOTE: SlotField = {
  kind: 'object',
  description: 'Words someone said, exactly, and who said them.',
  fields: {
    text: { kind: 'text', required: true, max: 600 },
    attribution: { kind: 'string', required: true, max: cap('quote', 'cite') },
  },
};

const SIGNALS: SlotField = {
  kind: 'list',
  min: 1,
  max: MAX_SIGNALS,
  description: 'Counts or measures one source gave about the story; never added or ranked.',
  of: {
    kind: 'object',
    fields: {
      source: { kind: 'string', required: true, max: cap('story', 'signals', 'source') },
      value: { kind: 'number', required: true, min: -VALUE_LIMIT, max: VALUE_LIMIT },
      unit: { kind: 'string', max: cap('story', 'signals', 'unit') },
      basis: {
        kind: 'string',
        required: true,
        enum: SIGNAL_BASES,
        description: 'reported: the source said it; inferred: the author estimated it.',
      },
    },
  },
};

const STORY: SlotField = {
  kind: 'object',
  fields: {
    title: {
      kind: 'string',
      required: true,
      max: Math.min(cap('story', 'title'), cap('digest-list', 'items', 'title')),
    },
    url: { kind: 'string', description: 'The original article; the headline links here.' },
    publishedAt: {
      kind: 'string',
      max: cap('digest-list', 'items', 'date'),
      description: 'As published, e.g. 2026-12-13 or 2026-12-13T07:30Z; shown as written.',
    },
    source: {
      kind: 'string',
      max: cap('story', 'source'),
      description: 'Publisher or outlet.',
    },
    author: { kind: 'string', max: cap('story', 'byline') },
    section: {
      kind: 'string',
      max: Math.min(cap('story', 'category'), SECTION_LABEL_MAX),
      description: 'Topic; names one of `sections` when that slot is set.',
    },
    prominence: {
      kind: 'string',
      enum: PROMINENCES,
      description:
        'lead: front-page lead; top: front-page column; standard: its topic section; brief: the "In brief" rail. Unset stories fill the front page in order.',
    },
    summary: {
      kind: 'text',
      max: cap('story', 'summary'),
      description: 'The author’s standfirst; never generated. A brief keeps it to 300 characters.',
    },
    body: { kind: 'text', max: cap('story', 'body'), description: 'Blank lines split paragraphs.' },
    image: {
      kind: 'object',
      fields: {
        src: { kind: 'string', required: true, description: 'A local path or an allowed URL.' },
        alt: { kind: 'string', required: true, max: cap('story', 'alt') },
        caption: { kind: 'text', max: cap('story', 'caption') },
        credit: { kind: 'string', max: cap('story', 'credit') },
      },
    },
    sources: SOURCE_IDS(L.storySources, 'Ids from `sources` this story cites.'),
    engagement: { kind: 'list', max: L.engagement, of: ENGAGEMENT },
    id: {
      kind: 'string',
      max: STORY_ID_MAX,
      pattern: NODE_ID_PATTERN,
      description: 'Lasting id; a `#<id>` link reaches the story.',
    },
    why: { kind: 'text', max: cap('story', 'why'), description: 'Why it matters.' },
    caveat: { kind: 'text', max: cap('story', 'caveat'), description: 'A limit or doubt.' },
    status: {
      kind: 'list',
      min: 1,
      max: MAX_STATUSES,
      unique: true,
      of: { kind: 'string', enum: ENTRY_STATUSES },
      description: 'Only what the author states; never inferred.',
    },
    figures: FIGURES,
    compare: COMPARE,
    quote: QUOTE,
    signals: SIGNALS,
  },
};

const DATASET: SlotField = {
  kind: 'object',
  fields: {
    // Node ids derived from it (`data-<id>-chart`) stay within the 64-character id cap.
    id: ID('Unique dataset id.', 48),
    title: {
      kind: 'string',
      required: true,
      max: Math.min(cap('chart', 'title'), cap('data-table', 'title')),
    },
    description: { kind: 'text', max: cap('text', 'text') },
    columns: {
      kind: 'list',
      required: true,
      min: 1,
      max: L.columns,
      of: {
        kind: 'object',
        fields: {
          key: { kind: 'string', required: true, max: cap('data-table', 'columns', 'key') },
          label: { kind: 'string', max: cap('data-table', 'columns', 'label') },
          type: { kind: 'string', enum: DATASET_COLUMN_TYPES, description: 'Default text.' },
        },
      },
    },
    rows: {
      kind: 'list',
      required: true,
      min: 1,
      max: L.rows,
      of: {
        kind: 'row',
        maxKeys: L.columns,
        maxLength: DATA_LIMITS.maxStringLength,
        maxMagnitude: VALUE_LIMIT,
      },
      description: 'Rows keyed by column key; a missing key is an empty cell.',
    },
    chart: {
      kind: 'object',
      description: 'Draw the rows; the chart keeps them as its data table.',
      fields: {
        kind: { kind: 'string', required: true, enum: DATASET_CHART_KINDS },
        x: { kind: 'string', required: true, max: 64, description: 'Column key on the x axis.' },
        y: { kind: 'string', required: true, max: 64, description: 'A number column key.' },
        series: { kind: 'string', max: 64, description: 'Column key that splits series.' },
      },
    },
    sources: SOURCE_IDS(L.storySources, 'Ids from `sources` the figures come from.'),
  },
};

export const PUBLICATION_SLOTS: SlotField = {
  kind: 'object',
  fields: {
    locale: {
      kind: 'string',
      max: 35,
      pattern: LOCALE_PATTERN,
      description:
        'Language of the issue, e.g. "vi" or "en-GB" (default "en"): sets the page language. The words compose adds are Vietnamese for vi, English otherwise.',
    },
    issue: {
      kind: 'object',
      required: true,
      description: 'Masthead metadata, shown as supplied; nothing is read from a clock.',
      fields: {
        name: {
          kind: 'string',
          required: true,
          max: Math.min(cap('publication-header', 'name'), META_LIMITS.title),
          description: 'Publication name; the page h1.',
        },
        date: { kind: 'string', max: cap('publication-header', 'date') },
        number: {
          kind: 'string',
          max: cap('publication-header', 'issue'),
          description: 'Issue label, e.g. "No. 282".',
        },
        edition: { kind: 'string', max: cap('publication-header', 'edition') },
        tagline: { kind: 'string', max: cap('publication-header', 'tagline') },
        description: {
          kind: 'text',
          max: Math.min(cap('publication-header', 'description'), META_LIMITS.description),
        },
        note: {
          kind: 'text',
          max: NOTE_MAX,
          description: 'A short word from the editors, on a dark band under the masthead.',
        },
      },
    },
    highlights: highlightsSlot(true),
    sections: {
      kind: 'list',
      max: L.sections,
      description: 'Topic sections in order; stories name one in `section`.',
      of: {
        kind: 'object',
        fields: {
          title: {
            kind: 'string',
            required: true,
            max: SECTION_LABEL_MAX,
          },
          description: { kind: 'text', max: cap('text', 'text') },
        },
      },
    },
    stories: {
      kind: 'list',
      required: true,
      min: 1,
      max: L.stories,
      of: STORY,
      description: 'Articles in editorial order; the order is the ranking.',
    },
    insights: {
      kind: 'list',
      max: L.insights,
      description: 'Takeaways, each marked as a sourced finding or the editors’ assessment.',
      of: {
        kind: 'object',
        fields: {
          text: { kind: 'text', required: true, max: cap('list', 'items', 'text') },
          basis: { kind: 'string', required: true, enum: INSIGHT_BASES },
          sources: SOURCE_IDS(L.storySources, 'Ids from `sources`; required when sourced.'),
        },
      },
    },
    datasets: { kind: 'list', max: L.datasets, of: DATASET },
    sources: {
      kind: 'list',
      max: L.sources,
      description: 'Cited sources, numbered in order.',
      of: {
        kind: 'object',
        fields: {
          id: ID('Unique source id; stories, insights and datasets cite it.'),
          title: { kind: 'string', required: true, max: cap('references', 'items', 'title') },
          url: { kind: 'string', description: 'An https link or a relative path.' },
          publisher: { kind: 'string', max: cap('references', 'items', 'source') },
          author: { kind: 'string', max: cap('references', 'items', 'authors') },
          publishedAt: { kind: 'string', max: 40, description: 'Shown as written.' },
          kind: {
            kind: 'string',
            enum: SOURCE_KINDS,
            description: 'What the author says the source is.',
          },
          note: {
            kind: 'text',
            max: cap('references', 'items', 'note') - 'Published . '.length - 40,
          },
        },
      },
    },
  },
};

export interface EngagementObservation {
  platform: (typeof ENGAGEMENT_PLATFORMS)[number];
  /** The platform's own name; present exactly when `platform` is `other`. */
  platformName?: string;
  basis: (typeof ENGAGEMENT_BASES)[number];
  url?: string;
  asOf?: string;
  views?: number;
  likes?: number;
  reposts?: number;
  replies?: number;
}

export interface PublicationStory {
  title: string;
  url?: string;
  publishedAt?: string;
  source?: string;
  author?: string;
  section?: string;
  prominence?: Prominence;
  summary?: string;
  body?: string;
  image?: { src: string; alt: string; caption?: string; credit?: string };
  sources?: string[];
  engagement?: EngagementObservation[];
  id?: string;
  why?: string;
  caveat?: string;
  status?: EntryStatus[];
  figures?: { label: string; value: string }[];
  compare?: {
    title: string;
    unit?: string;
    items: { label: string; value: number }[];
    highlight?: string;
  };
  quote?: { text: string; attribution: string };
  signals?: Signal[];
}

export interface PublicationDataset {
  id: string;
  title: string;
  description?: string;
  columns: { key: string; label?: string; type?: (typeof DATASET_COLUMN_TYPES)[number] }[];
  rows: Record<string, string | number | null>[];
  chart?: {
    kind: (typeof DATASET_CHART_KINDS)[number];
    x: string;
    y: string;
    series?: string;
  };
  sources?: string[];
}

export interface PublicationSource {
  id: string;
  title: string;
  url?: string;
  publisher?: string;
  author?: string;
  publishedAt?: string;
  kind?: SourceKind;
  note?: string;
}

/** The content of a publication intent, once `checkSlot` accepted it. */
export interface PublicationContent {
  locale?: string;
  issue: {
    name: string;
    date?: string;
    number?: string;
    edition?: string;
    tagline?: string;
    description?: string;
    note?: string;
  };
  highlights?: Highlight[];
  sections?: { title: string; description?: string }[];
  stories: PublicationStory[];
  insights?: { text: string; basis: (typeof INSIGHT_BASES)[number]; sources?: string[] }[];
  datasets?: PublicationDataset[];
  sources?: PublicationSource[];
}
