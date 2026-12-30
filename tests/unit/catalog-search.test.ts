import { describe, expect, it } from 'vitest';
import { describeMany, isRenderError, type RenderError, searchCatalog } from '../../src/index.js';
import { MOTION_RECIPES } from '../../src/motion/recipes.js';
import {
  CHART_KIND_WORDS,
  catalogSearchTokens,
  STOP_WORDS,
  sameWord,
  words,
} from '../../src/registry/catalog-search.js';
import { expandVietnamese, VI_ALIASES } from '../../src/registry/catalog-search-vi.js';
import { compactDescription } from '../../src/registry/describe-many.js';
import { blockTypes, describe as describeBlock } from '../../src/registry/registry.js';

const registered = new Set(blockTypes());
const has = (type: string) => registered.has(type);

function thrown(action: () => unknown): RenderError {
  try {
    action();
  } catch (error) {
    if (isRenderError(error)) return error;
    throw error;
  }
  throw new Error('expected a RenderError');
}

describe('searchCatalog', () => {
  it('scores an exact type above a type segment, and a tag or use case above a summary word', () => {
    const [kbd] = searchCatalog('kbd');
    expect(kbd).toMatchObject({ type: 'kbd', category: 'content' });
    // Exact type 3, plus "Kbd:" in the summary 1.
    expect(kbd?.score).toBe(4);

    // "diagram" is a type segment (2), a tag (2), a use-case word (2) and a summary word (1).
    expect(searchCatalog('diagram')[0]).toMatchObject({ type: 'diagram-panel', score: 7 });
  });

  it('adds up every query word and scores the category name', () => {
    const hits = searchCatalog('architecture diagram');
    expect(hits[0]?.type).toBe('diagram-panel');
    const media = new Map(searchCatalog('media', 100).map((hit) => [hit.type, hit.score]));
    const inMedia = blockTypes().filter((type) => describeBlock(type).category === 'media');
    expect(inMedia.length).toBeGreaterThan(0);
    for (const type of inMedia) expect(media.get(type) ?? 0, type).toBeGreaterThanOrEqual(2);
  });

  it('breaks score ties by type in code-unit order and never returns a zero score', () => {
    const hits = searchCatalog('media', 100);
    for (let index = 1; index < hits.length; index += 1) {
      const previous = hits[index - 1];
      const current = hits[index];
      if (previous === undefined || current === undefined) continue;
      expect(previous.score).toBeGreaterThanOrEqual(current.score);
      if (previous.score === current.score) expect(previous.type < current.type).toBe(true);
    }
    expect(hits.every((hit) => hit.score > 0)).toBe(true);
  });

  it('is deterministic and honours the hit limit', () => {
    expect(searchCatalog('table rows')).toEqual(searchCatalog('table rows'));
    expect(searchCatalog('interaction')).toHaveLength(8);
    expect(searchCatalog('interaction', 2)).toHaveLength(2);
  });

  it('matches a plural against a singular word', () => {
    // Both table blocks are a right answer to a plural query for tables.
    expect(['table', 'data-table']).toContain(searchCatalog('tables')[0]?.type);
    expect(searchCatalog('shortcuts')[0]?.type).toBe('kbd');
  });

  it('tokenizes to at most 8 distinct lowercase ASCII words without filler words', () => {
    expect(catalogSearchTokens('Sortable TABLE, sortable; with the rows')).toEqual([
      'sortable',
      'table',
      'rows',
    ]);
    expect(catalogSearchTokens('a b c d e f g h i j')).toEqual([
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
      'i',
    ]);
    expect(searchCatalog('   ')).toEqual([]);
    expect(searchCatalog('the and with')).toEqual([]);
    expect(searchCatalog('zzzqqq')).toEqual([]);
  });

  it('rejects an oversized query and an out-of-range limit', () => {
    expect(thrown(() => searchCatalog('x'.repeat(201))).path).toBe('query');
    expect(searchCatalog('x'.repeat(200))).toEqual([]);
    for (const limit of [0, 1.5, 101, Number.NaN]) {
      expect(thrown(() => searchCatalog('table', limit)).path).toBe('limit');
    }
  });

  it('ranks the expected block first for common intents', () => {
    const golden: [query: string, type: string][] = [
      ['sortable table', 'data-table'],
      ['pricing', 'pricing'],
      ['logs', 'log-viewer'],
      ['kanban board', 'kanban'],
      ['compare benchmark', 'benchmark-comparison'],
      ['faq', 'accordion'],
      ['keyboard shortcut', 'kbd'],
      ['architecture diagram', 'diagram-panel'],
    ];
    for (const [query, type] of golden) {
      // A block another package adds is asserted once it is registered.
      if (!has(type)) continue;
      expect(searchCatalog(query)[0]?.type, query).toBe(type);
    }
  });

  it('finds a filter for "filter rows by status" in the top three', () => {
    const top = searchCatalog('filter rows by status', 3).map((hit) => hit.type);
    expect(top).toContain(has('filter-bar') ? 'filter-bar' : 'search');
  });
});

