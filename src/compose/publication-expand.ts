/**
 * Expansion of a publication input into an ordinary Page Spec.
 *
 * The author states meaning (order, prominence, section, basis); this module
 * maps it onto existing blocks: `publication-header` for the masthead,
 * `editorial-layout` with `story` blocks for the front page, `digest-list` for
 * briefs, topic `section`s for the rest, `list` for insights, `chart` and
 * `data-table` over shared datasets, one engagement table per platform, and
 * `references` for sources. It only reshapes supplied text: it writes no
 * summary, reformats no date and never adds counts across platforms.
 */

import type { Metric } from '../blocks/social/social-render.js';
import { metricNoun } from '../blocks/social/social-render.js';
import { formatValue } from '../data/format-value.js';
import { type NumberMarks, numberMarks } from '../data/number-marks.js';
import type { JsonValue } from '../json.js';
import { type Chrome, type ChromeKey, chromeFor } from '../render/chrome-strings.js';
import { propMaxLength as cap } from './block-limits.js';
import {
  briefsEstimate,
  type Estimate,
  listEstimate,
  planFrontPage,
  planRailedPage,
  storyEstimate,
} from './publication-balance.js';
import { engagementBlocks, platformName } from './publication-engagement.js';
import { storyIds, storyNamed } from './publication-ids.js';
import type {
  EngagementObservation,
  Prominence,
  PublicationContent,
  PublicationDataset,
  PublicationSource,
  PublicationStory,
} from './publication-slots.js';
import { PUBLICATION_LIMITS } from './publication-slots.js';
import { highlightsBlock } from './summary-slots.js';

/**
 * Section titles and fixed labels; a variant renames them, never the layout.
 * A label in the compiler's word table follows the issue's language.
 */
export interface PublicationLabels {
  briefs: string;
  more: string;
  insights: string;
  data: string;
  engagement: string;
  sources: string;
}

/** The words and number marks of the issue's language. */
export interface PublicationLanguage {
  chrome: Chrome;
  marks: NumberMarks;
}

/** Unmarked stories fill this many top slots when no story is marked top. */
const DEFAULT_TOPS = 3;

/** The prominence each story gets: its own, or its place in the order. */
export function resolveProminence(stories: readonly PublicationStory[]): Prominence[] {
  const markedLead = stories.some((story) => story.prominence === 'lead');
  const markedTop = stories.some((story) => story.prominence === 'top');
  let leads = 0;
  let tops = 0;
  return stories.map((story) => {
    if (story.prominence !== undefined) return story.prominence;
    if (!markedLead && leads === 0) {
      leads += 1;
      return 'lead';
    }
    if (!markedTop && tops < DEFAULT_TOPS) {
      tops += 1;
      return 'top';
    }
    return 'standard';
  });
}

/** Copy only the keys that are present. */
function present(entries: Record<string, JsonValue | undefined>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(entries)) if (value !== undefined) out[key] = value;
  return out;
}

const PRIMARY_METRICS: readonly Metric[] = ['likes', 'views', 'replies', 'reposts'];

/** "512 points on Hacker News"; an inferred count reads "≈512 points". */
function engagementPhrase(
  observation: EngagementObservation,
  { chrome, marks }: PublicationLanguage,
): string | undefined {
  const metric = PRIMARY_METRICS.find((name) => observation[name] !== undefined);
  if (metric === undefined) return undefined;
  const value = observation[metric] ?? 0;
  const approx = observation.basis === 'inferred' ? '≈' : '';
  return chrome('{count} {noun} on {platform}', {
    count: `${approx}${formatValue(value, { format: 'compact', marks })}`,
    noun: chrome(metricNoun(observation.platform, metric, value) as ChromeKey),
    platform: platformName(observation, chrome),
  });
}

/**
 * The story's supplied date and its first engagement observation, when the
 * meta line has room. Every observation is listed in the engagement section.
 */
