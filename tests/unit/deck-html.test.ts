import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { textMarkup } from '../../src/deck/html/objects.js';

const fixture = (name: string): string => readFileSync(`fixtures/decks/${name}.yaml`, 'utf8');
const deck = (slides: unknown[]) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Test deck' },
  slides,
});

describe('deck to HTML', () => {
  const en = compileDeck(fixture('keynote-en'));

  it.each(['keynote-en', 'keynote-vi'])('renders every layout of %s without findings', (name) => {
    const result = compileDeck(fixture(name));
    const layouts = new Set(
      [...result.html.matchAll(/class="ak-slide ak-l-([a-z-]+)"/g)].map((m) => m[1]),
    );
    expect(layouts.size).toBeGreaterThanOrEqual(12);
    expect(result.slides).toBe(15);
    expect(result.diagnostics).toEqual([]);
  });

  it('writes identical bytes for identical input', () => {
    const again = compileDeck(fixture('keynote-en'));
    expect(again.html).toBe(en.html);
    expect(again.hash).toBe(en.hash);
  });

  it('carries no hidden slide and no speaker note', () => {
    expect(fixture('keynote-en')).toContain('PRIVATE-NOTE-MARKER');
    expect(en.html).not.toContain('PRIVATE-NOTE-MARKER');
    expect(en.html).not.toContain('HIDDEN-SLIDE-MARKER');
  });

  it('locks the file down and references nothing outside it', () => {
    expect(en.html).toContain('default-src &#39;none&#39;');
    expect(en.html).toContain('connect-src &#39;none&#39;');
    expect(en.html).not.toMatch(/\s(src|href)="(https?:)?\/\//);
    expect(en.html).not.toMatch(/url\((["']?)(https?:)?\/\//);
    expect(en.html).not.toMatch(/<[a-z][^>]* style="/);
  });

  it('keeps authored text as text', () => {
    const { html } = compileDeck(
      deck([
        {
          id: 'a',
          layout: 'title-content',
          objects: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }],
        },
      ]),
    );
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x');
  });

  it('never emits a link with a script, data or file scheme', () => {
    const hrefs = [
      'javascript:alert(1)',
      ' JavaScript:alert(1)',
      'data:text/html,x',
      'file:///etc',
    ];
    const markup = textMarkup(
      {
        paragraphs: [
          {
            text: [...hrefs, 'https://example.com/ok'].map((href) => ({ text: 'go', href })),
            lines: ['go'],
          },
        ],
      } as unknown as Parameters<typeof textMarkup>[0],
      'p',
    );
    expect(markup.match(/href="[^"]*"/g)).toEqual(['href="https://example.com/ok"']);
  });

  it('refuses a deck whose text links to a script', () => {
    const text = [{ text: 'go', href: 'javascript:alert(1)' }];
    expect(() =>
      compileDeck(deck([{ id: 'a', layout: 'title-content', objects: [{ type: 'text', text }] }])),
    ).toThrow();
  });

  it('embeds the pictures shown and none used only by hidden slides', () => {
    const png = (body: string) => ({ type: 'image/png', data: body });
    const seen =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpEVgAAAABJRU5ErkJggg==';
    const secret =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const { html } = compileDeck({
      ...deck([
        { id: 'a', layout: 'image-story', objects: [{ type: 'image', src: 'asset:seen' }] },
        {
          id: 'b',
          layout: 'image-story',
          hidden: true,
          objects: [{ type: 'image', src: 'asset:secret' }],
        },
      ]),
      assets: { seen: png(seen), secret: png(secret) },
    });
    expect(html).toContain(`data:image/png;base64,${seen}`);
    expect(html).not.toContain(secret);
  });

  it('says how to split a slide whose text does not fit', () => {
    const long = Array.from({ length: 60 }, (_, i) => `Point number ${i} with several words`);
    const { diagnostics } = compileDeck(
      deck([
        {
          id: 'a',
          layout: 'title-content',
          objects: [
            { type: 'text', text: 'Too much' },
            { type: 'text', text: long.join('\n') },
          ],
        },
      ]),
      { allowOverflow: true },
    );
    const overflow = diagnostics.find((d) => d.details?.rule === 'deck/text-overflow');
    expect(overflow?.message).toContain('To split');
  });

  const chartDeck = (chart: string, categories: string[]) =>
    deck([
      {
        id: 'a',
        layout: 'chart',
        objects: [
          {
            type: 'chart',
            chart,
            categories,
            series: [{ name: 'n', values: categories.map(() => 1) }],
          },
        ],
      },
    ]);

  it('names every column when there is room to', () => {
    const months = Array.from({ length: 12 }, (_, i) => `Month ${i + 1}`);
    const { html, diagnostics } = compileDeck(chartDeck('column', months));
    for (const month of months) expect(html).toContain(`>${month.replace(' ', ' ')}</tspan>`);
    expect(diagnostics).toEqual([]);
  });

  it('refuses a chart with more categories than can be named', () => {
    const many = Array.from({ length: 40 }, (_, i) => `Category ${i}`);
    expect(() => compileDeck(chartDeck('column', many))).toThrow(/clipped/u);
    const { diagnostics } = compileDeck(chartDeck('column', many), { allowOverflow: true });
    expect(diagnostics.map((d) => d.details?.rule)).toContain('deck/chart-overflow');
  });

  it.each(['pie', 'doughnut', 'bar'])(
    'shortens a long %s name and keeps it in the table',
    (kind) => {
      const long = `${'Very long category name '.repeat(8)}end`;
      const { html, diagnostics } = compileDeck(chartDeck(kind, [long, 'B']));
      const drawn = [...html.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/gu)].map((m) => m[1] ?? '');
      expect(drawn.every((row) => row.length < 80)).toBe(true);
      expect(drawn.join(' ')).toContain('\u2026');
      expect(html).toContain(`<th scope="col">${long}</th>`);
      expect(diagnostics.map((d) => d.details?.rule)).toEqual(['deck/chart-label-truncated']);
    },
  );

  it('stands a labelled placeholder in for a missing picture', () => {
    const { html } = compileDeck(
      deck([
        { id: 'a', layout: 'image-story', objects: [{ type: 'image', alt: 'Harbour at dusk' }] },
      ]),
    );
    expect(html).toContain('class="ak-placeholder" role="img" aria-label="Harbour at dusk"');
  });

  it('gives a 3D block a still picture and words', () => {
    expect(en.html).toContain('data-ak-3d-state="static"');
    expect(en.html).toContain('ak-3d-caption');
  });

  it('refuses a deck with nothing to show', () => {
    expect(() => compileDeck(deck([{ id: 'a', layout: 'blank', hidden: true }]))).toThrow(/hidden/);
  });
});

describe('deck files on the command line', () => {
  it('validates and renders a deck the way a page is', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'deck-cli-'));
    const out: string[] = [];
    const io = { stdout: (t: string) => out.push(t), stderr: (t: string) => out.push(t) };
    try {
      const file = join(dir, 'deck.html');
      expect(await run(['validate', 'fixtures/decks/keynote-en.yaml'], io)).toBe(0);
      expect(await run(['fixtures/decks/keynote-en.yaml', '--out', file], io)).toBe(0);
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, 'utf8')).toContain('class="ak-slide ak-l-cover');
      expect(out.join('')).toContain('wrote 15 slides');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
