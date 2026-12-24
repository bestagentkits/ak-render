/**
 * How much of a layer lies under paint of each strength, when the paint of
 * several layers is laid over one another. Strengths fall on the same steps of
 * one twentieth as the paint of one layer.
 */
import type { Rect } from '../render/painted.js';
import { FAINT, NOISE } from './pieces.js';

export const STEPS = 20;

export interface Coat {
  rect: Rect;
  /** Coats of one layer do not add up; those of different layers do. */
  layer: string;
  /** The most the paint covers, and half way between its most and least. */
  strength: number;
  mid: number;
}

/**
 * For each step `t` above 0, the area that lies under paint of step `t` or
 * more; at 0, the area under no paint that shows.
 */
export interface Levels {
  strength: number[];
  mid: number[];
}

/** One stack of paint: the strongest of each layer, laid over one another. */
class Stack {
  private readonly layers = new Map<string, number[]>();
  private opaque = 0;
  private clear = 0;
  private painted = 0;

  private put(alpha: number, sign: 1 | -1): void {
    if (alpha >= 1 - NOISE) this.opaque += sign;
    else this.clear += sign * Math.log(1 - alpha);
    this.painted += sign;
  }

  change(layer: string, alpha: number, add: boolean): void {
    let held = this.layers.get(layer);
    if (!held) {
      held = [];
      this.layers.set(layer, held);
    }
    const was = held.length > 0 ? Math.max(...held) : undefined;
    if (add) held.push(alpha);
    else held.splice(held.indexOf(alpha), 1);
    const is = held.length > 0 ? Math.max(...held) : undefined;
    if (was === is) return;
    if (was !== undefined) this.put(was, -1);
    if (is !== undefined) this.put(is, 1);
  }

  step(): number {
    if (this.painted === 0) return 0;
    const alpha = this.opaque > 0 ? 1 : 1 - Math.exp(this.clear);
    return alpha <= FAINT ? 0 : Math.min(STEPS, Math.ceil(alpha * STEPS - NOISE));
  }
}

type Kind = Coat | 'target' | 'hidden';
interface Edged {
  rect: Rect;
  kind: Kind;
}

/**
 * The levels over the parts of `targets` that nothing in `hidden` hides, or
 * `undefined` once more than `budget` rectangles have had to be looked at.
 */
export function levelsOver(
  coats: readonly Coat[],
  targets: readonly Rect[],
  hidden: readonly Rect[],
  budget: { left: number },
): Levels | undefined {
  const all: Edged[] = [
    ...targets.map((rect) => ({ rect, kind: 'target' as const })),
    ...hidden.map((rect) => ({ rect, kind: 'hidden' as const })),
    ...coats.map((coat) => ({ rect: coat.rect, kind: coat })),
  ];
  const left = Math.min(...targets.map((r) => r.x));
  const right = Math.max(...targets.map((r) => r.x + r.width));
  const inside = (x: number) => Math.min(right, Math.max(left, x));
  const xs = [...new Set(all.flatMap(({ rect }) => [inside(rect.x), inside(rect.x + rect.width)]))];
  xs.sort((a, b) => a - b);
  const waiting = [...all].sort((a, b) => a.rect.x - b.rect.x);
  let next = 0;
  let active: Edged[] = [];
  const strength = new Array<number>(STEPS + 1).fill(0);
  const mid = new Array<number>(STEPS + 1).fill(0);
  for (let at = 0; at + 1 < xs.length; at += 1) {
    const [from, to] = [xs[at] as number, xs[at + 1] as number];
    while (next < waiting.length && (waiting[next] as Edged).rect.x <= from)
      active.push(waiting[next++] as Edged);
    active = active.filter(({ rect }) => rect.x + rect.width >= to);
    budget.left -= active.length + 1;
    if (budget.left < 0) return undefined;
    const events = active.flatMap(({ rect, kind }) => [
      { y: rect.y, kind, add: true },
      { y: rect.y + rect.height, kind, add: false },
    ]);
    events.sort((a, b) => a.y - b.y || Number(b.add) - Number(a.add));
    const most = new Stack();
    const half = new Stack();
    let target = 0;
    let behind = 0;
    let y = 0;
    for (const event of events) {
      if (event.y > y && target > 0 && behind === 0) {
        const area = (to - from) * (event.y - y);
        strength[most.step()] = (strength[most.step()] as number) + area;
        mid[half.step()] = (mid[half.step()] as number) + area;
      }
      y = event.y;
      if (event.kind === 'target') target += event.add ? 1 : -1;
      else if (event.kind === 'hidden') behind += event.add ? 1 : -1;
      else {
        most.change(event.kind.layer, event.kind.strength, event.add);
        half.change(event.kind.layer, event.kind.mid, event.add);
      }
    }
  }
  for (const levels of [strength, mid])
    for (let step = STEPS - 1; step > 0; step -= 1)
      levels[step] = (levels[step] as number) + (levels[step + 1] as number);
  return { strength, mid };
}
