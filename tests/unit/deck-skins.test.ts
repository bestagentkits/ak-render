/** Theme designs, the phone toolbar and what deck authoring reports. */
import { describe, expect, it } from 'vitest';
import { auditDeck } from '../../src/deck/agent/deck-audit.js';
import { describeDeck, formatDeckDescription } from '../../src/deck/describe.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { deckSkin } from '../../src/deck/html/skins.js';
import { LAYOUTS } from '../../src/deck/layouts.js';
import { validateDeck } from '../../src/deck/validate.js';
import { PRESETS } from '../../src/theme/presets.js';

const deckOf = (slides: unknown[], theme: unknown = 'editorial') => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Skins' },
  theme,
  slides,
});
const cover = { layout: 'cover', objects: [{ type: 'text', slot: 'title', text: 'Title' }] };
const styles = (input: unknown) =>
  /<style[^>]*>([\s\S]*?)<\/style>/u.exec(compileDeck(input).html)?.[1] ?? '';

describe('theme designs', () => {
  it('gives each preset a design of its own', () => {
    const designs = Object.values(PRESETS).map(
      (preset) => deckSkin(preset.recipes?.skin)?.stage ?? '',
    );
    expect(designs).not.toContain('');
    expect(new Set(designs).size).toBe(Object.keys(PRESETS).length);
  });

  it('draws none for "none" or a name it does not know', () => {
    for (const skin of ['none', 'toString', undefined]) expect(deckSkin(skin)).toBeUndefined();
  });

  it.each(Object.keys(PRESETS))('writes the %s design, and drops it on request', (name) => {
    const recipe = PRESETS[name as keyof typeof PRESETS]?.recipes?.skin;
    const own = deckSkin(recipe);
    expect(styles(deckOf([cover], name))).toContain(own?.stage);
    const plain = styles(deckOf([cover], { preset: name, recipes: { skin: 'none' } }));
    expect(plain).not.toContain(own?.stage);
    expect(plain).not.toContain(own?.phone);
  });

  it('draws the stock ring only where no design dresses the slide', () => {
    const ring = '<span class="ak-orb">';
    expect(compileDeck(deckOf([cover])).html).not.toContain(ring);
    expect(compileDeck(deckOf([{ ...cover, background: 'accent' }])).html).toContain(ring);
    const off = { preset: 'editorial', recipes: { skin: 'none' } };
    expect(compileDeck(deckOf([cover], off)).html).toContain(ring);
  });

  it('refers to nothing outside the file', () => {
    for (const preset of Object.values(PRESETS)) {
      const own = deckSkin(preset.recipes?.skin);
      expect(`${own?.stage}${own?.phone}`).not.toMatch(/url\(|@import/u);
    }
  });
});

describe('slide details', () => {
  const closing = (extra: Record<string, unknown>) => ({
    layout: 'closing',
    objects: [{ type: 'text', id: 'next', slot: 'body', items: ['Book', 'Share'], ...extra }],
  });

  it('moves a centred list as one block beside its markers', () => {
    expect(styles(deckOf([closing({})]))).toContain(
      '#ak-o-next ul{width:fit-content;max-width:100%;margin-inline:auto;text-align:start}',
    );
    expect(styles(deckOf([closing({ align: 'left' })]))).not.toContain('#ak-o-next ul');
  });

  it('marks a side the author chose', () => {
    expect(compileDeck(deckOf([closing({})])).html).not.toMatch(/class="[^"]*ak-aligned/u);
    expect(compileDeck(deckOf([closing({ align: 'center' })])).html).toMatch(
      /class="[^"]*ak-aligned/u,
    );
  });

  it('keeps the rows of a short table from filling its frame', () => {
    const table = { type: 'table', id: 't', columns: ['A', 'B'], rows: [['1', '2']] };
    const css = styles(deckOf([{ layout: 'title-content', objects: [table] }]));
    const rows = Number(/#ak-o-t\{--ak-rows:(\d+)px\}/u.exec(css)?.[1]);
    expect(rows).toBeGreaterThan(64);
    expect(rows).toBeLessThan(160);
    expect(css).toContain('height:min(100%,380px,var(--ak-rows,380px))');
  });

  it('puts the less used controls behind a disclosure button', () => {
    const { html } = compileDeck(deckOf([cover]));
    expect(html).toMatch(
      /data-ak-do="more" aria-label="More controls"[^>]*aria-expanded="false" aria-controls="ak-more-controls"/u,
    );
    const panel = /<span class="ak-extra" id="ak-more-controls"[\s\S]*?<\/span><\/nav>/u.exec(html);
    const inside = [...(panel?.[0] ?? '').matchAll(/data-ak-do="(\w+)"/gu)].map((m) => m[1]);
    expect(inside).toEqual(['autoplay', 'loop', 'blackout', 'theme', 'fullscreen', 'help']);
  });

  it('names what the phone menu shows in the deck language', () => {
    const { html } = compileDeck({ ...deckOf([cover]), meta: { title: 'Skins', lang: 'vi-VN' } });
    const names = [...html.matchAll(/data-ak-name="([^"]*)"/gu)].map((m) => m[1]);
    expect(names).toEqual([
      'Tự động phát',
      'Lặp lại',
      'Màn hình đen',
      'Sáng hoặc tối',
      'Toàn màn hình',
      'Phím tắt',
    ]);
    expect(html).toContain('data-ak-do="autoplay" aria-label="Tự động phát (A)"');
    expect(html).toContain('data-ak-do="more" aria-label="Điều khiển khác"');
    expect(compileDeck(deckOf([cover])).html).toContain('data-ak-name="Black screen"');
  });
});

