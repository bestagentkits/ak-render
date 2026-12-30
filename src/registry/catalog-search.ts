/**
 * Intent search over the block catalog.
 *
 * An agent that knows what it wants ("sortable table", "pricing") should not
 * have to load the whole catalog to find the block for it. `searchCatalog`
 * ranks block types by plain word overlap with the type name, tags, use cases,
 * category and summary. Words are folded to plain ASCII first, and Vietnamese
 * phrases ("biểu đồ", "bang gia") become the English words they mean through
 * a fixed alias table. There is no fuzzy matching, runtime locale or
 * randomness, so the same query against the same roster always returns the
 * same hits.
 */

import { CHART_KINDS } from '../blocks/chart/chart-kinds.js';
import { RenderError } from '../errors.js';
import { foldText } from '../internal/fold-text.js';
import type { BlockCategory } from './block-module.js';
import { expandVietnamese } from './catalog-search-vi.js';
import { BLOCK_DEFINITIONS } from './registry.js';
import type { BlockDefinition } from './roster.js';

export interface CatalogSearchHit {
  /** A block type, or `deck` for the document that is not a block. */
  type: string;
  category: BlockCategory | 'document';
  summary: string;
  score: number;
  /** How to get what the query named when it is not a block of its own, such as `kind: funnel`. */
  use?: string;
}

/**
 * Chart kinds that have no block of their own, so a search for one finds
 * `chart` and says which kind to set. `bar`, `line` and the like stay out:
 * they are words other blocks use too.
 */
export const CHART_KIND_WORDS: readonly string[] = CHART_KINDS.filter((kind) =>
  /^(?:donut|pie|scatter|histogram|heatmap|waterfall|funnel|gauge|treemap)$/u.test(kind),
);

/** Words that ask for a slide deck, which is a document and not a block. */
const DECK_WORDS: readonly string[] = [
  'deck',
  'slide',
  'presentation',
  'pitch',
  'keynote',
  'powerpoint',
  'pptx',
];

const DECK_SUMMARY =
  'Slide deck: its own document (kind: deck with slides), not a block of a page.';

/** Input bounds: a query is a short phrase, not a document. */
export const CATALOG_SEARCH_LIMITS = {
  maxQueryLength: 200,
  maxTokens: 8,
  defaultHits: 8,
  maxHits: 100,
} as const;

/** Points one query token earns per field it matches; fields add up. */
const WEIGHTS = {
  type: 3,
  typeSegment: 2,
  tag: 2,
  useCase: 2,
  category: 2,
  summary: 1,
} as const;

/**
 * Filler words that appear in most summaries ("and", "with") and would only
 * add ties. They are dropped from the query, never from the index.
 */
export const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'by',
  'for',
  'in',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
]);

/** Lowercase ASCII words after folding accents; anything else separates words. */
export function words(text: string): string[] {
  return foldText(text)
    .split(/[^a-z0-9]+/u)
    .filter((word) => word !== '');
}

/**
 * Two words match when they are equal or differ only by a plural `s`/`es`, so
 * "logs" finds `log-viewer` and "tables" finds `table`.
 */
export function sameWord(a: string, b: string): boolean {
  return a === b || a === `${b}s` || b === `${a}s` || a === `${b}es` || b === `${a}es`;
}

interface SearchIndexEntry {
  definition: BlockDefinition;
  typeSegments: string[];
  tagWords: string[];
  useCaseWords: string[];
  summaryWords: string[];
}

function indexEntry(definition: BlockDefinition): SearchIndexEntry {
  return {
    definition,
    typeSegments: words(definition.type),
    // A whole tag and each of its kebab segments both count as the tag.
    tagWords: definition.tags.flatMap((tag) => [tag, ...words(tag)]),
    useCaseWords: definition.useCases.flatMap(words),
    summaryWords: words(definition.summary),
  };
}

/** Built once: the default registry is static for the life of the process. */
const SEARCH_INDEX: readonly SearchIndexEntry[] = BLOCK_DEFINITIONS.map(indexEntry);

function tokenScore(token: string, entry: SearchIndexEntry): number {
  const has = (list: readonly string[]) => list.some((word) => sameWord(token, word));
  let score = 0;
  if (sameWord(token, entry.definition.type)) score += WEIGHTS.type;
  else if (has(entry.typeSegments)) score += WEIGHTS.typeSegment;
  if (has(entry.tagWords)) score += WEIGHTS.tag;
  if (has(entry.useCaseWords)) score += WEIGHTS.useCase;
  if (sameWord(token, entry.definition.category)) score += WEIGHTS.category;
  if (has(entry.summaryWords)) score += WEIGHTS.summary;
  return score;
}

/**
 * The distinct query words that are scored, in query order: Vietnamese phrases
 * swapped for their English words, then stop words removed.
 */
export function catalogSearchTokens(query: string): string[] {
  if (query.length > CATALOG_SEARCH_LIMITS.maxQueryLength) {
    throw new RenderError(
      'SPEC_VALIDATION_ERROR',
      `search query is longer than ${CATALOG_SEARCH_LIMITS.maxQueryLength} characters`,
      { path: 'query', details: { length: query.length } },
    );
  }
  const tokens = expandVietnamese(words(query)).filter((word) => !STOP_WORDS.has(word));
  return [...new Set(tokens)].slice(0, CATALOG_SEARCH_LIMITS.maxTokens);
}

/**
 * Rank block types against a short intent phrase. Sorted by score, highest
 * first, then by type in code-unit order; blocks that match no word are left
 * out, so an empty result means nothing matched.
 */
export function searchCatalog(
  query: string,
  limit: number = CATALOG_SEARCH_LIMITS.defaultHits,
): CatalogSearchHit[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > CATALOG_SEARCH_LIMITS.maxHits) {
    throw new RenderError(
      'SPEC_VALIDATION_ERROR',
      `search limit must be an integer from 1 to ${CATALOG_SEARCH_LIMITS.maxHits}`,
      { path: 'limit', details: { limit } },
    );
  }
  const tokens = catalogSearchTokens(query);
  if (tokens.length === 0) return [];

  const hits: CatalogSearchHit[] = [];
  for (const entry of SEARCH_INDEX) {
    let score = 0;
    for (const token of tokens) score += tokenScore(token, entry);
    const { type, category, summary } = entry.definition;
    const kinds =
      type === 'chart'
        ? CHART_KIND_WORDS.filter((kind) => tokens.some((token) => sameWord(token, kind)))
        : [];
    score += kinds.length * WEIGHTS.type;
    if (score === 0) continue;
    const use = kinds.length === 0 ? {} : { use: `kind: ${kinds.join(' or ')}` };
    hits.push({ type, category, summary, score, ...use });
  }
  hits.sort((a, b) => b.score - a.score || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
  if (tokens.some((token) => DECK_WORDS.some((word) => sameWord(token, word)))) {
    // First: a block that merely mentions slides (carousel) is not a deck.
    hits.unshift({
      type: 'deck',
      category: 'document',
      summary: DECK_SUMMARY,
      score: (hits[0]?.score ?? 0) + 1,
      use: 'describe deck',
    });
  }
  return hits.slice(0, limit);
}
