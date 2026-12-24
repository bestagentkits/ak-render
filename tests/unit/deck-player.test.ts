import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';
import { DECK_RUNTIME } from '../../src/deck/html/runtime.js';

/** Only the DOM surface the player touches, so its API is testable without a browser. */
class Node {
  attributes = new Map<string, string>();
  classes = new Set<string>();
  children: Node[] = [];
  reveals: Node[] = [];
  listeners = new Map<string, ((event: unknown) => void)[]>();
  hidden = false;
  textContent = '';
  value: unknown = '';
  clientWidth = 1280;
  style = { setProperty: () => {} };
  classList = {
    add: (...names: string[]) => {
      for (const n of names) this.classes.add(n);
    },
    remove: (...names: string[]) => {
      for (const n of names) this.classes.delete(n);
    },
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, on: boolean) =>
      on ? this.classes.add(name) : this.classes.delete(name),
  };
  get firstElementChild(): Node {
    this.children[0] ??= new Node();
    return this.children[0];
  }
  get lastElementChild(): Node {
    this.children[1] ??= new Node();
    return this.children[1];
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  querySelectorAll(): Node[] {
    return this.reveals;
  }
  parts = new Map<string, Node>();
  querySelector(selector: string): Node {
    const found = this.parts.get(selector) ?? new Node();
    this.parts.set(selector, found);
    return found;
  }
  addEventListener(name: string, listener: (event: unknown) => void): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  matches(): boolean {
    return false;
  }
  contains(): boolean {
    return false;
  }
  getBoundingClientRect(): { top: number } {
    return { top: 0 };
  }
  focus(): void {}
  blur(): void {}
  scrollIntoView(): void {}
  fire(name: string, event: object): void {
    for (const listener of this.listeners.get(name) ?? []) listener(event);
  }
}

interface State {
  slideId: string;
  index: number;
  step: number;
  steps: number;
  count: number;
}
interface Player {
  state(): State;
  goTo(slideId?: string, step?: number | 'final'): boolean;
  next(): boolean;
  previous(): boolean;
  on(name: 'change', listener: (state: State) => void): () => void;
  freeze(target?: { slideId?: string; step?: number | 'final' }): State | null;
  ready: Promise<State>;
}

function boot(steps: Record<string, number>, saved: string | null = null, hash = '') {
  const slides = Object.entries(steps).map(([id, count]) => {
    const slide = new Node();
    slide.setAttribute('data-ak-slide', id);
    Object.assign(slide, { id: `s-${id}` });
    slide.setAttribute('data-steps', String(count));
    slide.reveals = Array.from({ length: count }, (_, i) => {
      const el = new Node();
      el.setAttribute('data-step', String(i + 1));
      return el;
    });
    return slide;
  });
  const root = new Node();
  const page = new Node();
  const stored = new Map<string, string>(saved === null ? [] : [['ak-deck:null', saved]]);
  const window: { akDeck?: Player } & Record<string, unknown> = {
    addEventListener: () => {},
    scrollTo: () => {},
    matchMedia: () => ({ matches: false }),
    getSelection: () => '',
  };
  const document = Object.assign(page, {
    documentElement: root,
    querySelectorAll: () => slides,
    images: [],
    activeElement: null,
  });
  const address = { hash };
  // The compiled markup starts these hidden.
  for (const selector of ['.ak-veil', '[data-ak-panel="jump"]', '[data-ak-panel="help"]']) {
    page.querySelector(selector).hidden = true;
  }
  const timers = new Map<number, () => void>();
  let issued = 0;
  runInContext(
    DECK_RUNTIME,
    createContext({
      window,
      document,
      location: address,
      history: {
        replaceState: (_state: unknown, _title: string, url: string) => {
          address.hash = url;
        },
      },
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: (tick: () => void) => {
        issued += 1;
        timers.set(issued, tick);
        return issued;
      },
      clearInterval: (id: number) => timers.delete(id),
    }),
  );
  const player = window.akDeck as Player;
  const key = (name: string) =>
    page.fire('keydown', { key: name, target: {}, preventDefault: () => {} });
  return { player, slides, root, stored, key, address, timers };
}

