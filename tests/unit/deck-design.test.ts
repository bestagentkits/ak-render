import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { run as cli } from '../../src/cli.js';
import { auditDeck } from '../../src/deck/agent/deck-audit.js';
import { audienceDeck } from '../../src/deck/audience.js';
import { importBrand } from '../../src/deck/design/brand-import.js';
import { repairDeck } from '../../src/deck/design/repair.js';
import { reviewDesign } from '../../src/deck/design/review.js';
import { deckVariants } from '../../src/deck/design/variants.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/export.js';
import type { DeckDocument, DeckObject, Slide } from '../../src/deck/types.js';
import { validateDeck } from '../../src/deck/validate.js';
import { BRAND_KIT, fiftyPageReport, talkFrom, writeBrandKit } from '../helpers/design-deck.js';

const root = mkdtempSync(join(tmpdir(), 'ak-design-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const kitDir = join(root, 'kit');
writeBrandKit(kitDir);

const report = fiftyPageReport();
const talk = talkFrom(report);

function branded(deck: unknown = talk): DeckDocument {
  const result = importBrand(deck, BRAND_KIT, kitDir);
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

/** Every word, number, picture and private record of a deck, without how it looks. */
const facts = (deck: DeckDocument) =>
  deck.slides.map(({ layout: _layout, background: _background, ...slide }) => slide);

const tiny = (slide: Partial<Slide> & { objects?: DeckObject[] }): DeckDocument => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Tiny' },
  slides: [{ id: 'one', layout: 'title-content', ...slide }],
});

const title: DeckObject = { id: 'head', type: 'text', slot: 'title', text: 'Orders grew' };
const rules = (deck: DeckDocument) => reviewDesign(deck).map((f) => f.rule);

describe('brand kit import', () => {
  it('embeds the approved pictures and stores the palette and faces', () => {
    const deck = branded();
    expect(deck.brand?.name).toBe('Northwind');
    expect(deck.brand?.logos).toHaveLength(1);
    expect(deck.brand?.references).toHaveLength(1);
    expect(facts(deck)).toEqual(facts(talk));
  });

  it.each([
    ['unapproved', BRAND_KIT.replace('approved: true', 'approved: false'), /approved/],
    ['a URL', BRAND_KIT.replace('logo.png', 'https://example.com/logo.png'), /nothing is fetched/],
    ['a path outside', BRAND_KIT.replace('logo.png', '../kit/../outside.png'), /leaves|not beside/],
    ['a script', BRAND_KIT.replace('logo.png', 'run.js'), /not a PNG/],
    ['an unknown field', `${BRAND_KIT}script: alert(1)\n`, /unknown field/],
    ['a CSS payload', BRAND_KIT.replace('heading: AK Geist', 'heading: "a;}body{x:1"'), /heading/],
  ])('refuses %s', (_name, kit, message) => {
    const result = importBrand(talk, kit, kitDir);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(message);
  });

  it.skipIf(process.platform === 'win32')('refuses a link that leaves the folder', () => {
    const outside = join(root, 'secret.png');
    writeFileSync(outside, 'x');
    symlinkSync(outside, join(kitDir, 'link.png'));
    const result = importBrand(talk, BRAND_KIT.replace('logo.png', 'link.png'), kitDir);
    expect(!result.ok && result.message).toMatch(/leaves the folder/);
  });
});

describe('brand and deck layouts when compiled', () => {
  const html = compileDeck(branded()).html;

  it('draws the palette, faces and logo, and never a reference', () => {
    const deck = branded();
    const [logo, reference] = [deck.brand?.logos?.[0], deck.brand?.references?.[0]].map(
      (id) => (deck.assets?.[id as string] as { data: string } | undefined)?.data,
    );
    expect(html).toContain('#7a2e8e');
    expect(html).toContain('class="ak-brand-logo"');
    expect(html).toContain(logo);
    expect(html).not.toContain(reference);
    expect(html).not.toContain('Northwind');
  });

  it('changes nothing for a deck that uses neither', () => {
    const fixture = readFileSync('fixtures/decks/keynote-en.yaml', 'utf8');
    expect(compileDeck(fixture).html).not.toContain('ak-brand-logo');
    expect(compileDeck(talk).html).toBe(compileDeck(structuredClone(talk)).html);
    expect(compileDeck(talk).html).not.toContain('ak-brand-logo');
  });

  it('places objects in the slots of a deck layout', () => {
    const deck = tiny({ layout: 'mine', objects: [title] });
    deck.layouts = [
      {
        name: 'mine',
        slots: [
          {
            name: 'title',
            box: { x: 100, y: 500, w: 600, h: 100 },
            accepts: ['text'],
            flow: 'row',
          },
        ],
      },
    ];
    expect(validateDeck(deck).ok).toBe(true);
    expect(compileDeck(deck).html).toMatch(/left:100px;top:500px;width:600px;height:100px/);
    expect(audienceDeck(deck).brand).toBeUndefined();
  });

  it('names the layouts a slide may use when it names none', () => {
    const result = validateDeck(tiny({ layout: 'nope' }));
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.message).toContain('title-content');
  });

  it('refuses a layout that is out of bounds or shadows a built-in one', () => {
    const deck = tiny({ objects: [title] });
    deck.layouts = [
      {
        name: 'cover',
        slots: [
          { name: 'a', box: { x: 1000, y: 0, w: 600, h: 100 }, accepts: ['text'], flow: 'row' },
        ],
      },
    ];
    const paths = validateDeck(deck).diagnostics.map((d) => d.path);
    expect(paths).toContain('layouts[0].name');
    expect(paths).toContain('layouts[0].slots[0].box');
  });

  it('puts the logo and palette in the PowerPoint file', () => {
    const result = exportDeckPptx(branded());
    expect(result.ok).toBe(true);
    const text = Buffer.from(result.bytes as Uint8Array).toString('latin1');
    expect(text).toContain('ppt/media/');
  });
});

