import { describe, expect, it } from 'vitest';
import { resolveDeck } from '../../src/deck/geometry.js';
import { compileDeck } from '../../src/deck/html/compile.js';

const deck = (texts: string[]) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Figures' },
  slides: [
    {
      id: 'a',
      layout: 'kpi',
      objects: [
        { type: 'text', slot: 'title', text: 'This quarter' },
        ...texts.map((text) => ({ type: 'text', slot: 'metrics', text })),
      ],
    },
  ],
});

describe('captions under key figures', () => {
  const sentences = [
    '81%\nstart from a template',
    '4 min\ndraft to stage',
    '42 ms\nCustomers can now finish onboarding without contacting support.',
    '0\nnetwork requests',
  ];

  it('are measured at the size they are drawn, so a sentence each fits', () => {
    const { diagnostics } = compileDeck(deck(sentences));
    expect(diagnostics).toEqual([]);
  });

  it('are never drawn under 24 px at 1920', () => {
    const { html } = compileDeck(deck(sentences));
    expect(html).toContain('font:400 max(16px,0.36em)/1.35');
  });

  it('keep the figure large', () => {
    const resolved = resolveDeck(deck(sentences) as never);
    const figures = resolved.slides[0]?.objects.filter((o) => o.slot === 'metrics') ?? [];
    for (const figure of figures) expect(figure.text?.fontSize).toBe(56);
  });
});
