import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { deckOmissions, omissionLines } from '../../src/cli-deck-export.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import {
  addTrack,
  choreographSlide,
  moveTrack,
  removeTrack,
  samplePath,
  slideTimeline,
  slideTransition,
  type TimelineObject,
  updateObject,
  updateTrack,
  validateDeck,
} from '../../src/deck/index.js';
import type { Animation } from '../../src/deck/motion/motion-schema.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import type { DeckDocument } from '../../src/deck/types.js';

const source = readFileSync('fixtures/decks/motion.yaml', 'utf8');
const load = (): DeckDocument => validateDeck(parse(source)).deck as DeckDocument;

const track = (id: string, more: Partial<Animation> = {}): Animation => ({
  id,
  kind: 'entrance',
  trigger: 'click',
  delayMs: 0,
  durationMs: 100,
  easing: 'standard',
  ...more,
});
const object = (id: string, animation: Animation[], step = 0): TimelineObject => ({
  id,
  step,
  frame: { x: 100, y: 100, w: 200, h: 100, rotation: 0 },
  source: { animation },
});
const builds = (objects: TimelineObject[]) =>
  slideTimeline(objects, {}).cues.map((cue) => [cue.track, cue.build, cue.start]);

describe('deck timeline', () => {
  it('runs click, simultaneous and sequential cues', () => {
    expect(
      builds([
        object('a', [track('one')]),
        object('b', [track('two', { trigger: 'with', delayMs: 10 })]),
        object('c', [track('three', { trigger: 'after', delayMs: 5 })]),
        object('d', [track('four')]),
      ]),
    ).toEqual([
      ['one', 1, 0],
      ['two', 1, 10],
      ['three', 1, 115],
      ['four', 2, 0],
    ]);
  });

  it('keeps an entrance on the click its step names, and lets order move cues', () => {
    const objects = [object('a', [track('late')], 3), object('b', [track('soon')], 1)];
    expect(builds(objects)).toEqual([
      ['soon', 1, 0],
      ['late', 3, 0],
    ]);
    expect(slideTimeline(objects, {}).builds).toBe(3);
    expect(
      builds([object('a', [track('x', { order: 2 })]), object('b', [track('y', { order: 1 })])]),
    ).toEqual([
      ['y', 1, 0],
      ['x', 2, 0],
    ]);
  });

  it('turns a path into offsets from the frame and reverses a preset for an exit', () => {
    const [cue] = slideTimeline(
      [
        object('a', [
          track('p', {
            kind: 'emphasis',
            path: [
              { x: 100, y: 100 },
              { x: 400, y: 100 },
            ],
          }),
        ]),
      ],
      {},
    ).cues;
    expect(cue?.frames).toEqual([
      { offset: 0, translate: '0px 0px' },
      { offset: 1, translate: '300px 0px' },
    ]);
    const [out] = slideTimeline([object('a', [track('o', { kind: 'exit' })])], {}).cues;
    expect(out?.frames).toEqual([
      { offset: 0, opacity: 1 },
      { offset: 1, opacity: 0 },
    ]);
    expect(
      samplePath([
        { x: 0, y: 0, c2: { x: 0, y: 50 } },
        { x: 100, y: 0 },
      ]).length,
    ).toBeGreaterThan(4);
  });

  it('holds a same-click emphasis until its delayed entrance starts', () => {
    expect(
      builds([
        object(
          'a',
          [
            track('slow', { delayMs: 500 }),
            track('glow', { order: 2, kind: 'emphasis', trigger: 'with' }),
            track('later', { order: 3, kind: 'exit' }),
          ],
          1,
        ),
        object('b', [track('fast', { order: 1 })], 1),
      ]),
    ).toEqual([
      ['slow', 1, 500],
      ['fast', 1, 0],
      ['glow', 1, 500],
      ['later', 2, 0],
    ]);
  });

  it('never plays a cue on an object that is not revealed yet', () => {
    expect(builds([object('a', [track('out', { kind: 'exit' })], 2)])).toEqual([['out', 3, 0]]);
    const late = [object('a', [track('glow', { kind: 'emphasis', trigger: 'with' })], 3)];
    expect(builds(late)).toEqual([['glow', 3, 0]]);
    expect(slideTimeline(late, {}).builds).toBe(3);
    // Written ahead of the entrance that reveals its object, a cue runs after it.
    expect(builds([object('a', [track('glow', { kind: 'emphasis' }), track('in')])])).toEqual([
      ['in', 1, 0],
      ['glow', 2, 0],
    ]);
    expect(builds([object('a', [track('out', { kind: 'exit' }), track('in')], 2)])).toEqual([
      ['in', 2, 0],
      ['out', 3, 0],
    ]);
  });

  it('plays a preset from where a path left the object', () => {
    const path = [
      { x: 100, y: 100 },
      { x: 100, y: 400 },
    ];
    const [, nudge] = slideTimeline(
      [
        object('a', [
          track('go', { kind: 'emphasis', path }),
          track('nudge', { kind: 'emphasis', preset: 'nudge' }),
        ]),
      ],
      {},
    ).cues;
    expect(nudge?.frames.map((frame) => frame.translate)).toEqual([
      '0px 300px',
      '18px 300px',
      '0px 300px',
    ]);
  });

  it('splits one object into several and leaves unmatched ones to fade', () => {
    const before = [object('hero', [])];
    const after = [object('left', []), object('right', [])];
    const move = slideTransition(
      {
        kind: 'morph',
        durationMs: 500,
        easing: 'enter',
        map: [
          { from: 'hero', to: ['left', 'right', 'gone'] },
          { from: 'nobody', to: ['left'] },
        ],
      },
      before,
      after,
      {},
    );
    expect(move.pairs.map((pair) => [pair.from, pair.to.map((to) => to.id)])).toEqual([
      ['hero', ['left', 'right']],
    ]);
  });
});