describe('authoring feedback', () => {
  const messages = (input: unknown) =>
    validateDeck(input).diagnostics.map((d) => `${d.path}: ${d.message}`);

  it('reports names and references in the same pass as the shape', () => {
    const found = messages(
      deckOf(
        [
          { ...cover, layout: 'covr', title: 'x' },
          {
            layout: 'title-content',
            objects: [
              { type: 'bullets', id: 'b' },
              { type: 'text', slot: 'headline', text: 'x' },
            ],
          },
          { layout: 'title-content', objects: 3 },
        ],
        'executive-reprot',
      ),
    );
    expect(found.join('\n')).toContain('slides[0].title: unknown field "title"; expected one of ');
    expect(found.join('\n')).toContain('slides[1].objects[0].type: expected an object type');
    expect(found.join('\n')).toContain('slides[2].objects: expected array');
    expect(found.join('\n')).toContain('closest: executive-report');
    expect(found.join('\n')).toContain('unknown layout "covr"');
    expect(found).toContain(
      'slides[1].objects[1].slot: layout "title-content" has no slot "headline"; expected one of title, body',
    );
  });

  it('names every preset when none is near', () => {
    expect(messages(deckOf([cover], 'nope'))[0]).toContain(
      `presets: ${Object.keys(PRESETS).sort().join(', ')}`,
    );
  });

  it('checks no part of a deck whose own fields are wrong', () => {
    const found = validateDeck({ ...deckOf([{ ...cover, layout: 'covr' }]), meta: 4 });
    expect(found.diagnostics.map((d) => d.path)).toEqual(['meta']);
  });

  it('gives the path of what an audit finding names', () => {
    const chart = {
      type: 'chart',
      chart: 'column',
      categories: ['Q1'],
      series: [{ name: 'Teams', values: [4] }],
    };
    const box = { type: 'text', text: 'Over', frame: { x: 100, y: 300, w: 400, h: 100 } };
    const { findings } = auditDeck(
      deckOf([cover, { layout: 'title-content', objects: [chart, box] }]),
    );
    const alt = findings.find((f) => f.rule === 'deck/missing-alt');
    expect(alt?.paths).toEqual(['slides[1].objects[0]']);
    expect(alt?.message).toMatch(/^slides\[1\]\.objects\[0\]: chart "/u);
    const named = findings.filter((f) => f.objects.length > 0);
    expect(named.every((f) => f.paths?.length === f.objects.length)).toBe(true);
  });

  it('says what each side-by-side slot takes, and stays short', () => {
    const text = formatDeckDescription(describeDeck());
    for (const layout of LAYOUTS) {
      for (const slot of layout.slots.filter((entry) => entry.flow === 'row')) {
        expect(text).toContain(`${layout.name}.${slot.name}: one text object per`);
      }
    }
    expect(text.length).toBeLessThan(6000);
  });
});
