/**
 * Checks of a publication input that the slot schema cannot express: ids are
 * unique and every citation names a listed source, stories name declared
 * sections, prominence counts fit the front page, briefs fit the rail, and each
 * dataset's rows, columns and chart agree. Every problem is reported at the
 * path of the value that causes it.
 */

import { type DiagnosticBag, pathIndex, pathKey } from '../diagnostics.js';
import { propMaxLength as capOf } from './block-limits.js';
import { platformKey } from './publication-engagement.js';
import { isReservedId, storyIds, storyNamed } from './publication-ids.js';
import {
  PUBLICATION_LIMITS as L,
  type PublicationContent,
  type PublicationDataset,
  type PublicationStory,
} from './publication-slots.js';

function error(bag: DiagnosticBag, path: string, message: string): void {
  bag.add({ code: 'SPEC_VALIDATION_ERROR', path, message });
}

function checkCitations(
  ids: readonly string[] | undefined,
  known: ReadonlySet<string>,
  path: string,
  bag: DiagnosticBag,
): void {
  // Repeats are refused by the slot schema (`uniqueItems`) before this runs.
  ids?.forEach((id, index) => {
    if (!known.has(id))
      error(bag, pathIndex(path, index), `no source has id "${id}"; add it to sources`);
  });
}

/** A comparison names each item once, and highlights one of them. */
function checkCompare(
  compare: NonNullable<PublicationStory['compare']>,
  path: string,
  bag: DiagnosticBag,
): void {
  const labels = new Set<string>();
  compare.items.forEach((item, index) => {
    if (labels.has(item.label)) {
      error(
        bag,
        pathKey(pathIndex(pathKey(path, 'items'), index), 'label'),
        `label "${item.label}" is given twice`,
      );
    }
    labels.add(item.label);
  });
  if (compare.highlight !== undefined && !labels.has(compare.highlight)) {
    error(bag, pathKey(path, 'highlight'), `names no item label: "${compare.highlight}"`);
  }
}

/** What a story says that a line in the brief rail has no place for. */
const NOT_IN_A_BRIEF = [
  'why',
  'caveat',
  'status',
  'figures',
  'compare',
  'quote',
  'signals',
] as const;

function checkDataset(
  dataset: PublicationDataset,
  path: string,
  known: ReadonlySet<string>,
  bag: DiagnosticBag,
): void {
  const types = new Map<string, string>();
  dataset.columns.forEach((column, index) => {
    if (types.has(column.key)) {
      error(
        bag,
        pathKey(pathIndex(pathKey(path, 'columns'), index), 'key'),
        `duplicate column "${column.key}"`,
      );
    }
    types.set(column.key, column.type ?? 'text');
  });
  dataset.rows.forEach((row, index) => {
    for (const [key, value] of Object.entries(row)) {
      const at = pathKey(pathIndex(pathKey(path, 'rows'), index), key);
      const type = types.get(key);
      if (type === undefined) {
        error(
          bag,
          at,
          `no column has key "${key}"; expected one of: ${[...types.keys()].join(', ')}`,
        );
      } else if (
        value !== null &&
        (type === 'number' || type === 'percent') &&
        typeof value !== 'number'
      ) {
        error(bag, at, `column "${key}" is ${type}, so the cell must be a number or null`);
      }
    }
  });
  const chart = dataset.chart;
  if (chart !== undefined) {
    const chartPath = pathKey(path, 'chart');
    for (const field of ['x', 'y', 'series'] as const) {
      const key = chart[field];
      if (key !== undefined && !types.has(key)) {
        error(bag, pathKey(chartPath, field), `no column has key "${key}"`);
      }
    }
    const yType = types.get(chart.y);
    if (yType !== undefined && yType !== 'number' && yType !== 'percent') {
      error(bag, pathKey(chartPath, 'y'), `column "${chart.y}" must be a number or percent column`);
    }
  }
  checkCitations(dataset.sources, known, pathKey(path, 'sources'), bag);
}