function storyMeta(story: PublicationStory, language: PublicationLanguage): string | undefined {
  const date = story.publishedAt ?? '';
  const first = story.engagement?.[0];
  const phrase = first === undefined ? undefined : engagementPhrase(first, language);
  const both = phrase === undefined ? date : date === '' ? phrase : `${date} · ${phrase}`;
  const line = both.length <= cap('story', 'meta') ? both : date;
  return line === '' ? undefined : line;
}

/** The blocks that illustrate a story: its figures, the comparison, then the quote. */
function exhibitBlocks(story: PublicationStory): JsonValue[] | undefined {
  const { figures, compare, quote } = story;
  const out: JsonValue[] = [];
  if (figures !== undefined) out.push({ type: 'stats', items: figures });
  if (compare !== undefined) {
    const { title, unit, items, highlight } = compare;
    out.push(
      present({
        type: 'chart',
        kind: 'bar',
        title: unit === undefined ? title : `${title} (${unit})`,
        labels: items.map((item) => item.label),
        series: [{ label: unit ?? title, values: items.map((item) => item.value) }],
        highlight,
      }),
    );
  }
  if (quote !== undefined) {
    out.push({ type: 'quote', text: quote.text, cite: quote.attribution });
  }
  return out.length === 0 ? undefined : out;
}

function storyBlock(
  story: PublicationStory,
  id: string,
  prominence: 'lead' | 'feature' | 'brief',
  language: PublicationLanguage,
  kicker = true,
): JsonValue {
  return present({
    type: 'story',
    id,
    prominence,
    // Inside its topic section the kicker would repeat the section title.
    category: kicker ? story.section : undefined,
    title: story.title,
    href: story.url,
    source: story.source,
    byline: story.author,
    meta: storyMeta(story, language),
    summary: story.summary,
    body: story.body,
    image: story.image?.src,
    alt: story.image?.alt,
    caption: story.image?.caption,
    credit: story.image?.credit,
    cites: story.sources === undefined || story.sources.length === 0 ? undefined : story.sources,
    why: story.why,
    caveat: story.caveat,
    status: story.status,
    blocks: exhibitBlocks(story),
    signals: story.signals?.map((signal) => present({ ...signal })),
  });
}

interface Topic {
  title: string;
  description?: string;
  stories: { story: PublicationStory; index: number }[];
}

/** Standard stories grouped by section: declared order, then first use, then the rest. */
function topics(
  content: PublicationContent,
  prominence: readonly Prominence[],
  more: string,
): Topic[] {
  const byTitle = new Map<string, Topic>();
  for (const section of content.sections ?? []) {
    byTitle.set(section.title, { ...section, stories: [] });
  }
  const unsectioned: Topic = { title: more, stories: [] };
  content.stories.forEach((story, index) => {
    if (prominence[index] !== 'standard') return;
    if (story.section === undefined) {
      unsectioned.stories.push({ story, index });
      return;
    }
    let topic = byTitle.get(story.section);
    if (topic === undefined) {
      topic = { title: story.section, stories: [] };
      byTitle.set(story.section, topic);
    }
    topic.stories.push({ story, index });
  });
  return [...byTitle.values(), unsectioned].filter((topic) => topic.stories.length > 0);
}

/** Takeaways: each sourced one links its source numbers, like a story does. */
function insightBlock(
  content: PublicationContent,
  labels: PublicationLabels,
  { chrome }: PublicationLanguage,
): JsonValue {
  return {
    type: 'list',
    id: 'insights',
    title: chrome(labels.insights as ChromeKey),
    items: (content.insights ?? []).map((insight) =>
      insight.basis === 'assessment'
        ? { text: insight.text, badge: chrome('Assessment') }
        : present({ text: insight.text, badge: chrome('Sourced'), cites: insight.sources }),
    ),
  };
}