describe('searchCatalog in Vietnamese', () => {
  /** Every word the block index can match, built the way the index builds it. */
  const vocabulary = blockTypes().flatMap((type) => {
    const definition = describeBlock(type);
    return [
      definition.type,
      ...words(definition.type),
      ...definition.tags.flatMap((tag) => [tag, ...words(tag)]),
      ...definition.useCases.flatMap(words),
      definition.category,
      ...(type === 'chart' ? CHART_KIND_WORDS : []),
      ...words(definition.summary),
    ];
  });
  const indexed = (word: string) => vocabulary.some((entry) => sameWord(word, entry));
  // Motion search shares the tokenizer, so its words count as English too.
  const motionVocabulary = MOTION_RECIPES.flatMap((recipe) => [
    ...words(recipe.id),
    ...recipe.aliases.flatMap(words),
    ...(recipe.targets === '*' ? [] : recipe.targets.flatMap(words)),
    ...recipe.triggers.flatMap(words),
    ...words(recipe.purpose),
  ]);
  const english = (word: string) =>
    STOP_WORDS.has(word) ||
    indexed(word) ||
    motionVocabulary.some((entry) => sameWord(word, entry));

  it('folds diacritics and đ, so accented and unaccented queries match alike', () => {
    expect(words('Biểu ĐỒ cột, Đường')).toEqual(['bieu', 'do', 'cot', 'duong']);
    const pairs: [accented: string, plain: string][] = [
      ['biểu đồ', 'bieu do'],
      ['bảng giá', 'bang gia'],
      ['dòng thời gian', 'dong thoi gian'],
      ['câu hỏi thường gặp', 'cau hoi thuong gap'],
      ['sơ đồ kiến trúc', 'so do kien truc'],
    ];
    for (const [accented, plain] of pairs) {
      expect(searchCatalog(accented), accented).toEqual(searchCatalog(plain));
      expect(searchCatalog(accented).length, accented).toBeGreaterThan(0);
    }
  });

  it('swaps the longest Vietnamese phrase for its English words', () => {
    expect(catalogSearchTokens('biểu đồ cột')).toEqual(['chart']);
    expect(catalogSearchTokens('bảng giá')).toEqual(['pricing']);
    expect(catalogSearchTokens('danh sách kiểm tra')).toEqual(['checklist']);
    expect(expandVietnamese(['bang', 'sortable', 'bieu', 'do'])).toEqual([
      'table',
      'sortable',
      'chart',
    ]);
    // Words that start no phrase stay as they are.
    expect(expandVietnamese(['xyz', 'do'])).toEqual(['xyz', 'do']);
  });

  it('ranks the expected block first for common Vietnamese intents', () => {
    const golden: [query: string, type: string][] = [
      ['biểu đồ', 'chart'],
      ['bieu do cot', 'chart'],
      ['bảng giá', 'pricing'],
      ['dòng thời gian', 'timeline'],
      ['dong thoi gian', 'timeline'],
      ['câu hỏi thường gặp', 'accordion'],
      ['sơ đồ kiến trúc', 'diagram-panel'],
      ['nhật ký', 'log-viewer'],
      ['lộ trình', 'roadmap'],
      ['phím tắt', 'kbd'],
      ['bảng dữ liệu', 'data-table'],
      ['bang sortable', 'data-table'],
      ['thanh lọc', 'filter-bar'],
    ];
    for (const [query, type] of golden) {
      if (!has(type)) continue;
      expect(searchCatalog(query)[0]?.type, query).toBe(type);
    }
  });

  it('ranks a Vietnamese intent exactly like its English words', () => {
    const pairs: [vietnamese: string, englishQuery: string][] = [
      ['bảng', 'table'],
      ['biểu đồ', 'chart'],
      ['bảng giá', 'pricing'],
      ['lọc các dòng theo trạng thái', 'filter rows by status'],
      ['lọc bảng theo trạng thái', 'filter table status'],
      ['bảng dữ liệu có bộ lọc', 'data table filter'],
      ['hai cột', 'two column'],
      ['báo cáo kiểm thử', 'report tests'],
    ];
    for (const [vietnamese, englishQuery] of pairs) {
      expect(searchCatalog(vietnamese), vietnamese).toEqual(searchCatalog(englishQuery));
    }
  });

  it('reads a phrase that shares a word with an alias by the phrase', () => {
    // "giá trị" is value, not "giá" (price); "báo cáo" is a report, not a newspaper.
    expect(searchCatalog('giá trị kpi')[0]?.type).toBe('kpi');
    expect(catalogSearchTokens('báo cáo')).toEqual(['report']);
    expect(catalogSearchTokens('ma trận rủi ro')).toEqual(['matrix', 'risk']);
    expect(searchCatalog('ma trận rủi ro')[0]?.type).toBe('risk-matrix');
    expect(catalogSearchTokens('lịch sự kiện')).toEqual(['calendar', 'events']);
    expect(catalogSearchTokens('chuyển động')).toEqual([]);
    expect(catalogSearchTokens('đồng hồ')).toEqual([]);
  });

  it('keeps every alias key out of the English index and every value inside it', () => {
    for (const [key, values] of Object.entries(VI_ALIASES)) {
      const keyWords = key.split(' ');
      expect(keyWords.join(' '), key).toBe(words(key).join(' '));
      // A key made only of English words would change an English query.
      expect(keyWords.every(english), key).toBe(false);
      if (keyWords.length === 1) expect(english(key), key).toBe(false);
      for (const value of values) expect(indexed(value), `${key} -> ${value}`).toBe(true);
    }
  });
});

