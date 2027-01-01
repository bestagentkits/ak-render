/**
 * Engagement observations of a publication, one table per platform.
 *
 * Counts from different platforms measure different things (a Hacker News
 * point is not an X view), so they are never added, compared or ranked across
 * platforms: each platform gets its own ranked list, ordered by that
 * platform's own leading count, with every entry saying whether the count was
 * reported by the platform or inferred by the author (marked ≈). A story without a count for the leading
 * metric gets no rank rather than a guessed one.
 */

import { PLATFORM_LABELS } from '../blocks/social/social-fields.js';
import { METRICS, type Metric, metricNoun } from '../blocks/social/social-render.js';
import { formatValue } from '../data/format-value.js';
import type { JsonValue } from '../json.js';
import type { Chrome, ChromeKey } from '../render/chrome-strings.js';
import { propMaxLength as cap } from './block-limits.js';
import type { PublicationLanguage } from './publication-expand.js';
import type { EngagementObservation, PublicationStory } from './publication-slots.js';

type Platform = EngagementObservation['platform'];

/**
 * Which platform an observation belongs to. Each `other` platform is its own
 * group under the name the author gave it, so a Substack count is never ranked
 * against a forum count.
 */
export function platformKey(observation: EngagementObservation): string {
  return observation.platform === 'other'
    ? `other:${(observation.platformName ?? '').trim().toLowerCase()}`
    : observation.platform;
}

/** The platform's name as a table title and in a phrase. */
export function platformName(observation: EngagementObservation, chrome: Chrome): string {
  return observation.platform === 'other'
    ? (observation.platformName ?? chrome('another platform'))
    : PLATFORM_LABELS[observation.platform];
}

/** Platforms where reach leads; elsewhere the vote or like count does. */
const VIEW_LED: ReadonlySet<Platform> = new Set(['x', 'youtube', 'threads', 'linkedin']);

interface Row {
  story: PublicationStory;
  order: number;
  observation: EngagementObservation;
}

/** Counts in the platform's own nouns: "812 points · 341 comments". */
function countsLine(
  platform: Platform,
  observation: EngagementObservation,
  { chrome, marks }: PublicationLanguage,
): string {
  return METRICS.flatMap((metric) => {
    const value = observation[metric];
    if (value === undefined) return [];
    const shown = formatValue(value, { format: 'compact', marks });
    const noun = chrome(metricNoun(platform, metric, value) as ChromeKey);
    return [`${observation.basis === 'inferred' ? '≈' : ''}${shown} ${noun}`];
  }).join(' · ');
}

/** One platform's stories, ranked by its own leading count. */
function platformList(
  id: string,
  name: string,
  platform: Platform,
  rows: Row[],
  language: PublicationLanguage,
): JsonValue {
  const { chrome } = language;
  const preference: readonly Metric[] = VIEW_LED.has(platform)
    ? ['views', 'likes', 'replies', 'reposts']
    : ['likes', 'views', 'replies', 'reposts'];
  const leading =
    preference.find((metric) => rows.some((row) => row.observation[metric] !== undefined)) ??
    'likes';
  const sorted = [...rows].sort((a, b) => {
    const av = a.observation[leading];
    const bv = b.observation[leading];
    if (av === undefined || bv === undefined) {
      return av === bv ? a.order - b.order : av === undefined ? 1 : -1;
    }
    return bv - av || a.order - b.order;
  });
  let rank = 0;
  const titleMax = cap('digest-list', 'items', 'title');
  const textMax = cap('digest-list', 'items', 'text');
  const items = sorted.map((row) => {
    const ranked = row.observation[leading] !== undefined;
    if (ranked) rank += 1;
    const title = ranked ? `${rank}. ${row.story.title}` : row.story.title;
    const counts = countsLine(platform, row.observation, language);
    const text = [
      counts,
      chrome(row.observation.basis),
      row.observation.asOf === undefined
        ? ''
        : chrome('as of {date}', { date: row.observation.asOf }),
    ]
      .filter((part) => part !== '')
      .join(' · ');
    const href = row.observation.url ?? row.story.url;
    return {
      title: title.length <= titleMax ? title : row.story.title,
      ...(text.length <= textMax ? { text } : { text: counts }),
      ...(href === undefined ? {} : { href }),
    };
  });
  return {
    type: 'digest-list',
    id,
    title: chrome('{name}, by {noun}', {
      name,
      noun: chrome(metricNoun(platform, leading, 2) as ChromeKey),
    }),
    items,
  };
}

/** The engagement section, or nothing when no story carries an observation. */
export function engagementBlocks(
  stories: readonly PublicationStory[],
  title: string,
  language: PublicationLanguage,
): JsonValue | undefined {
  const { chrome } = language;
  const byPlatform = new Map<string, Row[]>();
  stories.forEach((story, order) => {
    for (const observation of story.engagement ?? []) {
      const key = platformKey(observation);
      const rows = byPlatform.get(key) ?? [];
      rows.push({ story, order, observation });
      byPlatform.set(key, rows);
    }
  });
  if (byPlatform.size === 0) return undefined;
  const inferred = [...byPlatform.values()].some((rows) =>
    rows.some((row) => row.observation.basis === 'inferred'),
  );
  let others = 0;
  const lists = [...byPlatform.values()].map((rows) => {
    const first = (rows[0] as Row).observation;
    const id =
      first.platform === 'other' ? `engagement-other-${++others}` : `engagement-${first.platform}`;
    return platformList(id, platformName(first, chrome), first.platform, rows, language);
  });
  return {
    type: 'section',
    id: 'engagement',
    title,
    blocks: [
      {
        type: 'text',
        id: 'engagement-note',
        variant: 'caption',
        text: [
          chrome(
            'Each platform is ranked on its own counts; counts are never added or compared across platforms.',
          ),
          ...(inferred
            ? [chrome('Inferred counts are the author’s estimates, not platform figures.')]
            : []),
        ].join(' '),
      },
      lists.length === 1
        ? (lists[0] as JsonValue)
        : {
            type: 'grid',
            id: 'engagement-platforms',
            columns: Math.min(lists.length, 3),
            blocks: lists,
          },
    ],
  };
}