function datasetBlocks(dataset: PublicationDataset, { chrome }: PublicationLanguage): JsonValue[] {
  const columns = dataset.columns.map((column) =>
    present({
      key: column.key,
      label: column.label ?? column.key,
      type: column.type === undefined || column.type === 'text' ? undefined : column.type,
    }),
  );
  const blocks: JsonValue[] = [];
  if (dataset.description !== undefined) {
    blocks.push({ type: 'text', id: `data-${dataset.id}-note`, text: dataset.description });
  }
  const chart = dataset.chart;
  if (chart !== undefined) {
    const yColumn = dataset.columns.find((column) => column.key === chart.y);
    const xColumn = dataset.columns.find((column) => column.key === chart.x);
    blocks.push({
      type: 'chart',
      id: `data-${dataset.id}-chart`,
      kind: chart.kind,
      title: dataset.title,
      dataRef: dataset.id,
      x: present({ field: chart.x, label: xColumn?.label }),
      y: present({
        field: chart.y,
        label: yColumn?.label,
        format: yColumn?.type === 'percent' ? 'percent' : undefined,
      }),
      ...(chart.series === undefined ? {} : { series: { field: chart.series } }),
    });
  }
  // A chart already carries its own data table of the fields it plots, so a
  // separate table appears only when no chart is drawn or a column is left out.
  const plotted = new Set(chart === undefined ? [] : [chart.x, chart.y, chart.series]);
  if (dataset.columns.some((column) => !plotted.has(column.key))) {
    blocks.push({
      type: 'data-table',
      id: `data-${dataset.id}-table`,
      title: dataset.title,
      dataRef: dataset.id,
      columns,
    });
  }
  if (dataset.sources !== undefined && dataset.sources.length > 0) {
    blocks.push({
      type: 'text',
      id: `data-${dataset.id}-sources`,
      variant: 'caption',
      text: `${chrome(dataset.sources.length === 1 ? 'Source' : 'Sources')}:`,
      cites: dataset.sources,
    });
  }
  return blocks;
}

function referencesBlock(
  sources: readonly PublicationSource[],
  labels: PublicationLabels,
  { chrome }: PublicationLanguage,
): JsonValue {
  return {
    type: 'references',
    id: 'sources',
    title: chrome(labels.sources as ChromeKey),
    items: sources.map((source) => {
      const note = [
        source.publishedAt === undefined
          ? ''
          : chrome('Published {date}.', { date: source.publishedAt }),
        source.note ?? '',
      ]
        .filter((part) => part !== '')
        .join(' ');
      return present({
        id: source.id,
        title: source.title,
        href: source.url,
        authors: source.author,
        source: source.publisher,
        kind: source.kind,
        note: note === '' ? undefined : note,
      });
    }),
  };
}

/** A story of the front page and its place in the input. */
interface Placed {
  story: PublicationStory;
  index: number;
}

/** A block of the front page and how tall it is likely to be. */
interface Sized {
  block: JsonValue;
  height: Estimate;
}

interface FrontPage {
  lead: JsonValue[];
  secondary: JsonValue[];
  aside: JsonValue[];
  /** Top stories that went to the aside. */
  moved: number;
}

/**
 * The composer balances the front page from the content: a prefix of the top
 * stories may run under the lead, a suffix may close the aside, and the
 * takeaways go where the columns come out most even (publication-balance.ts).
 * A page with a rail reads lead and top stories as one column, so there the
 * only choices are what closes the aside.
 */