describe('deck motion in the file', () => {
  it('plays tracks, keeps the policy and writes the same bytes twice', () => {
    const { html } = compileDeck(source);
    expect(html).toBe(compileDeck(source).html);
    expect(html).toContain('el.animate(');
    expect(html).toContain('data-ak-cued');
    // Chart on click 1, the path on click 2, the exit on click 3.
    expect(html).toContain('data-ak-slide="two" data-ak-step="3"');
    expect(html).not.toContain('(AK_MOTION)');
  });

  it('adds nothing to a deck without motion', () => {
    const still = compileDeck(readFileSync('fixtures/decks/keynote-en.yaml', 'utf8')).html;
    expect(still).not.toContain('el.animate(');
    expect(still).not.toContain('data-ak-cued');
    expect(still).not.toContain('is-leaving');
    expect(still).not.toContain('beforeLeave');
  });

  it('names each object whose motion PowerPoint does not carry', async () => {
    const out = await exportDeckPptx(source);
    const objects = out.report?.slides[1]?.objects ?? [];
    expect(objects.find((o) => o.id === 'chart')?.reason).toContain(
      'animation not exported (entrance wipe)',
    );
    expect(objects.find((o) => o.id === 'left')?.reason).toContain('emphasis path, exit fade');
    expect(out.report?.deck.find((n) => n.code === 'transitions')?.message).toContain('"two"');
    expect(omissionLines(deckOmissions(source), 0)).toEqual([
      '1 slide(s) with animations or transitions: not played; every object is drawn at its frame',
    ]);
  });
});

describe('deck track editing', () => {
  const tracks = (deck: DeckDocument, id: string) =>
    deck.slides[1]?.objects?.find((o) => o.id === id)?.animation ?? [];

  it('adds, changes, reorders and removes tracks', () => {
    let deck = load();
    const added = addTrack(deck, 'head2', { kind: 'entrance' });
    expect(added.ok).toBe(true);
    deck = added.deck;
    expect(tracks(deck, 'head2')[0]).toMatchObject({ preset: 'fade', trigger: 'click' });
    deck = updateTrack(deck, 'head2', added.created[0] as string, { durationMs: 900 }).deck;
    expect(tracks(deck, 'head2')[0]?.durationMs).toBe(900);
    deck = moveTrack(deck, 'two', added.created[0] as string, 1).deck;
    expect(tracks(deck, 'chart')[0]?.order ?? 0).toBe(0);
    expect(tracks(deck, 'head2')[0]?.order).toBe(1);
    deck = removeTrack(deck, 'head2', added.created[0] as string).deck;
    expect(tracks(deck, 'head2')).toEqual([]);
  });

  it('shares timing within a group', () => {
    let deck = load();
    deck = updateTrack(deck, 'left', 'l-go', { group: 'g1' }).deck;
    deck = updateTrack(deck, 'right', 'r-in', { group: 'g1' }).deck;
    deck = updateTrack(deck, 'left', 'l-go', { durationMs: 1200 }).deck;
    expect(tracks(deck, 'right')[0]?.durationMs).toBe(1200);
  });

  it('refuses every way of changing the motion of a locked object', () => {
    const deck = updateObject(load(), 'left', { locks: ['motion'] }).deck;
    for (const result of [
      addTrack(deck, 'left', { kind: 'exit' }),
      updateTrack(deck, 'left', 'l-go', { durationMs: 1 }),
      removeTrack(deck, 'left', 'l-go'),
      moveTrack(deck, 'two', 'l-out', 0),
      moveTrack(deck, 'two', 'c-in', 3),
      choreographSlide(deck, 'two', [{ objects: ['chart', 'left'] }]),
    ]) {
      expect(result.ok).toBe(false);
      expect(result.deck).toBe(deck);
    }
  });

  it('builds one click per story beat, together or in sequence', () => {
    const made = choreographSlide(load(), 'two', [
      { objects: ['chart'], preset: 'wipe' },
      { objects: ['right', 'head2'], flow: 'sequence' },
    ]);
    expect(made.ok).toBe(true);
    expect(tracks(made.deck, 'right')).toMatchObject([{ preset: 'rise', trigger: 'click' }]);
    expect(tracks(made.deck, 'head2')).toMatchObject([{ preset: 'rise', trigger: 'after' }]);
    expect(choreographSlide(load(), 'two', [{ objects: ['chart'], preset: 'x" onload' }]).ok).toBe(
      false,
    );
  });

  it('runs the beats ahead of the exits and emphases their objects keep', () => {
    const made = choreographSlide(load(), 'two', [{ objects: ['left'] }, { objects: ['right'] }]);
    expect(made.ok).toBe(true);
    const running = ['left', 'right']
      .flatMap((id) => tracks(made.deck, id))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    expect(running.map((entry) => entry.kind)).toEqual([
      'entrance',
      'entrance',
      'emphasis',
      'exit',
    ]);
  });

  it('leaves the place of a locked object that is in no beat', () => {
    const deck = updateObject(load(), 'left', { locks: ['motion'] }).deck;
    const made = choreographSlide(deck, 'two', [{ objects: ['right'] }]);
    expect(made.ok).toBe(true);
    expect(tracks(made.deck, 'left')).toEqual(tracks(deck, 'left'));
    expect(tracks(made.deck, 'right')[0]?.order).toBeGreaterThan(3);
  });

  it('warns about a preset it does not know', () => {
    const bad = source.replace('preset: wipe', 'preset: explode');
    expect(validateDeck(bad).diagnostics.map((d) => d.details?.rule)).toContain(
      'deck/unknown-preset',
    );
  });
});