describe('deck player API', () => {
  it('walks reveal steps before slides and reports each change once', () => {
    const { player, slides } = boot({ intro: 0, points: 2, end: 0 });
    const seen: string[] = [];
    const stop = player.on('change', (s) => seen.push(`${s.slideId}:${s.step}`));
    expect(player.state()).toEqual({ slideId: 'intro', index: 0, step: 0, steps: 0, count: 3 });
    expect(player.previous()).toBe(false);
    player.next();
    player.next();
    expect(slides[1]?.getAttribute('data-ak-step')).toBe('1');
    expect(slides[1]?.reveals.map((el) => el.classes.has('is-pending'))).toEqual([false, true]);
    player.next();
    player.next();
    expect(player.next()).toBe(false);
    player.previous();
    expect(seen).toEqual(['points:0', 'points:1', 'points:2', 'end:0', 'points:2']);
    stop();
    player.next();
    expect(seen).toHaveLength(5);
  });

  it('goes to a slide by id, clamps the step and refuses an unknown id', () => {
    const { player } = boot({ intro: 0, points: 2 });
    expect(player.goTo('points', 'final')).toBe(true);
    expect(player.state().step).toBe(2);
    expect(player.goTo('points', 99)).toBe(true);
    expect(player.state().step).toBe(2);
    expect(player.goTo('intro')).toBe(true);
    expect(player.goTo('missing', 0)).toBe(false);
    expect(player.state().slideId).toBe('intro');
  });

  it('rejects unknown events', () => {
    const { player } = boot({ intro: 0 });
    expect(() => player.on('resize' as 'change', () => {})).toThrow(/expects "change"/);
  });

  it('freezes on a final state, ignores input and keeps the saved position', () => {
    const { player, root, stored, key } = boot({ intro: 0, points: 2 });
    const position = stored.get('ak-deck:null');
    expect(player.freeze({ slideId: 'points' })).toMatchObject({ slideId: 'points', step: 2 });
    expect(root.classes.has('ak-frozen')).toBe(true);
    key('ArrowLeft');
    expect(player.state().step).toBe(2);
    expect(stored.get('ak-deck:null')).toBe(position);
    expect(player.freeze({ slideId: 'intro' })).toMatchObject({ slideId: 'intro' });
    expect(player.freeze({ slideId: 'missing' })).toBeNull();
  });

  it('resumes a saved position and resolves ready with it', async () => {
    const { player } = boot({ intro: 0, points: 2 }, JSON.stringify({ i: 1, s: 1 }));
    await expect(player.ready).resolves.toMatchObject({ slideId: 'points', step: 1 });
  });

  it('resumes a step on the first slide', () => {
    const { player } = boot({ intro: 3, points: 0 }, JSON.stringify({ i: 0, s: 2 }));
    expect(player.state()).toMatchObject({ slideId: 'intro', step: 2 });
  });

  it('writes the address, and reloading it returns to the same step', () => {
    const first = boot({ intro: 0, points: 2, end: 0 }, null, '#s-intro');
    first.player.goTo('points', 1);
    expect(first.address.hash).toBe('#s-points');
    const saved = first.stored.get('ak-deck:null') ?? null;
    const again = boot({ intro: 0, points: 2, end: 0 }, saved, first.address.hash);
    expect(again.player.state()).toMatchObject({ slideId: 'points', step: 1 });
  });

  it('lets a link to another slide win over the saved position', () => {
    const { player } = boot({ intro: 0, points: 2, end: 0 }, '{"i":1,"s":2}', '#s-end');
    expect(player.state()).toMatchObject({ slideId: 'end', step: 0 });
  });

  it.each([
    ['{"i":1.5,"s":1.5}', 'points', 1],
    ['{"i":"x","s":"x"}', 'intro', 0],
    ['{"i":-2,"s":-1}', 'intro', 0],
    ['{"i":99,"s":1}', 'intro', 0],
    ['not json', 'intro', 0],
  ])('reads a damaged saved position %s', (saved, slideId, step) => {
    const { player } = boot({ intro: 0, points: 2 }, saved);
    expect(player.state()).toMatchObject({ slideId, step });
  });

  it('keeps steps whole whatever a caller passes', () => {
    const { player } = boot({ intro: 0, points: 2 });
    player.goTo('points', 1.7);
    expect(player.state().step).toBe(1);
    player.goTo('points', 'x' as unknown as number);
    expect(player.state().step).toBe(0);
  });

  it('restarts the autoplay clock after a move by hand, not after its own', () => {
    const { player, key, timers } = boot({ intro: 0, points: 0, end: 0 });
    key('a');
    const [first] = timers.keys();
    key('ArrowRight');
    const [second] = timers.keys();
    expect(timers.size).toBe(1);
    expect(second).not.toBe(first);
    timers.get(second as number)?.();
    expect(player.state().slideId).toBe('end');
    expect([...timers.keys()]).toEqual([second]);
  });

  it('is addressed by slide id in the compiled markup', () => {
    const source = readFileSync('fixtures/decks/keynote-en.yaml', 'utf8');
    const { html } = compileDeck(source);
    expect(html).toMatch(/<section [^>]*data-ak-slide="[^"]+" data-ak-step="\d+"/);
  });
});
