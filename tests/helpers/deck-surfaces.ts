/** Slides holding everything a deck can write words on, for one background. */

import { COLOR_ROLES } from '../../src/deck/types.js';
import { CORPUS_TYPES, caseDeck } from './deck-corpus.js';

type Slide = Record<string, unknown>;
const FILLS = [undefined, 'none', ...COLOR_ROLES] as const;

export function slidesOfObjects(background: string): Slide[] {
  const slide = (name: string, layout: string, objects: unknown[]): Slide => ({
    id: `${background}-o-${name}`,
    layout,
    background,
    objects,
  });
  const shapes = FILLS.map((fill, i) => ({
    type: 'shape',
    shape: 'round-rect',
    ...(fill === undefined ? {} : { fill }),
    text: 'Label',
    frame: { x: 20 + (i % 5) * 250, y: 40 + Math.floor(i / 5) * 140, w: 230, h: 120 },
  }));
  const lines = (['line', 'arrow'] as const).map((shape, i) => ({
    type: 'shape',
    shape,
    text: `Label on ${shape}`,
    frame: { x: 100, y: 540 + i * 80, w: 420, h: 70 },
  }));
  const chart = (kind: string, x: number) => ({
    type: 'chart',
    chart: kind,
    title: 'Revenue',
    frame: { x, y: 180, w: 380, h: 400 },
    categories: ['North', 'South', 'West'],
    series:
      kind === 'pie'
        ? [{ name: 'Share', values: [5, 3, 2] }]
        : [
            { name: 'This year', values: [12, 18, 9] },
            { name: 'Plan', values: [10, 14, 11] },
          ],
  });
  const title = { type: 'text', slot: 'title', text: 'Heading' };
  return [
    slide('shapes', 'blank', [...shapes, ...lines]),
    slide('charts', 'blank', [chart('column', 20), chart('line', 440), chart('pie', 860)]),
    slide('table', 'title-content', [
      title,
      {
        type: 'table',
        slot: 'body',
        columns: ['Region', 'Revenue'],
        rows: [
          ['North', '12'],
          ['South', '18'],
        ],
      },
    ]),
    slide('comparison', 'comparison', [
      title,
      { type: 'text', slot: 'left', text: 'Before\nManual steps\nSlow review' },
      { type: 'text', slot: 'right', text: 'After\nOne command\nSame day' },
    ]),
    slide('process', 'process', [
      title,
      { type: 'text', slot: 'steps', text: 'Plan\nAgree the goal' },
      { type: 'text', slot: 'steps', text: 'Ship\nTell everyone' },
    ]),
    slide('roadmap', 'roadmap', [
      title,
      { type: 'text', slot: 'phases', text: 'Now\nFix the fit' },
      { type: 'text', slot: 'phases', text: 'Next\nShip it' },
    ]),
    slide('agenda', 'agenda', [title, { type: 'text', slot: 'body', items: ['One', 'Two'] }]),
    slide('kpi', 'kpi', [
      title,
      { type: 'text', slot: 'metrics', text: '42%\nActivation' },
      { type: 'text', slot: 'metrics', text: '12k\nUsers' },
    ]),
    slide('cover', 'cover', [
      { type: 'text', slot: 'kicker', text: 'Quarterly' },
      { type: 'text', slot: 'title', text: 'Review' },
      { type: 'text', slot: 'subtitle', text: 'What changed' },
    ]),
    slide('quote', 'quote', [
      { type: 'text', slot: 'quote', text: 'It worked the first time.' },
      { type: 'text', slot: 'attribution', text: 'A customer' },
    ]),
  ];
}

/** A deck is one page, so reference ids repeated on each background would clash. */
function ownAnchors(block: unknown, background: string): unknown {
  const one = block as { type?: string; items?: { id: string }[] };
  if (one.type !== 'references') return block;
  return { ...one, items: one.items?.map((item) => ({ ...item, id: `${item.id}-${background}` })) };
}

/** Two block types a slide; `share` keeps every twelfth type, from that one. */
export function slidesOfBlocks(background: string, share?: number): Slide[] {
  const types = CORPUS_TYPES.filter(
    (_, i) => share === undefined || i % COLOR_ROLES.length === share,
  );
  const blocks = types.map((type) => {
    const deck = caseDeck({ type, length: 'typical', language: 'en', frame: [544, 456] }) as {
      slides: { objects: { block?: unknown }[] }[];
    };
    return { type, block: deck.slides[0]?.objects[1]?.block };
  });
  const out: Slide[] = [];
  for (let i = 0; i < blocks.length; i += 2) {
    out.push({
      id: `${background}-${blocks[i]?.type}`,
      layout: 'blank',
      background,
      objects: blocks.slice(i, i + 2).map(({ block }, at) => ({
        type: 'block',
        frame: { x: 40 + at * 620, y: 60, w: 580, h: 600 },
        block: ownAnchors(block, background),
      })),
    });
  }
  return out;
}
