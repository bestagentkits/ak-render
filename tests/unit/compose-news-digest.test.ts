import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import AjvImport from 'ajv';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { NEWS_DIGEST, publicationIntent } from '../../src/compose/publication.js';
import { DiagnosticBag } from '../../src/diagnostics.js';
import {
  compile,
  compose,
  composeInputJsonSchema,
  composeIntentDescription,
  composeIntents,
  composeSpec,
  composeToolInputSchema,
  validate,
} from '../../src/index.js';
import { REMOTE_COMPOSE_DEFINITION } from '../../src/mcp/mcp-tool-definitions.js';
import { handleMcpMessage } from '../../src/mcp-server.js';
import { escapeAttribute, escapeUrl } from '../../src/render/escape.js';

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/compose/${name}`, import.meta.url)), 'utf8');

const INPUT_TEXT = fixture('news-digest.input.yaml');
const SPEC_TEXT = fixture('news-digest.spec.yaml');
const INPUT = parse(INPUT_TEXT) as {
  intent: string;
  content: {
    stories: { url?: string; publishedAt?: string; sources?: string[] }[];
    sources: { id: string; url?: string }[];
    insights: { sources?: string[] }[];
  };
};

const Ajv = AjvImport as unknown as new (
  options?: Record<string, unknown>,
) => { compile(schema: object): (data: unknown) => boolean };

type Content = Record<string, unknown>;
const story = (title: string, extra: Content = {}) => ({ title, ...extra });
const digest = (content: Content = {}) => ({
  intent: 'news-digest',
  content: {
    issue: { name: 'The Test Times' },
    stories: [story('Only story')],
    ...content,
  },
});
const paths = (input: unknown) => composeSpec(input).diagnostics.map((item) => item.path);

/** The page without its inlined stylesheets, scripts and fonts (base64). */
const visibleText = (html: string) =>
  html.replace(
    /<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>|<link rel="preload" as="font"[^>]*>/gu,
    '',
  );

type Block = Record<string, unknown> & { type: string; id?: string };

/** Every block of a spec, depth first, through slots and nested lists. */
function blocksOf(spec: unknown): Block[] {
  const out: Block[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (typeof record.type === 'string') out.push(record as Block);
    for (const key of ['blocks', 'lead', 'secondary', 'aside']) visit(record[key]);
  };
  visit((spec as { blocks: unknown }).blocks);
  return out;
}

describe('compose: news-digest', () => {
  it('expands the fixture to the checked-in explicit spec', () => {
    const composed = composeSpec(INPUT_TEXT);
    expect(composed.diagnostics).toEqual([]);
    expect(composed.spec).toEqual(parse(SPEC_TEXT));
  });

  it('compiles byte-identically to the explicit spec, run after run', () => {
    const composed = compose(INPUT);
    const explicit = compile(SPEC_TEXT);
    expect(composed.result?.html).toBe(explicit.html);
    expect(compose(INPUT_TEXT).result?.hash).toBe(explicit.hash);
    expect(composed.result?.theme.name).toBe('newspaper');
  });

  it('builds a real masthead and a lead, top and brief hierarchy from 15 stories', () => {
    const spec = composeSpec(INPUT).spec;
    const blocks = blocksOf(spec);
    expect(INPUT.content.stories).toHaveLength(15);
    expect(blocks[0]).toMatchObject({ type: 'publication-header', name: 'The Agent Ledger' });
    const front = blocks.find((block) => block.type === 'editorial-layout') as Block;
    // The three top stories keep their order across the columns: the first
    // runs under the lead, the next beside it with the takeaways, the last
    // closes the rail under the briefs, which keeps the columns even.
    const ids = (region: unknown) => (region as Block[]).map((block) => block.id);
    expect((front.lead as Block[])[0]).toMatchObject({ prominence: 'lead' });
    expect(ids(front.lead)).toEqual(['story-1', 'story-2']);
    expect(ids(front.secondary)).toEqual(['story-3', 'insights']);
    expect(ids(front.aside)).toEqual(['briefs', 'story-4']);
    expect(front.label).toBe('More stories');
    expect((front.aside as Block[])[0]?.items).toHaveLength(4);
    const stories = blocks.filter((block) => block.type === 'story');
    // Briefs become rail entries rather than story blocks.
    expect(stories).toHaveLength(11);
  });

  it('keeps every source URL, every publishedAt and every citation, with no placeholder', () => {
    const html = compose(INPUT).result?.html ?? '';
    const cited =
      INPUT.content.stories.flatMap((item) => item.sources ?? []).length +
      INPUT.content.insights.flatMap((item) => item.sources ?? []).length;
    expect(cited).toBeGreaterThanOrEqual(20);
    for (const source of INPUT.content.sources) {
      expect(html).toContain(`id="ref-${source.id}"`);
      if (source.url !== undefined) expect(html).toContain(escapeAttribute(escapeUrl(source.url)));
    }
    for (const item of INPUT.content.stories) {
      if (item.publishedAt !== undefined) expect(html).toContain(item.publishedAt);
      if (item.url !== undefined) expect(html).toContain(escapeAttribute(escapeUrl(item.url)));
    }
    expect(visibleText(html)).not.toMatch(/undefined|\bnull\b|NaN|\[object/u);
  });

  it('ranks engagement within each platform and never across platforms', () => {
    const blocks = blocksOf(composeSpec(INPUT).spec);
    const lists = blocks.filter(
      (block) => block.id?.startsWith('engagement-') && block.type === 'digest-list',
    );
    expect(lists.map((block) => block.title)).toEqual([
      'Hacker News, by points',
      'X, by views',
      'Reddit, by points',
      'LinkedIn, by views',
      'YouTube, by views',
      'Mastodon, by likes',
      'Bluesky, by likes',
      'Zalo, by views',
    ]);
    const hn = lists[0]?.items as { title: string; text: string }[];
    expect(hn.map((item) => item.title.slice(0, 3))).toEqual(['1. ', '2. ', '3. ']);
    expect(hn[0]?.text).toBe('812 points · 341 comments · reported · as of 2026-12-14 08:00 UTC');
    const inferred = ((lists[3]?.items ?? []) as { text: string }[])[0]?.text;
    expect(inferred).toBe('≈42k views · inferred · as of 2026-12-13');
  });

  it('ranks each named other platform on its own, never two names together', () => {
    const input = digest({
      stories: [
        story('A', {
          engagement: [
            { platform: 'other', platformName: 'Substack', basis: 'reported', views: 900 },
          ],
        }),
        story('B', {
          engagement: [{ platform: 'other', platformName: 'Zalo', basis: 'reported', views: 5000 }],
        }),
        story('C', {
          engagement: [
            { platform: 'other', platformName: 'Substack', basis: 'reported', views: 40 },
          ],
        }),
      ],
    });
    const lists = blocksOf(composeSpec(input).spec).filter((block) =>
      block.id?.startsWith('engagement-other-'),
    );
    expect(
      lists.map((block) => [
        block.title,
        (block.items as { title: string }[]).map((item) => item.title),
      ]),
    ).toEqual([
      ['Substack, by views', ['1. A', '2. C']],
      ['Zalo, by views', ['1. B']],
    ]);
    const html = compose(input).result?.html ?? '';
    expect(html).not.toContain('on Other platforms');
    expect(html).toContain('900 views on Substack');
  });

  it('requires a name for an other platform and refuses one elsewhere', () => {
    const input = digest({
      stories: [
        story('A', { engagement: [{ platform: 'other', basis: 'reported', views: 1 }] }),
        story('B', {
          engagement: [{ platform: 'x', platformName: 'X', basis: 'reported', views: 1 }],
        }),
      ],
    });
    expect(paths(input)).toEqual([
      'content.stories[0].engagement[0].platformName',
      'content.stories[1].engagement[0].platformName',
    ]);
  });

  it('leaves a story without the leading count unranked', () => {
    const spec = composeSpec(
      digest({
        stories: [
          story('A', { engagement: [{ platform: 'reddit', basis: 'reported', replies: 9 }] }),
          story('B', { engagement: [{ platform: 'reddit', basis: 'reported', likes: 4 }] }),
        ],
      }),
    ).spec;
    const list = blocksOf(spec).find((block) => block.id === 'engagement-reddit');
    expect(((list?.items ?? []) as { title: string }[]).map((item) => item.title)).toEqual([
      '1. B',
      'A',
    ]);
  });

  it('links each cited story to the numbered source entry', () => {
    const html = compose(INPUT).result?.html ?? '';
    expect(html).toContain('<a class="ak-cite" href="#ref-eval-spec" aria-label="Source 1">1</a>');
    expect(html).toContain(
      '<a class="ak-cite" href="#ref-memory-post" aria-label="Source 21">21</a>',
    );
  });
});

describe('compose: news-digest fallbacks', () => {
  it('renders one story as a lone lead with no empty regions', () => {
    const composed = compose(digest());
    expect(composed.ok).toBe(true);
    const front = blocksOf(composed.spec).find((block) => block.type === 'editorial-layout');
    expect(front).toMatchObject({ lead: [{ prominence: 'lead', title: 'Only story' }] });
    expect(front?.secondary).toBeUndefined();
    expect(front?.aside).toBeUndefined();
    expect(visibleText(composed.result?.html ?? '')).not.toMatch(/undefined|NaN/u);
  });

  it('fills the front page in order when no prominence is stated', () => {
    const stories = Array.from({ length: 6 }, (_, index) => story(`S${index + 1}`));
    const blocks = blocksOf(composeSpec(digest({ stories })).spec);
    const front = blocks.find((block) => block.type === 'editorial-layout') as Block;
    // Title-only stories: the first top runs under the lead to even the columns.
    expect((front.lead as Block[]).map((block) => block.title)).toEqual(['S1', 'S2']);
    expect((front.secondary as Block[]).map((block) => block.title)).toEqual(['S3', 'S4']);
    const more = blocks.find((block) => block.type === 'section' && block.title === 'More stories');
    expect(more).toBeDefined();
  });

  it('promotes the first top story when no lead is marked or left unmarked', () => {
    const stories = [story('T1', { prominence: 'top' }), story('T2', { prominence: 'top' })];
    const front = blocksOf(composeSpec(digest({ stories })).spec).find(
      (block) => block.type === 'editorial-layout',
    ) as Block;
    expect(front.lead).toMatchObject([{ title: 'T1', prominence: 'lead' }]);
    expect(front.secondary).toMatchObject([{ title: 'T2' }]);
  });

  it('draws a dataset as a chart, adding a table only for columns the chart leaves out', () => {
    const dataset = (columns: Content[], chart?: Content) => ({
      id: 'prices',
      title: 'Prices',
      columns,
      rows: [
        Object.fromEntries(
          Object.entries({ q: 'Q1', v: 1, note: 'first' }).filter(([key]) =>
            columns.some((column) => column.key === key),
          ),
        ),
      ],
      ...(chart === undefined ? {} : { chart }),
    });
    const types = (input: unknown) =>
      blocksOf(composeSpec(input).spec)
        .filter((block) => block.id?.startsWith('data-prices'))
        .map((block) => block.type);
    const plotted = [{ key: 'q' }, { key: 'v', type: 'number' }];
    expect(
      types(digest({ datasets: [dataset(plotted, { kind: 'bar', x: 'q', y: 'v' })] })),
    ).toEqual(['chart']);
    expect(
      types(
        digest({
          datasets: [dataset([...plotted, { key: 'note' }], { kind: 'bar', x: 'q', y: 'v' })],
        }),
      ),
    ).toEqual(['chart', 'data-table']);
    expect(types(digest({ datasets: [dataset([...plotted, { key: 'note' }])] }))).toEqual([
      'data-table',
    ]);
  });
});

describe('compose: news-digest diagnostics', () => {
  it('requires the issue and at least one story', () => {
    expect(paths({ intent: 'news-digest', content: {} })).toEqual([
      'content.issue',
      'content.stories',
    ]);
    expect(paths(digest({ stories: [] }))).toEqual(['content.stories']);
  });

  it('reports a citation of an unknown source and an unsourced finding', () => {
    expect(
      paths(
        digest({
          stories: [story('A', { sources: ['missing'] })],
          insights: [{ text: 'x', basis: 'sourced' }],
        }),
      ),
    ).toEqual(['content.stories[0].sources[0]', 'content.insights[0].sources']);
  });

  it('checks sections, prominence counts, briefs and engagement', () => {
    expect(
      paths(
        digest({
          sections: [{ title: 'Tech' }],
          stories: [
            story('A', { section: 'Sport', prominence: 'lead' }),
            story('B', { prominence: 'lead' }),
            story('C', { prominence: 'lead' }),
            story('D', { prominence: 'brief', summary: 'x'.repeat(301) }),
            story('E', {
              engagement: [
                { platform: 'x', basis: 'reported', views: 1 },
                { platform: 'x', basis: 'reported', views: 2 },
                { platform: 'reddit', basis: 'inferred' },
              ],
            }),
          ],
        }),
      ),
    ).toEqual([
      'content.stories[0].section',
      'content.stories[3].summary',
      'content.stories[4].engagement[1].platform',
      'content.stories[4].engagement[2]',
      'content.stories',
    ]);
  });

  it('checks dataset rows, columns and chart fields', () => {
    expect(
      paths(
        digest({
          datasets: [
            {
              id: 'd',
              title: 'D',
              columns: [{ key: 'a' }, { key: 'n', type: 'number' }, { key: 'a' }],
              rows: [{ a: 'x', n: 'many', z: 1 }],
              chart: { kind: 'bar', x: 'a', y: 'a', series: 'q' },
            },
          ],
        }),
      ),
    ).toEqual([
      'content.datasets[0].columns[2].key',
      'content.datasets[0].rows[0].n',
      'content.datasets[0].rows[0].z',
      'content.datasets[0].chart.series',
      'content.datasets[0].chart.y',
    ]);
  });

  it('rejects a bad id, an unknown platform and a non-scalar cell by path', () => {
    expect(
      paths(
        digest({
          stories: [
            story('A', { engagement: [{ platform: 'myspace', basis: 'reported', likes: 1 }] }),
          ],
          sources: [{ id: 'Bad Id', title: 'S' }],
          datasets: [{ id: 'd', title: 'D', columns: [{ key: 'a' }], rows: [{ a: [1] }] }],
        }),
      ),
    ).toEqual([
      'content.stories[0].engagement[0].platform',
      'content.datasets[0].rows[0].a',
      'content.sources[0].id',
    ]);
  });
});

interface JsonSchemaNode {
  type?: string;
  title?: string;
  properties?: Record<string, JsonSchemaNode>;
  items?: JsonSchemaNode;
  enum?: string[];
  maxLength?: number;
  maximum?: number;
}

function atMaximum(schema: JsonSchemaNode): unknown {
  switch (schema.type) {
    case 'object':
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, child]) => [key, atMaximum(child)]),
      );
    case 'array':
      return [atMaximum(schema.items ?? {})];
    case 'string':
      return schema.enum?.[0] ?? 'x'.repeat(schema.maxLength ?? 1);
    default:
      return schema.maximum ?? 1;
  }
}

describe('compose: news-digest schema', () => {
  const intent = composeIntents().find((entry) => entry.intent === 'news-digest');

  it('is listed with its default theme and content schema', () => {
    expect(intent).toMatchObject({ intent: 'news-digest', defaultTheme: 'newspaper' });
  });

  it('expands every slot at its advertised maximum without a spec diagnostic', () => {
    const content = atMaximum(intent?.content as JsonSchemaNode) as {
      stories: Record<string, unknown>[];
      datasets: Record<string, unknown>[];
      sources: Record<string, unknown>[];
    };
    // The longest values are all "x…"; give links, images and the chart real shapes.
    (content as { locale?: string }).locale = 'vi-aaaaaaaa-bbbbbbbb-cccccccc-ddddd';
    const [first] = content.stories;
    if (first === undefined) throw new Error('no story');
    first.url = 'https://example.com/a';
    first.image = { src: 'https://example.com/a.png', alt: 'x'.repeat(300) };
    // Only an other platform carries a name; keep the longest one.
    const [observation] = first.engagement as Record<string, unknown>[];
    if (observation === undefined) throw new Error('no engagement');
    observation.platform = 'other';
    content.sources = [{ ...content.sources[0], url: 'https://example.com/s' }];
    // A comparison sets at least two items apart by name.
    const { items } = first.compare as { items: Record<string, unknown>[] };
    items.push({ ...items[0], label: 'y'.repeat(80) });
    const [dataset] = content.datasets;
    if (dataset === undefined) throw new Error('no dataset');
    dataset.columns = [{ key: 'q' }, { key: 'v', type: 'number', label: 'x'.repeat(80) }];
    dataset.rows = [{ q: 'x'.repeat(400), v: 1e15 }];
    dataset.chart = { kind: 'bar', x: 'q', y: 'v' };
    const result = composeSpec({ intent: 'news-digest', content });
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('accepts the fixture through the shared compose schema and titles each branch', () => {
    const schema = composeInputJsonSchema() as {
      properties: { content: { oneOf: { title: string }[] } };
    };
    expect(schema.properties.content.oneOf.map((branch) => branch.title)).toEqual([
      'investment-report',
      'news-digest',
    ]);
    const check = new Ajv({ strict: false }).compile(schema);
    expect(check(INPUT)).toBe(true);
    expect(check(digest({ stories: [story('A', { prominence: 'front' })] }))).toBe(false);
  });

  it('announces the same compact compose schema remotely as locally', () => {
    const remote = REMOTE_COMPOSE_DEFINITION.inputSchema as { properties: Record<string, unknown> };
    const shared = composeToolInputSchema() as { properties: Record<string, unknown> };
    for (const key of ['intent', 'content', 'theme']) {
      expect(remote.properties[key]).toEqual(shared.properties[key]);
    }
  });

  it('serves the intent through the local MCP compose tool', async () => {
    const response = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'compose', arguments: { ...INPUT, dryRun: true } },
      },
      { cwd: process.cwd(), home: process.cwd() },
    );
    const reply = response?.result as { content: { text: string }[] };
    const payload = JSON.parse(reply.content[0]?.text ?? '');
    expect(parse(payload.spec)).toEqual(parse(SPEC_TEXT));
  });
});

describe('compose: publication variants share one expansion', () => {
  it('changes labels, not layout', () => {
    const variant = publicationIntent({
      ...NEWS_DIGEST,
      labels: { ...NEWS_DIGEST.labels, briefs: 'Briefly', sources: 'References' },
    });
    const news = publicationIntent(NEWS_DIGEST);
    const content = INPUT.content;
    const a = blocksOf(news.expand(content, 'newspaper', new DiagnosticBag()));
    const b = blocksOf(variant.expand(content, 'newspaper', new DiagnosticBag()));
    expect(b.map((block) => block.type)).toEqual(a.map((block) => block.type));
    expect(b.find((block) => block.id === 'sources')?.title).toBe('References');
    expect(b.find((block) => block.id === 'briefs')?.title).toBe('Briefly');
  });
});

describe('story citations', () => {
  const page = (cites: string[]) => ({
    version: 1,
    meta: { title: 'Cites' },
    blocks: [
      { type: 'story', title: 'A story', cites },
      {
        type: 'references',
        items: [
          { id: 'one', title: 'First' },
          { id: 'two', title: 'Second' },
        ],
      },
    ],
  });

  it('links each cited id to its numbered entry', () => {
    expect(compile(page(['two'])).html).toContain(
      '<a class="ak-cite" href="#ref-two" aria-label="Source 2">2</a>',
    );
  });

  it('reports a citation with no references entry', () => {
    const result = validate(page(['three']));
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.path).toBe('$.blocks[0].cites[0]');
  });

  it('refuses a repeated id in story cites at its path', () => {
    const result = validate(page(['one', 'two', 'one']));
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((item) => item.path)).toEqual(['$.blocks[0].cites[2]']);
  });

  it('refuses a repeated source id in a composed story at its path', () => {
    const input = digest({
      stories: [story('A', { sources: ['s1', 's2', 's1'] })],
      sources: [
        { id: 's1', title: 'One' },
        { id: 's2', title: 'Two' },
      ],
    });
    expect(paths(input)).toEqual(['content.stories[0].sources[2]']);
    const schema = composeIntentDescription('news-digest')?.content as {
      properties: { stories: { items: { properties: { sources: { uniqueItems?: boolean } } } } };
    };
    expect(schema.properties.stories.items.properties.sources.uniqueItems).toBe(true);
  });

  it('links list item and text citations and checks their ids', () => {
    const spec = {
      version: 1,
      meta: { title: 'Cites' },
      blocks: [
        { type: 'list', items: [{ text: 'A finding', badge: 'Sourced', cites: ['two', 'one'] }] },
        { type: 'text', variant: 'caption', text: 'Source:', cites: ['one'] },
        {
          type: 'references',
          items: [
            { id: 'one', title: 'First' },
            { id: 'two', title: 'Second' },
          ],
        },
      ],
    };
    const html = compile(spec).html;
    expect(html).toContain('<a class="ak-cite" href="#ref-two" aria-label="Source 2">2</a>');
    expect(html).toContain(
      'Source: <span class="ak-cite-group"><a class="ak-cite" href="#ref-one"',
    );
    const broken = structuredClone(spec);
    const [item] = (broken.blocks[0] as { items: { cites: string[] }[] }).items;
    if (item === undefined) throw new Error('no item');
    item.cites = ['nope'];
    (broken.blocks[1] as { cites: string[] }).cites = ['one', 'one'];
    expect(
      validate(broken)
        .diagnostics.map((item) => item.path)
        .sort(),
    ).toEqual(['$.blocks[0].items[0].cites[0]', '$.blocks[1].cites[1]']);
  });
});

describe('compose: news-digest links and outline', () => {
  it('links every source number on the page to an existing entry', () => {
    const html = compose(INPUT).result?.html ?? '';
    const ids = new Set([...html.matchAll(/ id="(ref-[^"]+)"/gu)].map((match) => match[1]));
    const chips = [...html.matchAll(/<a class="ak-cite" href="#([^"]+)"[^>]*>(\d+)<\/a>/gu)];
    expect(chips.length).toBeGreaterThan(20);
    for (const [, target] of chips) expect(ids.has(target)).toBe(true);
    // Takeaways and the dataset source line carry links, not bare numbers.
    const takeaways = html.slice(
      html.indexOf('id="insights"'),
      html.indexOf('</section>', html.indexOf('id="insights"')),
    );
    expect(takeaways).toContain('class="ak-cite"');
    expect(takeaways).not.toMatch(/Sourced · \d/u);
    expect(html).not.toContain('in the source list');
    expect(html).toMatch(/Sources?: <span class="ak-cite-group"><a class="ak-cite"/u);
  });

  it('lands every in-page link on an element, the masthead topics included', () => {
    const html = visibleText(compose(INPUT).result?.html ?? '');
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/gu)].map((match) => match[1]));
    const targets = [...html.matchAll(/<a\b[^<>]*?\shref="#([^"]+)"/gu)].map((match) => match[1]);
    expect(targets).toContain('ak-sec-topic-1');
    expect(targets.filter((target) => !ids.has(target))).toEqual([]);
  });

  it('nests section stories and engagement lists under their section heading', () => {
    const html = compose(INPUT).result?.html ?? '';
    const headings = [...html.matchAll(/<h([1-6])[^>]*>(.*?)<\/h\1>/gu)].map(
      ([, level, inner]) => [Number(level), (inner ?? '').replace(/<[^>]+>/gu, '')] as const,
    );
    const at = (title: string) => headings.findIndex(([, text]) => text === title);
    const engagement = at('Reader engagement');
    expect(headings[engagement]?.[0]).toBe(2);
    const lists = headings.slice(engagement + 1).filter(([, text]) => text.includes(', by '));
    expect(lists.length).toBe(8);
    for (const [level] of lists) expect(level).toBe(3);
    for (const id of ['topic-1', 'topic-2']) {
      const start = html.indexOf(`data-ak-id="${id}"`);
      const section = html.slice(start, html.indexOf('</section>', start));
      expect(section).toMatch(/<h2[^>]*>/u);
      expect(section).toMatch(/<h3 class="ak-story-title"/u);
      expect(section).not.toMatch(/<h2 class="ak-story-title"/u);
    }
    // Front-page stories sit in no titled section and stay h2.
    expect(html).toMatch(
      /<article[^>]*data-prominence="lead"[^>]*><p class="ak-story-kicker">[^<]*<\/p><h2 /u,
    );
  });
});

describe('compose: news-digest language', () => {
  const vietnamese = (locale?: string) =>
    digest({
      ...(locale === undefined ? {} : { locale }),
      issue: { name: 'Bản tin công nghệ hằng ngày' },
      stories: [
        story('Các mô hình mới nhất đã được công bố', {
          summary: 'Nhiều phòng thí nghiệm đưa ra phiên bản rẻ hơn và nhanh hơn trong tuần này.',
          publishedAt: '2026-10-12',
          engagement: [{ platform: 'hackernews', likes: 1500, basis: 'inferred' }],
          sources: ['a'],
        }),
      ],
      insights: [{ text: 'Giá giảm nhanh hơn dự đoán.', basis: 'assessment' }],
      sources: [{ id: 'a', title: 'Thông báo chính thức', publishedAt: '12/10/2026' }],
    });

  it('writes the page and its own words in the language of the issue', () => {
    const outcome = compose(vietnamese('vi'));
    expect(outcome.diagnostics).toEqual([]);
    const html = visibleText(outcome.result?.html ?? '');
    expect(html).toContain('<html lang="vi"');
    expect(html).toContain('Điểm chính');
    expect(html).toContain('Nhận định');
    expect(html).toContain('Tương tác của độc giả');
    expect(html).toContain('≈1,5k điểm trên Hacker News');
    expect(html).toContain('ước tính');
    expect(html).toContain('Đăng ngày 12/10/2026.');
    for (const english of ['Takeaways', 'Assessment', 'Reader engagement', 'points on']) {
      expect(html).not.toContain(english);
    }
  });

  it('warns when Vietnamese text has no page language, and only then', () => {
    const outcome = compose(vietnamese());
    expect(outcome.diagnostics.map((item) => [item.severity, item.path])).toEqual([
      ['warning', 'spec.meta.locale'],
    ]);
    const names = digest({ stories: [story('Đà Nẵng opens a hub, Nguyễn Huệ says so today')] });
    expect(compose(names).diagnostics).toEqual([]);
  });
});
