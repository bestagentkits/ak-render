import { describe, expect, it } from 'vitest';
import { composeSpec, validate } from '../../src/index.js';

type Content = Record<string, unknown>;
type Block = Record<string, unknown> & { type: string; id?: string; blocks?: Block[] };

const digest = (stories: Content[]) => ({
  intent: 'news-digest',
  content: { issue: { name: 'The Test Times' }, stories },
});

function blocksOf(value: unknown, out: Block[] = []): Block[] {
  if (Array.isArray(value)) for (const item of value) blocksOf(item, out);
  else if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.type === 'string') out.push(record as Block);
    for (const key of ['blocks', 'lead', 'secondary', 'aside']) blocksOf(record[key], out);
  }
  return out;
}

function compose(input: unknown) {
  const result = composeSpec(input);
  expect(result.diagnostics).toEqual([]);
  expect(validate(result.spec).diagnostics.filter((item) => item.severity === 'error')).toEqual([]);
  return result.spec as { blocks: unknown[] };
}

const stories = (input: unknown) =>
  blocksOf(compose(input).blocks).filter((block) => block.type === 'story');

const errors = (input: unknown) =>
  composeSpec(input).diagnostics.map((item) => [item.path, item.message]);

const EXTRAS = {
  figures: [
    { label: 'SWE-Marathon', value: '85.0%' },
    { label: 'API price', value: '-50%' },
  ],
  compare: {
    title: 'Index',
    unit: 'points',
    items: [
      { label: 'Opus', value: 65 },
      { label: 'Grok', value: 60 },
    ],
    highlight: 'Grok',
  },
  quote: { text: 'It ships today.', attribution: 'The maker' },
  signals: [{ source: 'Hacker News', value: 554, unit: 'points', basis: 'reported' }],
};

describe('compose: story exhibits', () => {
  it('turns figures, a comparison and a quote into blocks of the story', () => {
    const [story] = stories(digest([{ title: 'A story', ...EXTRAS }]));
    expect(story?.blocks).toEqual([
      { type: 'stats', items: EXTRAS.figures },
      {
        type: 'chart',
        kind: 'bar',
        title: 'Index (points)',
        labels: ['Opus', 'Grok'],
        series: [{ label: 'points', values: [65, 60] }],
        highlight: 'Grok',
      },
      { type: 'quote', text: 'It ships today.', cite: 'The maker' },
    ]);
    expect(story?.signals).toEqual(EXTRAS.signals);
  });

  it('names the series after the title when there is no unit', () => {
    const { unit: _, highlight: __, ...compare } = EXTRAS.compare;
    const [story] = stories(digest([{ title: 'A story', compare }]));
    expect(story?.blocks).toEqual([
      {
        type: 'chart',
        kind: 'bar',
        title: 'Index',
        labels: ['Opus', 'Grok'],
        series: [{ label: 'Index', values: [65, 60] }],
      },
    ]);
  });

  it.each(['figures', 'compare', 'quote', 'signals'] as const)(
    'moves to stable ids when a story has `%s`',
    (field) => {
      const ids = stories(digest([{ title: 'A story', [field]: EXTRAS[field] }])).map(
        (block) => block.id,
      );
      expect(ids[0]).toMatch(/^st-/u);
    },
  );

  it('expands an input with engagement alone as it always has', () => {
    const [story] = stories(
      digest([
        { title: 'A story', engagement: [{ platform: 'hackernews', basis: 'reported', likes: 5 }] },
      ]),
    );
    expect(story?.id).toBe('story-1');
    expect(story).not.toHaveProperty('blocks');
    expect(story).not.toHaveProperty('signals');
  });

  it.each(['figures', 'compare', 'quote', 'signals'] as const)(
    'refuses `%s` on a brief, which could not show it',
    (field) => {
      expect(
        errors(
          digest([
            { title: 'Lead' },
            { title: 'A brief', prominence: 'brief', [field]: EXTRAS[field] },
          ]),
        ),
      ).toEqual([
        [
          `content.stories[1].${field}`,
          `a brief shows no ${field}; raise its prominence to keep it`,
        ],
      ]);
    },
  );

  it('refuses a highlight that names no item, and a label given twice', () => {
    expect(
      errors(digest([{ title: 'A story', compare: { ...EXTRAS.compare, highlight: 'Nobody' } }])),
    ).toEqual([['content.stories[0].compare.highlight', 'names no item label: "Nobody"']]);
    const items = [
      { label: 'Opus', value: 1 },
      { label: 'Opus', value: 2 },
    ];
    expect(errors(digest([{ title: 'A story', compare: { title: 'Index', items } }]))).toEqual([
      ['content.stories[0].compare.items[1].label', 'label "Opus" is given twice'],
    ]);
  });
});
