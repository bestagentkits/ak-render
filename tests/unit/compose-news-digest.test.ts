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
  composeIntents,
  composeSpec,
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

/** The page without its inlined stylesheets and scripts (fonts are base64). */
const visibleText = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gu, '');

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
    expect((front.lead as Block[])[0]).toMatchObject({ prominence: 'lead' });
    expect((front.secondary as Block[]).map((block) => block.prominence)).toEqual([
      'feature',
      'feature',
      'feature',
    ]);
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
      'Other platforms, by views',
    ]);
    const hn = lists[0]?.items as { title: string; text: string }[];
    expect(hn.map((item) => item.title.slice(0, 3))).toEqual(['1. ', '2. ', '3. ']);
    expect(hn[0]?.text).toBe('812 points · 341 comments · reported · as of 2026-12-14 08:00 UTC');
    const inferred = ((lists[3]?.items ?? []) as { text: string }[])[0]?.text;
    expect(inferred).toBe('≈42k views · inferred · as of 2026-12-13');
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
    expect(html).toContain('<a href="#ref-eval-spec" aria-label="Source 1">1</a>');
    expect(html).toContain('<a href="#ref-memory-post" aria-label="Source 21">21</a>');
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
    expect((front.lead as Block[]).map((block) => block.title)).toEqual(['S1']);
    expect((front.secondary as Block[]).map((block) => block.title)).toEqual(['S2', 'S3', 'S4']);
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
    const [first] = content.stories;
    if (first === undefined) throw new Error('no story');
    first.url = 'https://example.com/a';
    first.image = { src: 'https://example.com/a.png', alt: 'x'.repeat(300) };
    content.sources = [{ ...content.sources[0], url: 'https://example.com/s' }];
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

  it('reaches the remote compose tool schema unchanged', () => {
    const content = (REMOTE_COMPOSE_DEFINITION.inputSchema as { properties: { content: unknown } })
      .properties.content;
    const shared = composeInputJsonSchema() as { properties: { content: unknown } };
    expect(content).toEqual(shared.properties.content);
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
    expect(compile(page(['two'])).html).toContain('<a href="#ref-two" aria-label="Source 2">2</a>');
  });

  it('reports a citation with no references entry', () => {
    const result = validate(page(['three']));
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.path).toBe('$.blocks[0].cites[0]');
  });
});
