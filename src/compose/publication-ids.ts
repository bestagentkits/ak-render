/**
 * Which ids a publication's stories get, and whether the input asks for
 * anything an older composer did not offer. An input that uses no such field
 * expands exactly as it always has, positional `story-N` ids included.
 */

import { stableHash } from '../hash.js';
import { ENGAGEMENT_PLATFORMS, type PublicationContent } from './publication-slots.js';

/** The story fields an older composer did not offer. */
const STORY_FIELDS = [
  'id',
  'why',
  'caveat',
  'status',
  'figures',
  'compare',
  'quote',
  'signals',
] as const;

/** The one test every new composed output hangs on. */
export function usesNewFields(content: PublicationContent): boolean {
  return (
    content.highlights !== undefined ||
    content.issue.note !== undefined ||
    content.stories.some((story) => STORY_FIELDS.some((field) => story[field] !== undefined)) ||
    (content.sources ?? []).some((source) => source.kind !== undefined)
  );
}

/**
 * The ids the composer gives its own blocks, and the ones the compiled page
 * gives its own parts: a reference entry is `ref-<source>`, and `ak-` opens the
 * page's own ids.
 */
const RESERVED = new RegExp(
  `^(?:masthead|note(?:-text)?|highlights|front-page|briefs|insights|takeaways|data|sources|story-\\d+|topic-\\d+(?:-intro|-stories)?|data-.+-(?:chart|note|table|sources)|engagement(?:-(?:note|platforms|other-\\d+|${ENGAGEMENT_PLATFORMS.join('|')}))?|(?:ref|ak)-.+)$`,
  'u',
);

/**
 * Whether a story may not take `id`, because a link to it would land on
 * something else. A headline or heading takes `<id>-title`, so that form of a
 * reserved id or of another story's id is taken too.
 */
export function isReservedId(id: string, stories: ReadonlySet<string>): boolean {
  if (RESERVED.test(id)) return true;
  const base = /^(.+)-title$/u.exec(id)?.[1];
  return base !== undefined && (RESERVED.test(base) || stories.has(base));
}

/**
 * One id per story, in order. With a new field in the input, an id follows the
 * story rather than its place: the authored one, else a hash of its url or
 * title, suffixed when another story already has it.
 */
export function storyIds(content: PublicationContent): string[] {
  if (!usesNewFields(content)) return content.stories.map((_, index) => `story-${index + 1}`);
  const taken = new Set(content.stories.flatMap((story) => story.id ?? []));
  return content.stories.map((story) => {
    if (story.id !== undefined) return story.id;
    const base = `st-${stableHash(story.url ?? story.title)}`;
    let id = base;
    for (let count = 2; taken.has(id); count += 1) id = `${base}-${count}`;
    taken.add(id);
    return id;
  });
}

/**
 * The place of the story a reference names: by the id it gets, or as
 * `story-N`, the Nth story of the input. -1 when no story answers to it.
 */
export function storyNamed(content: PublicationContent, reference: string): number {
  const named = storyIds(content).indexOf(reference);
  if (named >= 0) return named;
  const place = /^story-([1-9]\d*)$/u.exec(reference);
  const index = place === null ? -1 : Number(place[1]) - 1;
  return index < content.stories.length ? index : -1;
}