describe('describeMany', () => {
  it('follows the input order and drops duplicates', () => {
    const contracts = describeMany(['tabs', 'kpi', 'tabs', 'hero']);
    expect(contracts.map((contract) => contract.type)).toEqual(['tabs', 'kpi', 'hero']);
    expect(contracts[0]).toEqual(describeBlock('tabs'));
  });

  it('returns the compact one-line-per-prop form on request', () => {
    const [kpi] = describeMany(['kpi'], { compact: true });
    expect(kpi).toBeDefined();
    expect(kpi?.props).toContain('items: list<object>, required');
    expect(kpi?.props).toContain('items[].trend: string, enum up|down|flat');
    expect(kpi?.props).toContain('items[].series: list<number>');
    expect(Object.keys(kpi ?? {})).toEqual([
      'type',
      'kind',
      'version',
      'category',
      'summary',
      'props',
      'motion',
    ]);
    expect(kpi?.motion).toEqual(['figure-roll']);
    expect(JSON.stringify(kpi)).not.toContain('description');
  });

  it('prints a repeated shape or long enum once and references it after', () => {
    const [chart] = describeMany(['chart'], { compact: true });
    expect(chart?.props).toContain('y: object, like x');
    expect(chart?.props).toContain('value: object, like x');
    expect(chart?.props.some((line) => line.startsWith('y.'))).toBe(false);
    expect(chart?.props.filter((line) => line.startsWith('x.')).length).toBeGreaterThan(0);

    const [benchmark] = describeMany(['benchmark-comparison'], { compact: true });
    const format = benchmark?.props.find((line) => line.startsWith('format:'));
    expect(format).toBe('format: string, enum as metrics[].format');
  });

  it('keeps slots and actions in the compact form', () => {
    const [card] = describeMany(['card'], { compact: true });
    expect(card?.slots?.length).toBeGreaterThan(0);
    const withActions = blockTypes()
      .map((type) => describeBlock(type))
      .find((definition) => definition.actions.length > 0);
    expect(withActions).toBeDefined();
    if (withActions === undefined) return;
    expect(compactDescription(withActions).actions).toEqual([...withActions.actions]);
  });

  it('fails for an unknown type with up to three closest types', () => {
    const error = thrown(() => describeMany(['hero', 'diagram-chart']));
    expect(error.code).toBe('SPEC_UNKNOWN_BLOCK');
    expect(error.message).toContain('unknown block type "diagram-chart"; closest: ');
    const closest = error.details?.closest as string[];
    expect(closest.length).toBeGreaterThan(0);
    expect(closest.length).toBeLessThanOrEqual(3);
    expect(closest).toContain('diagram-panel');
  });

  it('takes 1 to 12 distinct types', () => {
    expect(thrown(() => describeMany([])).code).toBe('SPEC_VALIDATION_ERROR');
    const many = blockTypes().slice(0, 13);
    expect(thrown(() => describeMany(many)).details?.count).toBe(13);
    expect(describeMany([...many.slice(0, 12), many[0] ?? 'hero'])).toHaveLength(12);
  });
});
