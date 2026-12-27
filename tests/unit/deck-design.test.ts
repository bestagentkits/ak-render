import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { run as cli } from '../../src/cli.js';
import { auditDeck } from '../../src/deck/agent/deck-audit.js';
import { audienceDeck } from '../../src/deck/audience.js';
import { brandTheme, logoBox } from '../../src/deck/design/brand.js';
import { importBrand } from '../../src/deck/design/brand-import.js';
import { repairDeck } from '../../src/deck/design/repair.js';
import { reviewDesign, worstContrast } from '../../src/deck/design/review.js';
import { deckVariants } from '../../src/deck/design/variants.js';
import { resolveDeck } from '../../src/deck/geometry.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/export.js';
import {
  COLOR_ROLES,
  type DeckDocument,
  type DeckObject,
  type Slide,
} from '../../src/deck/types.js';
import { validateDeck } from '../../src/deck/validate.js';
import {
  BRAND_KIT,
  fiftyPageReport,
  png,
  talkFrom,
  writeBrandKit,
} from '../helpers/design-deck.js';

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
const withForest = (deck: DeckDocument): DeckDocument => ({
  ...deck,
  assets: {
    ...deck.assets,
    forest: { type: 'image/png', data: png(32, 18, [10, 40, 20]).toString('base64') },
  },
});
const fullPicture = (): DeckObject =>
  ({
    id: 'photo',
    type: 'image',
    src: 'asset:forest',
    alt: 'A dark forest',
    frame: { x: 0, y: 0, w: 1280, h: 720 },
  }) as DeckObject;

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
    expect(compileDeck(talk).html).not.toContain('ak-brand-logo');
    expect(brandTheme(talk)).toBe(talk.theme);
    // A layout that no slide names leaves every byte as it was.
    const spare = tiny({ objects: [title] });
    const unused = structuredClone(spare);
    unused.layouts = [
      {
        name: 'spare',
        slots: [{ name: 'a', box: { x: 0, y: 0, w: 600, h: 100 }, accepts: ['text'], flow: 'row' }],
      },
    ];
    expect(compileDeck(unused).html).toBe(compileDeck(spare).html);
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

  it.each([
    ['Source Sans 3', '"Source Sans 3"'],
    ["'Source Sans 3', serif", '"Source Sans 3", serif'],
  ])('quotes the brand family %s', (written, quoted) => {
    const deck = branded(tiny({ objects: [title] }));
    (deck.brand as NonNullable<DeckDocument['brand']>).heading = written;
    const theme = brandTheme(deck) as { tokens: Record<string, string> };
    expect(theme.tokens['font-heading']).toBe(`${quoted}, system-ui, sans-serif`);
    expect(theme.tokens['font-body']).toBe('"AK Geist", system-ui, sans-serif');
    expect(compileDeck(deck).html).toContain(quoted);
  });

  it.each(["O'Neil", 'AK Geist"', '"AK Geist', 'AK\tGeist', 'AK\nGeist', 'Geist,,serif'])(
    'refuses the brand family %j at import and in a deck',
    (family) => {
      const kit = BRAND_KIT.replace('heading: AK Geist', `heading: ${JSON.stringify(family)}`);
      const imported = importBrand(talk, kit, kitDir);
      expect(!imported.ok && imported.message).toMatch(/heading/);
      const deck = branded(tiny({ objects: [title] }));
      (deck.brand as NonNullable<DeckDocument['brand']>).heading = family;
      expect(validateDeck(deck).diagnostics.map((d) => d.path)).toContain('brand.heading');
    },
  );

  it('refuses an SVG picture by its type', () => {
    writeFileSync(join(kitDir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const result = importBrand(talk, BRAND_KIT.replace('logo.png', 'logo.svg'), kitDir);
    expect(!result.ok && result.message).toMatch(/not a PNG, JPEG, GIF or WebP$/);
  });

  it('draws the logo over every object, in the web deck as in PowerPoint', () => {
    const deck = branded(withForest(tiny({ layout: 'cover', objects: [title, fullPicture()] })));
    const page = compileDeck(deck).html;
    const logoAt = page.indexOf('<img class="ak-brand-logo"');
    expect(logoAt).toBeGreaterThan(page.indexOf('ak-obj-image'));
    expect(page).toMatch(/\.ak-brand-logo\{[^}]*z-index:3[;}]/);
  });

  it('keeps the logo of a picture slide clear of the accent rule', () => {
    const box = logoBox('image-story') as { y: number; h: number };
    // The rule of that layout is drawn from 64 to 68.
    expect(box.y > 68 + 24 || box.y + box.h < 64 - 24).toBe(true);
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

describe('contrast against what lies under the text', () => {
  const frame = { x: 200, y: 300, w: 400, h: 120 };
  const around = { x: 160, y: 260, w: 480, h: 200 };
  const words = (color: string): DeckObject =>
    ({ id: 'words', type: 'text', text: 'Orders grew', color, frame }) as DeckObject;
  const shape = (fill: string, box = around, kind = 'rect'): DeckObject =>
    ({ id: 'under', type: 'shape', shape: kind, fill, frame: box }) as DeckObject;
  const contrast = (deck: DeckDocument) =>
    reviewDesign(deck).filter((f) => f.rule === 'design/contrast');

  it.each<[string, DeckObject]>([
    ['an accent shape', shape('accent')],
    ['a picture', fullPicture()],
    ['a shape that covers part of it', shape('accent', { x: 400, y: 260, w: 480, h: 200 })],
    ['a shape whose outline is not a box', shape('accent', around, 'triangle')],
  ])('keeps a colour that reads on %s', (_name, under) => {
    const deck = withForest(tiny({ objects: [title, under, words('accent-contrast')] }));
    expect(contrast(deck)).toEqual([]);
    const repaired = repairDeck(deck);
    expect(repaired.applied).toEqual([]);
    expect(repaired.deck?.slides[0]?.objects?.[2]).toMatchObject({ color: 'accent-contrast' });
  });

  it('measures against the topmost fill', () => {
    const covered = [title, shape('background'), { ...shape('accent'), id: 'top' } as DeckObject];
    expect(contrast(tiny({ objects: [...covered, words('accent')] }))).toHaveLength(1);
    expect(contrast(tiny({ objects: [...covered, words('accent-contrast')] }))).toEqual([]);
  });

  it('ignores what is drawn over the text and what has no fill', () => {
    const unfilled = tiny({ objects: [title, shape('none'), words('accent-contrast')] });
    expect(contrast(unfilled)).toHaveLength(1);
    const over = tiny({ objects: [title, words('accent-contrast'), shape('accent')] });
    expect(contrast(over)).toHaveLength(1);
  });

  it('measures the words of a comparison card against the card', () => {
    const deck = tiny({
      layout: 'comparison',
      background: 'accent',
      objects: [
        title,
        { id: 'words', type: 'text', slot: 'left', text: 'Orders grew', color: 'accent-contrast' },
      ],
    });
    expect(contrast(deck)).toHaveLength(1);
  });
});

describe('a covered logo', () => {
  const cover = (object: DeckObject): DeckDocument =>
    branded(withForest(tiny({ layout: 'cover', objects: [title, object] })));
  const mark = {
    id: 'mark',
    type: 'shape',
    shape: 'rect',
    frame: { x: 100, y: 40, w: 200, h: 60 },
  } as DeckObject;

  it.each([
    ['a picture', fullPicture()],
    ['a shape', mark],
  ])('is reported under %s, which repair leaves where it was put', (_name, object) => {
    const deck = cover(object);
    const found = reviewDesign(deck).find((f) => f.rule === 'design/logo-overlap');
    expect(found?.objects).toEqual([object.id]);
    const repaired = repairDeck(deck);
    expect(repaired.applied).toEqual([]);
    expect(repaired.unresolved.map((u) => u.rule)).toContain('design/logo-overlap');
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

describe('a repair that would not help', () => {
  const frame = { x: 200, y: 300, w: 400, h: 120 };
  const around = { x: 160, y: 260, w: 480, h: 200 };
  const painted = (color: string, fill: string, background: string): DeckDocument =>
    tiny({
      background: background as NonNullable<Slide['background']>,
      objects: [
        title,
        { id: 'under', type: 'shape', shape: 'rect', fill, frame: around } as DeckObject,
        { id: 'words', type: 'text', text: 'Orders grew', color, frame } as DeckObject,
      ],
    });
  const onWords = (issues: { rule: string; objects: string[] }[]) =>
    issues.filter((i) => i.rule === 'design/contrast' && i.objects.includes('words'));
  const drawn = (deck: DeckDocument, id: string) =>
    resolveDeck(deck).slides[0]?.objects.find((o) => o.id === id);

  it('keeps a colour that reads better than the default on its fill', () => {
    const result = repairDeck(painted('accent', 'text', 'background'));
    expect(result.applied).toEqual([]);
    expect(result.deck?.slides[0]?.objects?.[2]).toMatchObject({ color: 'accent' });
    expect(onWords(result.unresolved)).toMatchObject([
      { reason: 'removing the color would not improve the contrast' },
    ]);
  });

  it.each(['background', ...COLOR_ROLES])('never lowers the worst ratio on a %s slide', (page) => {
    const worse: string[] = [];
    for (const fill of ['none', ...COLOR_ROLES]) {
      for (const color of COLOR_ROLES) {
        const deck = painted(color, fill, page);
        const result = repairDeck(deck);
        const before = worstContrast(deck, 'words') as number;
        const after = worstContrast(result.deck as DeckDocument, 'words') as number;
        const changed = result.applied.length > 0;
        const cleared = onWords(result.unresolved).length === 0;
        if (changed ? !(after > before) : after !== before) worse.push(`${color} on ${fill}`);
        if (!changed && !cleared && !onWords(result.unresolved).every((u) => 'reason' in u)) {
          worse.push(`${color} on ${fill} without a reason`);
        }
      }
    }
    expect(worse).toEqual([]);
  });

  it('keeps a title size that sets it further above its rival than the layout would', () => {
    const deck = tiny({
      objects: [
        { ...title, fontSize: 70 } as DeckObject,
        { id: 'body', type: 'text', slot: 'body', text: 'Orders grew', fontSize: 64 },
      ],
    });
    const result = repairDeck(deck);
    expect(result.deck?.slides[0]?.objects?.[0]).toMatchObject({ fontSize: 70 });
    expect(rules(result.deck as DeckDocument)).not.toContain('design/hierarchy');
  });

  it('keeps a small size that lets more of the text fit', () => {
    const deck = tiny({
      objects: [
        {
          ...title,
          text: 'Orders grew in every region. '.repeat(40),
          fontSize: 20,
        } as DeckObject,
      ],
    });
    const result = repairDeck(deck);
    expect(result.applied).toEqual([]);
    expect(drawn(result.deck as DeckDocument, 'head')?.text?.fontSize).toBe(20);
    expect(result.unresolved.map((u) => u.reason)).toContain(
      'removing the fontSize would not lessen this finding',
    );
  });

  it('keeps a hand-placed frame that holds more than its slot', () => {
    const deck = tiny({
      objects: [
        title,
        {
          id: 'body',
          type: 'text',
          slot: 'body',
          text: 'Orders grew in every region. '.repeat(220),
          frame: { x: 0, y: 180, w: 1280, h: 540 },
        },
      ],
    });
    const result = repairDeck(deck);
    expect(result.applied).toEqual([]);
    expect(result.unresolved).toContainEqual(
      expect.objectContaining({
        rule: 'deck/text-overflow',
        reason: 'returning it to its slot would not lessen this finding',
      }),
    );
  });
});

describe('a repair that would harm contrast', () => {
  const overlap = { x: 800, y: 90, w: 300, h: 80 };
  const panel: DeckObject = {
    id: 'panel',
    type: 'shape',
    shape: 'rect',
    fill: 'text',
    frame: { x: 60, y: 190, w: 1160, h: 480 },
  };
  const body: DeckObject = { id: 'body', type: 'text', text: 'Returns fell 7%' };

  it('keeps default-colour text off a panel painted in its own ink', () => {
    const deck = tiny({ objects: [panel, title, { ...body, slot: 'body', frame: overlap }] });
    const before = worstContrast(deck, 'body');
    expect(before).toBeGreaterThan(4.5);
    const result = repairDeck(deck);
    expect(result.applied).toEqual([]);
    expect(result.deck?.slides[0]?.objects?.[2]).toMatchObject({ frame: overlap });
    expect(worstContrast(result.deck as DeckDocument, 'body')).toBe(before);
    expect(result.unresolved).toContainEqual(
      expect.objectContaining({
        rule: 'deck/overlap',
        reason: expect.stringContaining('contrast of "body" in the light scheme'),
      }),
    );
  });

  it('also protects text that stays put when the panel would move under it', () => {
    const deck = tiny({
      objects: [
        { ...panel, slot: 'body', frame: overlap },
        title,
        { ...body, frame: { x: 200, y: 300, w: 400, h: 120 } },
      ],
    });
    const result = repairDeck(deck);
    expect(result.applied).toEqual([]);
    expect(result.unresolved.find((u) => u.rule === 'deck/overlap')?.reason).toContain(
      'contrast of "body" in the light scheme',
    );
  });

  it('keeps a measurable background when a move would put only part of the text over a fill', () => {
    const strip = { ...panel, frame: { x: 80, y: 200, w: 30, h: 456 } };
    const deck = tiny({ objects: [strip, title, { ...body, slot: 'body', frame: overlap }] });
    const result = repairDeck(deck);
    expect(result.applied).toEqual([]);
    expect(result.unresolved.find((u) => u.rule === 'deck/overlap')?.reason).toContain(
      'make the contrast of "body" impossible to measure',
    );
  });

  it('allows a move to a different fill when the text still reads in both schemes', () => {
    const deck = tiny({
      objects: [{ ...panel, fill: 'surface' }, title, { ...body, slot: 'body', frame: overlap }],
    });
    const result = repairDeck(deck);
    expect(result.applied).toMatchObject([{ object: 'body', change: 'returned to its slot' }]);
    expect(worstContrast(result.deck as DeckDocument, 'body')).toBeGreaterThan(4.5);
  });

  it('checks the higher contrast threshold when a large font would shrink', () => {
    const deck = branded(tiny({ objects: [title, { ...body, slot: 'body', fontSize: 44 }] }));
    const palette = (deck.brand as NonNullable<DeckDocument['brand']>).palette;
    palette.light.text = '#858585';
    const ratio = worstContrast(deck, 'body');
    expect(ratio).toBeGreaterThan(3);
    expect(ratio).toBeLessThan(4.5);
    expect(rules(deck)).not.toContain('design/contrast');
    const result = repairDeck(deck);
    expect(result.applied).toEqual([]);
    expect(result.unresolved.find((u) => u.rule === 'design/hierarchy')?.reason).toContain(
      'contrast of "body" in the light scheme',
    );
  });

  it.each(['#777777', '#555555'])(
    'rejects a better worst ratio if dark text at %s would fall or sink further below target',
    (border) => {
      const deck = branded(tiny({ objects: [title, { ...body, slot: 'body', color: 'border' }] }));
      const { light, dark } = (deck.brand as NonNullable<DeckDocument['brand']>).palette;
      light.background = '#ffffff';
      light.border = '#ffffff';
      dark.background = '#000000';
      dark.border = border;
      dark.text = '#444444';
      expect(worstContrast(deck, 'body')).toBe(1);
      const result = repairDeck(deck);
      expect(result.applied).toEqual([]);
      expect(result.unresolved.find((u) => u.objects.includes('body'))?.reason).toContain(
        'contrast of "body" in the dark scheme',
      );
    },
  );
});

describe('a repair that would cut text worse', () => {
  const sentences = (n: number) => 'Orders grew in every region. '.repeat(n);
  const excess = (deck: DeckDocument, id: string): number => {
    const found = validateDeck(deck).diagnostics.filter(
      (d) => d.nodeId === id && d.details?.rule === 'deck/text-overflow',
    );
    return Math.max(
      0,
      ...found.map((d) => Number(d.details?.needed) - Number(d.details?.available)),
    );
  };

  it('keeps a small size in a locked box and says why', () => {
    const deck = tiny({
      objects: [
        title,
        {
          id: 'body',
          type: 'text',
          slot: 'body',
          text: sentences(12),
          fontSize: 12,
          frame: { x: 80, y: 300, w: 400, h: 40 },
          locks: ['geometry'],
        },
      ],
    });
    const result = repairDeck(deck);
    expect(result.applied).toEqual([]);
    expect(excess(result.deck as DeckDocument, 'body')).toBe(excess(deck, 'body'));
    expect(result.unresolved).toContainEqual(
      expect.objectContaining({
        rule: 'deck/font-size-below-minimum',
        reason: 'removing the fontSize would cut the text of "body" worse',
      }),
    );
  });

  it('keeps a hand-placed box whose slot would cut more', () => {
    const deck = tiny({
      objects: [
        title,
        {
          id: 'body',
          type: 'text',
          slot: 'body',
          text: sentences(220),
          frame: { x: 40, y: 40, w: 1200, h: 560 },
        },
      ],
    });
    const result = repairDeck(deck);
    expect(result.applied).toEqual([]);
    expect(result.deck?.slides[0]?.objects?.[1]).toHaveProperty('frame');
    expect(result.unresolved).toContainEqual(
      expect.objectContaining({
        rule: 'deck/overlap',
        reason: 'returning it to its slot would cut the text of "body" worse',
      }),
    );
  });

  const returned = (object: Record<string, unknown>) =>
    repairDeck(tiny({ objects: [title, { id: 'body', slot: 'body', ...object } as DeckObject] }));

  it('keeps a hand-placed table whose slot would cut more rows', () => {
    const result = returned({
      type: 'table',
      columns: ['Region', 'Orders'],
      rows: Array.from({ length: 24 }, (_, i) => [`Region ${i}`, i]),
      frame: { x: 40, y: 40, w: 1200, h: 660 },
    });
    expect(result.applied).toEqual([]);
    expect(result.unresolved.map((u) => u.reason)).toContain(
      'returning it to its slot would cut the text of "body" worse',
    );
  });

  it('keeps a hand-placed block that its slot could not hold', () => {
    const result = returned({
      type: 'block',
      block: {
        type: 'code',
        language: 'text',
        text: Array.from({ length: 14 }, (_, i) => `line ${i}`).join('\n'),
      },
      frame: { x: 40, y: 10, w: 1200, h: 700 },
    });
    expect(result.applied).toEqual([]);
    expect(result.unresolved.map((u) => u.reason)).toContain(
      'returning it to its slot would cut the text of "body" worse',
    );
  });
});

describe('brand font names', () => {
  const heading = (list: string): string => {
    const deck = branded();
    const theme = brandTheme({
      ...deck,
      brand: { ...(deck.brand as NonNullable<DeckDocument['brand']>), heading: list },
    }) as { tokens: Record<string, string> };
    return theme.tokens['font-heading'] as string;
  };

  it('leaves a generic name unquoted in any letter case', () => {
    expect(heading('Serif, BLINKMACSYSTEMFONT, Geist')).toBe(
      'Serif, BLINKMACSYSTEMFONT, "Geist", system-ui, sans-serif',
    );
  });

  it('keeps the quotes the author wrote', () => {
    expect(heading(`"serif", 'Monospace'`)).toBe(`"serif", 'Monospace', system-ui, sans-serif`);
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

  it('never replaces a file it reads with a variant', async () => {
    const dir = join(root, 'again');
    const source = join(dir, 'split.yaml');
    mkdirSync(dir, { recursive: true });
    writeFileSync(source, JSON.stringify(talk));
    for (const out of [dir, `${dir}/new/..`]) {
      const result = await run('design', 'variants', source, '--out', out);
      expect(result.code).toBe(2);
      expect(result.err).toMatch(/split\.yaml.*choose another/);
    }
    expect(readFileSync(source, 'utf8')).toBe(JSON.stringify(talk));
    expect(readdirSync(dir)).toEqual(['split.yaml']);
  });

  it.each(['kit.yaml', 'logo.png', 'new/../kit.yaml'])(
    'never replaces the approved kit with %s',
    async (name) => {
      const dir = join(root, `approved-${name.replace(/\W/gu, '')}`);
      const kit = writeBrandKit(dir);
      const target = `${dir}/${name}`;
      const before = readFileSync(join(dir, name.replace('new/../', '')));
      const result = await run('design', 'brand', deckFile, kit, '--out', target);
      expect(result.code).toBe(2);
      expect(result.err).toMatch(/choose another/);
      expect(readFileSync(join(dir, name.replace('new/../', '')))).toEqual(before);
    },
  );

  it('never writes over its input and needs --out', async () => {
    expect((await run('design', 'repair', deckFile, '--out', deckFile)).code).not.toBe(0);
    expect((await run('design', 'repair', deckFile)).code).toBe(2);
    expect((await run('design', 'paint', deckFile, '--out', 'x')).code).toBe(2);
  });
});
