import { describe, expect, it } from 'vitest';
import { composeSpec, validate } from '../../src/index.js';

type Content = Record<string, unknown>;
type Block = Record<string, unknown> & { type: string; id?: string };

const story = (title: string, extra: Content = {}) => ({ title, ...extra });
const digest = (stories: Content[], content: Content = {}) => ({
  intent: 'news-digest',
  content: { issue: { name: 'The Test Times' }, stories, ...content },
});

/** Every block of a spec, depth first, through slots. */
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
  return result.spec as { blocks: unknown[] };
}

const storyIds = (input: unknown) =>
  blocksOf(compose(input).blocks)
    .filter((block) => block.type === 'story')
    .map((block) => [block.title, block.id]);

const errors = (input: unknown) =>
  composeSpec(input).diagnostics.map((item) => [item.path, item.message]);

describe('compose: story ids', () => {
  const stories = [story('First'), story('Second'), story('Third')];

  it('keeps positional ids for an input that uses no new field', () => {
    expect(storyIds(digest(stories))).toEqual([
      ['First', 'story-1'],
      ['Second', 'story-2'],
      ['Third', 'story-3'],
    ]);
  });

  it('keeps an authored id and gives the other stories ids from their url or title', () => {
    const ids = storyIds(digest([story('First', { id: 'opening' }), ...stories.slice(1)]));
    expect(ids[0]).toEqual(['First', 'opening']);
    for (const [, id] of ids.slice(1)) expect(id).toMatch(/^st-[0-9a-z]{14}$/u);
    expect(ids[1]?.[1]).not.toBe(ids[2]?.[1]);
  });

  it.each([
    ['why', { why: 'Because.' }],
    ['caveat', { caveat: 'Maybe.' }],
    ['status', { status: ['new'] }],
  ])('moves to stable ids when a story has `%s`', (_, extra) => {
    const [first, second] = storyIds(digest([story('First', extra), story('Second')]));
    expect(first?.[1]).toMatch(/^st-/u);
    expect(second?.[1]).toMatch(/^st-/u);
  });

  it('moves to stable ids when a source states its kind', () => {
    const input = digest([story('First')], {
      sources: [{ id: 'a', title: 'A', kind: 'press' }],
    });
    expect(storyIds(input)[0]?.[1]).toMatch(/^st-/u);
  });

  it('follows the url when there is one, whatever the order or title', () => {
    const linked = (title: string) =>
      story(title, { url: 'https://example.test/a', why: 'Because.' });
    const alone = storyIds(digest([linked('One title')]))[0]?.[1];
    const moved = storyIds(digest([story('Earlier'), linked('Another title')]));
    expect(moved.find(([title]) => title === 'Another title')?.[1]).toBe(alone);
  });

  it('suffixes a repeated url or title, and an id an author already took', () => {
    const repeated = storyIds(
      digest([story('Same', { why: 'a' }), story('Same', { why: 'b' }), story('Same')]),
    ).map(([, id]) => id as string);
    const [base] = repeated;
    expect(repeated).toEqual([base, `${base}-2`, `${base}-3`]);
    const taken = storyIds(digest([story('Same'), story('Other', { id: base })]));
    expect(taken.map(([, id]) => id)).toEqual([`${base}-2`, base]);
  });

  it('reports a repeated id and an id the composer uses, at their paths', () => {
    expect(
      errors(
        digest([
          story('First', { id: 'same' }),
          story('Second', { id: 'same' }),
          story('Third', { id: 'front-page' }),
          story('Fourth', { id: 'story-9' }),
          story('Fifth', { id: 'topic-1-stories' }),
          story('Sixth', { id: 'data-sales-chart' }),
          story('Seventh', { id: 'engagement-x' }),
        ]),
      ),
    ).toEqual([
      ['content.stories[1].id', 'duplicate story id "same"'],
      ...[2, 3, 4, 5, 6].map((index) => [
        `content.stories[${index}].id`,
        expect.stringContaining('is an id the composer gives its own blocks'),
      ]),
    ]);
    expect(errors(digest([story('A', { id: 'engagement-ring' })]))).toEqual([]);
  });

  it('refuses an id that a link would land on something else', () => {
    const taken = (id: string) =>
      errors(digest([story('First', { id: 'opening' }), story('Second', { id })]));
    // A reference entry, the page's own parts, and another block's headline.
    for (const id of ['ref-a', 'ak-main-content', 'opening-title', 'briefs-title']) {
      expect(taken(id), id).toEqual([
        [
          'content.stories[1].id',
          expect.stringContaining('is an id the composer gives its own blocks'),
        ],
      ]);
    }
    for (const id of ['referendum', 'akira', 'new-job-title']) expect(taken(id), id).toEqual([]);
  });

  it('refuses annotations on a brief, whose rail line has no room for them', () => {
    expect(
      errors(
        digest([
          story('First'),
          story('Short', { prominence: 'brief', why: 'w', caveat: 'c', status: ['new'] }),
        ]),
      ),
    ).toEqual(
      ['why', 'caveat', 'status'].map((field) => [
        `content.stories[1].${field}`,
        `a brief shows no ${field}; raise its prominence to keep it`,
      ]),
    );
  });

  it('compiles links to the authored id', () => {
    const spec = compose(
      digest([story('First', { id: 'opening' }), story('Second')], {
        insights: [{ text: 'Read it.', basis: 'assessment' }],
      }),
    );
    expect(validate(spec).ok).toBe(true);
  });
});

describe('compose: annotations and source kinds', () => {
  it('passes why, caveat, status and kind through to the blocks', () => {
    const spec = compose(
      digest(
        [
          story('First', {
            why: 'Because.',
            caveat: 'Maybe.',
            status: ['rumor'],
            sources: ['a'],
          }),
        ],
        { sources: [{ id: 'a', title: 'A', kind: 'community' }] },
      ),
    );
    const blocks = blocksOf(spec.blocks);
    expect(blocks.find((block) => block.type === 'story')).toMatchObject({
      why: 'Because.',
      caveat: 'Maybe.',
      status: ['rumor'],
    });
    expect(blocks.find((block) => block.type === 'references')?.items).toEqual([
      { id: 'a', title: 'A', kind: 'community' },
    ]);
  });

  it('takes a source kind in an investment report', () => {
    const spec = compose({
      intent: 'investment-report',
      content: {
        title: 'Report',
        thesis: { summary: 'Summary.' },
        sources: [{ title: 'Filing', kind: 'official' }, { title: 'Memo' }],
      },
    });
    expect(blocksOf(spec.blocks).find((block) => block.type === 'references')?.items).toEqual([
      { id: '1', title: 'Filing', kind: 'official' },
      { id: '2', title: 'Memo' },
    ]);
  });

  it('reports a value outside the lists at its path', () => {
    expect(
      errors(
        digest([story('First', { status: ['hot'] })], {
          sources: [{ id: 'a', title: 'A', kind: 'blog' }],
        }),
      ).map(([path]) => path),
    ).toEqual(['content.stories[0].status[0]', 'content.sources[0].kind']);
  });
});