function frontPage(
  parts: {
    leads: Placed[];
    tops: Placed[];
    briefs: Sized | undefined;
    insights: Sized | undefined;
  },
  toBlock: (story: PublicationStory, index: number, prominence: 'lead' | 'feature') => JsonValue,
  railed: boolean,
): FrontPage {
  const { leads, tops, briefs, insights } = parts;
  const leadHeights = leads.map(({ story }, order) => storyEstimate(story, order === 0));
  const topHeights = tops.map(({ story }) => storyEstimate(story, false));
  const lead = leads.map(({ story, index }, order) =>
    toBlock(story, index, order === 0 ? 'lead' : 'feature'),
  );
  const feature = (placed: Placed[]): JsonValue[] =>
    placed.map(({ story, index }) => toBlock(story, index, 'feature'));
  const aside: JsonValue[] = briefs === undefined ? [] : [briefs.block];

  if (railed) {
    const plan = planRailedPage(leadHeights, topHeights, briefs?.height, insights?.height);
    const secondary = feature(tops.slice(0, tops.length - plan.toAside));
    aside.push(...feature(tops.slice(tops.length - plan.toAside)));
    if (insights !== undefined && lead.length > 0) {
      (plan.insights === 'aside' ? aside : secondary).push(insights.block);
    }
    return { lead, secondary, aside, moved: plan.toAside };
  }

  const plan = planFrontPage(leadHeights, topHeights, briefs?.height, insights?.height);
  const end = tops.length - plan.toRail;
  lead.push(...feature(tops.slice(0, plan.toLead)));
  const secondary = feature(tops.slice(plan.toLead, end));
  if (briefs !== undefined) aside.push(...feature(tops.slice(end)));
  if (insights !== undefined && lead.length > 0) {
    const target =
      plan.insights === 'rail' && aside.length > 0
        ? aside
        : plan.insights === 'secondary' && secondary.length > 0
          ? secondary
          : lead;
    target.push(insights.block);
  }
  return { lead, secondary, aside, moved: plan.toRail };
}

