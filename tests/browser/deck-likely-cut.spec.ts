/**
 * Two shapes where the fit was once wrong, held against Chromium: the certain
 * line count of a system serif, and a sparse block set larger than asked.
 */
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { drawnFit, slideSpills } from '../helpers/deck-drawn.js';
import { randomSlides } from '../helpers/deck-random.js';

test.use({ viewport: { width: 1280, height: 720 } });

const deck = (theme: string, slide: Record<string, unknown>) => ({
  kind: 'deck',
  version: 1,
  theme,
  meta: { title: 'Fit' },
  slides: [{ id: 'a', ...slide }],
});

const BULLET = 'Customers can finish this step without contacting our support team';

test('a comparison of 9 and 10 bullets in a system serif is refused only if it is cut', async ({
  context,
}) => {
  // From columns that all fit to columns where every bullet wraps.
  for (const every of [99, 3, 2, 1]) {
    const items = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        i % every === 0 ? BULLET : 'Each request is closed the same day',
      );
    const { html, diagnostics } = compileDeck(
      deck('research-notebook', {
        layout: 'comparison',
        objects: [
          { type: 'text', slot: 'title', text: 'Before and after' },
          { type: 'text', slot: 'left', items: items(9) },
          { type: 'text', slot: 'right', items: items(10) },
        ],
      }),
      { allowOverflow: true },
    );
    const rules = diagnostics.map((d) => String(d.details?.rule));
    const cut = (await slideSpills(context, html)).length > 0;
    if (cut) expect(rules.filter((r) => /overflow|likely-cut/.test(r))).not.toEqual([]);
    else expect(rules.filter((r) => r.endsWith('overflow'))).toEqual([]);
  }
});

test('three paragraphs of rich text set larger than asked are drawn whole', async ({ context }) => {
  const { html, diagnostics } = compileDeck(
    deck('crimson-press', {
      layout: 'title-content',
      objects: [
        { type: 'text', slot: 'title', text: 'What changed' },
        {
          type: 'block',
          slot: 'body',
          block: { type: 'rich-text', text: Array(3).fill(`${BULLET}.`).join('\n\n') },
        },
      ],
    }),
  );
  expect(diagnostics).toEqual([]);
  // The case is about zoom: it has to be drawn larger than its normal size.
  expect(html).toContain('zoom:1.5');
  expect((await drawnFit(context, html)).problem).toBeUndefined();
});

// A system serif row is drawn a little taller than its lines add up to.
test('a table in a system serif that only just overflows is reported', async ({ context }) => {
  for (const [seed, index] of [
    [604, 197],
    [605, 268],
  ] as const) {
    const slide = randomSlides(seed, 440).find((i) => i.name.startsWith(`seed ${seed} #${index} `));
    const { html, diagnostics } = compileDeck(slide?.deck, { allowOverflow: true });
    if ((await slideSpills(context, html)).length > 0) expect(diagnostics).not.toEqual([]);
  }
});