/** Cross-field checks of an accepted publication input. */
export function checkPublication(
  content: PublicationContent,
  path: string,
  bag: DiagnosticBag,
): void {
  const sourceIds = new Set<string>();
  content.sources?.forEach((source, index) => {
    if (sourceIds.has(source.id)) {
      error(
        bag,
        pathKey(pathIndex(pathKey(path, 'sources'), index), 'id'),
        `duplicate source id "${source.id}"`,
      );
    }
    sourceIds.add(source.id);
  });

  const sectionTitles = new Set<string>();
  content.sections?.forEach((section, index) => {
    if (sectionTitles.has(section.title)) {
      error(
        bag,
        pathKey(pathIndex(pathKey(path, 'sections'), index), 'title'),
        `duplicate section "${section.title}"`,
      );
    }
    sectionTitles.add(section.title);
  });

  const counts = { lead: 0, top: 0, brief: 0 };
  const briefText = capOf('digest-list', 'items', 'text');
  const given = new Set<string>();
  const pageIds = new Set(storyIds(content));
  content.stories.forEach((story, index) => {
    const storyPath = pathIndex(pathKey(path, 'stories'), index);
    if (story.id !== undefined) {
      const at = pathKey(storyPath, 'id');
      if (isReservedId(story.id, pageIds))
        error(bag, at, `"${story.id}" is an id the composer gives its own blocks; pick another`);
      else if (given.has(story.id)) error(bag, at, `duplicate story id "${story.id}"`);
      given.add(story.id);
    }
    if (story.prominence === 'brief') {
      for (const field of NOT_IN_A_BRIEF) {
        if (story[field] !== undefined)
          error(
            bag,
            pathKey(storyPath, field),
            `a brief shows no ${field}; raise its prominence to keep it`,
          );
      }
    }
    if (story.prominence === 'lead' || story.prominence === 'top' || story.prominence === 'brief') {
      counts[story.prominence] += 1;
    }
    if (
      content.sections !== undefined &&
      story.section !== undefined &&
      !sectionTitles.has(story.section)
    ) {
      error(
        bag,
        pathKey(storyPath, 'section'),
        `"${story.section}" is not in sections; expected one of: ${[...sectionTitles].join(', ')}`,
      );
    }
    if (
      story.prominence === 'brief' &&
      story.summary !== undefined &&
      story.summary.length > briefText
    ) {
      error(
        bag,
        pathKey(storyPath, 'summary'),
        `a brief's summary must be at most ${briefText} characters`,
      );
    }
    checkCitations(story.sources, sourceIds, pathKey(storyPath, 'sources'), bag);
    if (story.compare !== undefined)
      checkCompare(story.compare, pathKey(storyPath, 'compare'), bag);
    const platforms = new Set<string>();
    story.engagement?.forEach((observation, at) => {
      const observationPath = pathIndex(pathKey(storyPath, 'engagement'), at);
      const named = observation.platformName;
      if (observation.platform === 'other' && named === undefined) {
        error(
          bag,
          pathKey(observationPath, 'platformName'),
          'name the platform when it is other; counts are ranked per named platform',
        );
      } else if (observation.platform !== 'other' && named !== undefined) {
        error(
          bag,
          pathKey(observationPath, 'platformName'),
          `only an other platform takes a name; "${observation.platform}" already names one`,
        );
      }
      const key = platformKey(observation);
      if (platforms.has(key)) {
        error(
          bag,
          pathKey(observationPath, observation.platform === 'other' ? 'platformName' : 'platform'),
          `a second "${named ?? observation.platform}" observation; give one per platform`,
        );
      }
      platforms.add(key);
      const hasCount = ['views', 'likes', 'reposts', 'replies'].some(
        (metric) => observation[metric as 'views'] !== undefined,
      );
      if (!hasCount)
        error(bag, observationPath, 'needs at least one of views, likes, reposts, replies');
    });
  });
  const stories = pathKey(path, 'stories');
  if (counts.lead > L.leads)
    error(bag, stories, `at most ${L.leads} lead stories; mark the rest top`);
  if (counts.top > L.tops)
    error(bag, stories, `at most ${L.tops} top stories; mark the rest standard`);
  if (counts.brief > L.briefs)
    error(bag, stories, `at most ${L.briefs} briefs; mark the rest standard`);

  content.highlights?.forEach(({ story: reference }, index) => {
    if (reference === undefined) return;
    const at = pathKey(pathIndex(pathKey(path, 'highlights'), index), 'story');
    const place = storyNamed(content, reference);
    if (place < 0)
      error(bag, at, `no story has id "${reference}"; use a story's id, or story-N for the Nth`);
    else if (content.stories[place]?.prominence === 'brief')
      error(bag, at, 'a brief has no headline to link to; raise its prominence');
  });

  content.insights?.forEach((insight, index) => {
    const insightPath = pathIndex(pathKey(path, 'insights'), index);
    if (insight.basis === 'sourced' && (insight.sources ?? []).length === 0) {
      error(
        bag,
        pathKey(insightPath, 'sources'),
        'a sourced insight cites at least one source; otherwise mark it an assessment',
      );
    }
    checkCitations(insight.sources, sourceIds, pathKey(insightPath, 'sources'), bag);
  });

  const datasetIds = new Set<string>();
  content.datasets?.forEach((dataset, index) => {
    const datasetPath = pathIndex(pathKey(path, 'datasets'), index);
    if (datasetIds.has(dataset.id))
      error(bag, pathKey(datasetPath, 'id'), `duplicate dataset id "${dataset.id}"`);
    datasetIds.add(dataset.id);
    checkDataset(dataset, datasetPath, sourceIds, bag);
  });
}