/** Expand an accepted publication input into a Page Spec object. */
export function expandPublication(
  content: PublicationContent,
  theme: string,
  labels: PublicationLabels,
): Record<string, JsonValue> {
  const language: PublicationLanguage = {
    chrome: chromeFor(content.locale),
    marks: numberMarks(content.locale),
  };
  const { chrome } = language;
  const prominence = resolveProminence(content.stories);
  const ids = storyIds(content);
  const storyId = (index: number) => ids[index] as string;
  const groups = topics(content, prominence, chrome(labels.more as ChromeKey));
  const topicId = (title: string) =>
    `topic-${groups.findIndex((topic) => topic.title === title) + 1}`;

  const leadStories: { story: PublicationStory; index: number }[] = [];
  const topStories: { story: PublicationStory; index: number }[] = [];
  const briefStories: PublicationStory[] = [];
  content.stories.forEach((story, index) => {
    const role = prominence[index];
    if (role === 'lead') leadStories.push({ story, index });
    else if (role === 'top') topStories.push({ story, index });
    else if (role === 'brief') briefStories.push(story);
  });
  // Without a lead the first top story (or the first topic story) heads the page.
  if (leadStories.length === 0 && topStories.length > 0) {
    leadStories.push(topStories.shift() as { story: PublicationStory; index: number });
  }
  const briefs: JsonValue[] = briefStories.map((story) =>
    present({ date: story.publishedAt, title: story.title, text: story.summary, href: story.url }),
  );
  const navTitles = [
    ...(content.sections ?? []).map((section) => section.title),
    ...groups.map((topic) => topic.title),
  ].filter((title, index, all) => all.indexOf(title) === index);
  const sections = navTitles
    .slice(0, PUBLICATION_LIMITS.sections)
    .map((title) =>
      groups.some((topic) => topic.title === title)
        ? { label: title, href: `#${topicId(title)}` }
        : title,
    );

  const blocks: JsonValue[] = [
    present({
      type: 'publication-header',
      id: 'masthead',
      name: content.issue.name,
      date: content.issue.date,
      issue: content.issue.number,
      edition: content.issue.edition,
      tagline: content.issue.tagline,
      description: content.issue.description,
      sections: sections.length === 0 ? undefined : sections,
    }),
  ];

  if (content.issue.note !== undefined) {
    blocks.push({
      type: 'section',
      id: 'note',
      surface: 'inverse',
      blocks: [{ type: 'text', id: 'note-text', text: content.issue.note }],
    });
  }

  const insights =
    content.insights === undefined || content.insights.length === 0
      ? undefined
      : insightBlock(content, labels, language);
  const highlights =
    content.highlights === undefined
      ? undefined
      : highlightsBlock(
          content.highlights,
          chrome,
          (reference) => `#${storyId(storyNamed(content, reference))}`,
        );
  const page = frontPage(
    {
      leads: leadStories,
      tops: topStories,
      briefs:
        briefStories.length === 0
          ? undefined
          : {
              block: {
                type: 'digest-list',
                id: 'briefs',
                title: chrome(labels.briefs as ChromeKey),
                items: briefs,
              },
              height: briefsEstimate(briefStories),
            },
      insights:
        insights === undefined
          ? undefined
          : {
              block: insights,
              height: listEstimate((content.insights ?? []).map((insight) => insight.text)),
            },
    },
    (story, index, prominence) => storyBlock(story, storyId(index), prominence, language),
    highlights !== undefined,
  );

  if (page.lead.length > 0) {
    // The aside is named for what it holds: briefs, then stories, then takeaways.
    const aside =
      page.moved > 0
        ? labels.more
        : briefs.length > 0
          ? labels.briefs
          : page.aside.length > 0
            ? labels.insights
            : undefined;
    blocks.push(
      present({
        type: 'editorial-layout',
        id: 'front-page',
        label: aside === undefined ? undefined : chrome(aside as ChromeKey),
        rail: highlights === undefined ? undefined : [highlights],
        lead: page.lead,
        secondary: page.secondary.length === 0 ? undefined : page.secondary,
        aside: page.aside.length === 0 ? undefined : page.aside,
      }),
    );
  } else {
    if (highlights !== undefined) blocks.push(highlights);
    if (briefs.length > 0) {
      blocks.push({
        type: 'digest-list',
        id: 'briefs',
        title: chrome(labels.briefs as ChromeKey),
        items: briefs,
      });
    }
  }

  if (insights !== undefined && page.lead.length === 0) {
    blocks.push({
      type: 'section',
      id: 'takeaways',
      title: chrome(labels.insights as ChromeKey),
      blocks: [insights],
    });
  }

  for (const topic of groups) {
    const stories = topic.stories.map(({ story, index }) =>
      storyBlock(story, storyId(index), 'feature', language, false),
    );
    const id = topicId(topic.title);
    blocks.push({
      type: 'section',
      id,
      title: topic.title,
      blocks: [
        ...(topic.description === undefined
          ? []
          : [{ type: 'text', id: `${id}-intro`, variant: 'lead', text: topic.description }]),
        stories.length === 1
          ? (stories[0] as JsonValue)
          : {
              type: 'grid',
              id: `${id}-stories`,
              // Two stories share the row; three or more run three across,
              // except four, which pair up rather than leave one alone.
              columns: stories.length === 4 ? 2 : Math.min(stories.length, 3),
              blocks: stories,
            },
      ],
    });
  }

  let datasets: Record<string, JsonValue> | undefined;
  if (content.datasets !== undefined && content.datasets.length > 0) {
    datasets = Object.fromEntries(content.datasets.map((dataset) => [dataset.id, dataset.rows]));
    blocks.push({
      type: 'section',
      id: 'data',
      title: chrome(labels.data as ChromeKey),
      blocks: content.datasets.flatMap((dataset) => datasetBlocks(dataset, language)),
    });
  }

  const engagement = engagementBlocks(
    content.stories,
    chrome(labels.engagement as ChromeKey),
    language,
  );
  if (engagement !== undefined) blocks.push(engagement);

  if (content.sources !== undefined && content.sources.length > 0) {
    blocks.push(referencesBlock(content.sources, labels, language));
  }

  return {
    version: 1,
    meta: present({
      title: content.issue.name,
      description: content.issue.description,
      locale: content.locale,
    }),
    theme: { preset: theme },
    ...(datasets === undefined ? {} : { datasets }),
    blocks,
  };
}