describe('a fifty-page report to a twenty-minute talk', () => {
  it('is fifty pages and keeps twenty minutes', () => {
    expect(report.match(/^## Page /gm)).toHaveLength(50);
    expect(talk.slides.reduce((n, s) => n + (s.duration ?? 0), 0)).toBe(1200);
  });

  it('cites the report on every content slide and states only its figures', () => {
    for (const slide of talk.slides.filter((s) => s.layout === 'title-content')) {
      if (slide.id !== 'agenda') expect(slide.sources?.length, slide.id).toBeGreaterThan(0);
      for (const object of slide.objects ?? []) {
        if (object.type !== 'text' || object.items === undefined) continue;
        for (const item of object.items) {
          const words = typeof item === 'string' ? item : (item as { text: string }).text;
          expect(report).toContain(String(words).replace(/…$/u, ''));
        }
      }
    }
  });

  it('has no overlap, contrast, hierarchy or brand finding once branded', () => {
    const found = reviewDesign(branded()).map((f) => f.rule);
    expect(found.filter((rule) => rule !== 'design/pacing')).toEqual([]);
    expect(validateDeck(branded()).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
});

describe('variants', () => {
  const result = deckVariants(branded());

  it('gives three distinct looks with the same facts', () => {
    expect(result.variants.map((v) => v.name)).toEqual(['stacked', 'split', 'spotlight']);
    const pages = result.variants.map((v) => compileDeck(v.deck).html);
    expect(new Set(pages).size).toBe(3);
    for (const variant of result.variants) {
      expect(facts(variant.deck)).toEqual(facts(result.variants[0]?.deck as DeckDocument));
      expect(validateDeck(variant.deck).ok).toBe(true);
    }
  });

  it('is deterministic', () => {
    expect(deckVariants(branded())).toEqual(result);
  });

  it('keeps a locked slide as it is', () => {
    const deck = structuredClone(talk);
    const slide = deck.slides[3] as Slide;
    (slide.objects?.[0] as DeckObject).locks = ['geometry'];
    for (const variant of deckVariants(deck).variants) {
      expect(variant.deck.slides[3]?.layout).toBe(slide.layout);
    }
  });

  it('inverts no slide under a brand logo', () => {
    const inverted = (deck: DeckDocument) =>
      deckVariants(deck).variants[2]?.deck.slides.filter((s) => s.background === 'text').length;
    expect(inverted(talk)).toBeGreaterThan(0);
    expect(inverted(branded())).toBe(0);
  });
});

describe('design review', () => {
  const body = (extra: Partial<DeckObject>): DeckObject =>
    ({ id: 'body', type: 'text', slot: 'body', text: 'Orders grew', ...extra }) as DeckObject;

  it.each<[string, DeckDocument]>([
    ['design/contrast', tiny({ objects: [title, body({ color: 'border' } as never)] })],
    [
      'design/density',
      tiny({ objects: [title, body({ text: 'word '.repeat(70).trim() } as never)] }),
    ],
    ['design/distance-readability', tiny({ objects: [title, body({ fontSize: 12 } as never)] })],
    ['design/hierarchy', tiny({ objects: [title, body({ fontSize: 44 } as never)] })],
    [
      'design/unsourced',
      tiny({
        objects: [
          title,
          {
            id: 'figures',
            type: 'table',
            columns: ['Q', 'Orders'],
            rows: [['Q1', '12']],
          },
        ],
      }),
    ],
    [
      'design/brand-colour',
      {
        ...branded(tiny({ objects: [title, body({ color: 'danger' } as never)] })),
      },
    ],
  ])('reports %s', (rule, deck) => {
    expect(rules(deck)).toContain(rule);
  });

  it('reports slides that are too long, too short or unspoken', () => {
    const slide = (id: string, duration?: number, notes?: string): Slide => ({
      id,
      layout: 'title-content',
      objects: [{ ...title, id: `${id}-head` }],
      ...(duration === undefined ? {} : { duration }),
      ...(notes === undefined ? {} : { notes }),
    });
    const deck = tiny({});
    deck.slides = [
      slide('long', 400),
      slide('short', 5),
      slide('fast', 30, 'word '.repeat(200)),
      slide('untimed'),
    ];
    expect(reviewDesign(deck).filter((f) => f.rule === 'design/pacing')).toHaveLength(4);
  });

  it('reports a weak brand palette and reaches the static audit', () => {
    const weak = branded(tiny({ objects: [title] }));
    (weak.brand as NonNullable<DeckDocument['brand']>).palette.light.muted = '#f0f0f0';
    expect(rules(weak)).toContain('design/brand-contrast');
    expect(auditDeck(weak).findings.map((f) => f.rule)).toContain('design/brand-contrast');
  });
});

describe('bounded repair', () => {
  const broken = (locks?: DeckObject['locks']): DeckDocument =>
    tiny({
      objects: [
        title,
        {
          id: 'body',
          type: 'text',
          slot: 'body',
          text: 'Orders grew',
          fontSize: 12,
          color: 'border',
          ...(locks === undefined ? {} : { locks }),
        },
      ],
    });

  it('gives a hand-set size and colour back to the theme without changing words', () => {
    const result = repairDeck(broken());
    expect(result.passes).toBeGreaterThan(0);
    expect(result.passes).toBeLessThanOrEqual(2);
    expect(result.applied.map((a) => a.change).sort()).toEqual([
      'color removed',
      'fontSize removed',
    ]);
    expect(result.deck?.slides[0]?.objects?.[1]).toMatchObject({ text: 'Orders grew' });
    expect(result.unresolved).toEqual([]);
  });

  it('preserves a content lock and says why the finding stays', () => {
    const result = repairDeck(broken(['content']));
    expect(result.applied).toEqual([]);
    expect(result.deck?.slides[0]?.objects?.[1]).toMatchObject({ fontSize: 12, color: 'border' });
    expect(result.unresolved.some((u) => u.reason?.includes('lock'))).toBe(true);
  });

  it('preserves a geometry lock', () => {
    const locked = tiny({
      objects: [
        title,
        {
          id: 'body',
          type: 'text',
          slot: 'body',
          text: 'Orders grew',
          frame: { x: 80, y: 40, w: 600, h: 120 },
          locks: ['geometry'],
        },
      ],
    });
    const result = repairDeck(locked);
    expect(result.applied).toEqual([]);
    expect(result.deck?.slides[0]?.objects?.[1]).toMatchObject({ frame: { y: 40 } });
    expect(result.unresolved.some((u) => u.reason !== undefined)).toBe(true);
  });

  it('reports what no repair can change', () => {
    const result = repairDeck(
      tiny({
        objects: [title, { id: 'body', type: 'text', slot: 'body', text: 'word '.repeat(70) }],
      }),
    );
    expect(result.applied).toEqual([]);
    expect(result.unresolved.map((u) => u.rule)).toContain('design/density');
  });
});

describe('ak-render design', () => {
  async function run(...args: string[]) {
    let out = '';
    let err = '';
    const code = await cli(args, {
      stdout: (text: string) => {
        out += text;
      },
      stderr: (text: string) => {
        err += text;
      },
    } as never);
    return { code, out, err };
  }
  const deckFile = join(root, 'talk.json');
  writeFileSync(deckFile, JSON.stringify(talk));

  it('imports a kit, writes three variants and repairs', async () => {
    const brandFile = join(root, 'branded.yaml');
    const kit = join(kitDir, 'kit.yaml');
    expect((await run('design', 'brand', deckFile, kit, '--out', brandFile)).code).toBe(0);
    const out = join(root, 'looks');
    const variants = await run('design', 'variants', brandFile, '--out', out, '--json');
    expect(variants.code).toBe(0);
    for (const name of ['stacked', 'split', 'spotlight']) {
      expect(parse(readFileSync(join(out, `${name}.yaml`), 'utf8')).brand.name).toBe('Northwind');
    }
    const fixed = join(root, 'fixed.yaml');
    const repaired = await run('design', 'repair', brandFile, '--out', fixed, '--json');
    expect(JSON.parse(repaired.out).passes).toBeLessThanOrEqual(2);
  });

  it('never writes over its input and needs --out', async () => {
    expect((await run('design', 'repair', deckFile, '--out', deckFile)).code).not.toBe(0);
    expect((await run('design', 'repair', deckFile)).code).toBe(2);
    expect((await run('design', 'paint', deckFile, '--out', 'x')).code).toBe(2);
  });
});
