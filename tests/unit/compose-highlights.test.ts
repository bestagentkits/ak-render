import { describe, expect, it } from 'vitest';
import { compile, composeSpec, validate } from '../../src/index.js';

type Content = Record<string, unknown>;
type Block = Record<string, unknown> & { type: string; id?: string; items?: Content[] };

const digest = (content: Content, stories: Content[] = STORIES) => ({
  intent: 'news-digest',
  content: { issue: { name: 'The Test Times' }, stories, ...content },
});

const STORIES: Content[] = [
  { title: 'The lead story', summary: 'It happened.' },
  { title: 'A second story', summary: 'So did this.', id: 'second' },
  { title: 'A third story', summary: 'And this.' },
  { title: 'Short one', prominence: 'brief' },
];

function blocksOf(value: unknown, out: Block[] = []): Block[] {
  if (Array.isArray(value)) for (const item of value) blocksOf(item, out);
  else if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.type === 'string') out.push(record as Block);
    for (const key of ['blocks', 'rail', 'lead', 'secondary', 'aside']) blocksOf(record[key], out);
  }
  return out;
}

function compose(input: unknown) {
  const result = composeSpec(input);
  expect(result.diagnostics).toEqual([]);
  expect(validate(result.spec).diagnostics.filter((item) => item.severity === 'error')).toEqual([]);
  return result.spec as { blocks: Block[] };
}

const errors = (input: unknown) =>
  composeSpec(input).diagnostics.map((item) => [item.path, item.message]);

const front = (spec: { blocks: Block[] }) =>
  spec.blocks.find((block) => block.id === 'front-page') as Block & Record<string, Block[]>;

describe('compose: highlights', () => {
  it('opens the front page with them, each linked to its story headline', () => {
    const spec = compose(
      digest({
        highlights: [
          { text: 'The lead in short', story: 'story-1' },
          { text: 'The second in short', story: 'second' },
          { text: 'A point with no story' },
        ],
      }),
    );
    const page = front(spec);
    const list = page.rail?.[0];
    expect(list).toMatchObject({
      type: 'digest-list',
      id: 'highlights',
      variant: 'highlights',
      title: 'Highlights',
    });
    const leadId = page.lead?.[0]?.id;
    expect(list?.items).toEqual([
      { title: 'The lead in short', href: `#${leadId}` },
      { title: 'The second in short', href: '#second' },
      { title: 'A point with no story' },
    ]);

    const html = compile(spec).html;
    for (const id of [leadId, 'second']) {
      expect(html).toContain(`href="#${id}-title"`);
      expect(html).toContain(`id="${id}-title"`);
    }
    expect(html).toContain('data-regions="rail lead aside"');
  });

  it('keeps every story of the front page once, briefs still in the aside', () => {
    const spec = compose(digest({ highlights: [{ text: 'A point' }] }));
    const page = front(spec);
    const titles = [...blocksOf(page.lead), ...blocksOf(page.secondary), ...blocksOf(page.aside)]
      .filter((block) => block.type === 'story')
      .map((block) => block.title);
    expect(titles.sort()).toEqual(['A second story', 'A third story', 'The lead story']);
    expect(blocksOf(page.aside).some((block) => block.id === 'briefs')).toBe(true);
  });

  it('stands on its own when no story heads a front page', () => {
    const spec = compose(
      digest({ highlights: [{ text: 'A point' }] }, [
        { title: 'Topic story', prominence: 'standard' },
      ]),
    );
    expect(spec.blocks.map((block) => block.id)).toContain('highlights');
    expect(spec.blocks.some((block) => block.type === 'editorial-layout')).toBe(false);
  });

  it('says where a story reference leads nowhere', () => {
    expect(
      errors(digest({ highlights: [{ text: 'A', story: 'absent' }] })).map(([path]) => path),
    ).toEqual(['content.highlights[0].story']);
    expect(errors(digest({ highlights: [{ text: 'A', story: 'story-9' }] }))).toHaveLength(1);
    expect(errors(digest({ highlights: [{ text: 'A', story: 'story-4' }] }))).toEqual([
      ['content.highlights[0].story', expect.stringContaining('brief')],
    ]);
  });

  it('is accepted by an investment report, which has no stories to point at', () => {
    const report = (highlight: Content) => ({
      intent: 'investment-report',
      content: {
        title: 'Acme',
        thesis: { summary: 'Worth a look.' },
        highlights: [highlight],
      },
    });
    const spec = compose(report({ text: 'Revenue doubled' }));
    expect(spec.blocks[1]).toEqual({
      type: 'digest-list',
      id: 'highlights',
      variant: 'highlights',
      title: 'Highlights',
      items: [{ title: 'Revenue doubled' }],
    });
    expect(errors(report({ text: 'A', story: 'second' })).map(([path]) => path)).toEqual([
      'content.highlights[0].story',
    ]);
  });

  it('writes the list title in the issue language', () => {
    const spec = compose(digest({ locale: 'vi', highlights: [{ text: 'Một ý' }] }));
    expect(front(spec).rail?.[0]?.title).toBe('Điểm nổi bật');
  });
});

describe('compose: issue note', () => {
  it('sets the note on a night band under the masthead', () => {
    const spec = compose(
      digest({ issue: { name: 'The Test Times', note: 'A word from the desk.' } }),
    );
    expect(spec.blocks[1]).toEqual({
      type: 'section',
      id: 'note',
      surface: 'inverse',
      blocks: [{ type: 'text', id: 'note-text', text: 'A word from the desk.' }],
    });
  });

  it('keeps a story from taking the ids the note and highlights use', () => {
    const ids = ['highlights', 'note', 'note-text'];
    expect(
      errors(
        digest(
          {},
          ids.map((id) => ({ title: id, id })),
        ),
      ).map(([path]) => path),
    ).toEqual(ids.map((_, index) => `content.stories[${index}].id`));
  });

  it('gives stories lasting ids once a new field is used', () => {
    const spec = compose(
      digest({ issue: { name: 'The Test Times', note: 'Hello.' } }, [{ title: 'Only one' }]),
    );
    expect(blocksOf(spec.blocks).find((block) => block.type === 'story')?.id).toMatch(/^st-/u);
  });
});
