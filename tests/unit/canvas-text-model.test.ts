import { describe, expect, it } from 'vitest';
import {
  compositionEnd,
  compositionStart,
  compositionUpdate,
  deleteBackward,
  type EditState,
  editCommand,
  editStateFor,
  endBurst,
  gestureOf,
  insertText,
  paste,
  rebaseEditState,
  replaceText,
  setSelection,
  storeEdit,
  syncText,
} from '../../src/canvas/text/index.js';
import { applyChanges } from '../../src/design/commands/index.js';
import { createDesignSession, type DesignSession, parseDesign } from '../../src/design/index.js';
import type { DesignDocument, TextRun } from '../../src/design/types.js';

const URL = 'https://example.com/';
const LETTERS = 'abcde ';

/** One character with what it carries: the account kept beside the editor. */
interface Char {
  c: string;
  bold: boolean;
  link: string | undefined;
}
/** What typing goes on with while it rewrites the same word. */
interface Memory {
  start: number;
  end: number;
  bold: boolean;
  link: string | undefined;
}

function generator(seed: number) {
  let value = seed;
  return (n: number) => {
    value = (value * 48271) % 2147483647;
    return value % n;
  };
}
type Random = ReturnType<typeof generator>;

const word = (random: Random, n: number) =>
  Array.from({ length: n }, () => LETTERS[random(5)]).join('');

function start(random: Random, locked: boolean) {
  const chars = () => {
    const out: Char[] = [];
    for (let n = random(4); n > 0; n -= 1) {
      const piece = {
        bold: random(2) === 0,
        link: random(3) === 0 ? `${URL}${random(2)}` : undefined,
      };
      for (const c of `${word(random, 1 + random(4))} `) out.push({ c, ...piece });
    }
    return out;
  };
  const node = (id: string, lock: boolean) => {
    const list = chars();
    return {
      id,
      type: 'text',
      x: 0,
      y: 0,
      width: 300,
      height: 100,
      text: list.map((x) => x.c).join(''),
      ...(list.some((x) => x.bold || x.link)
        ? {
            runs: list.flatMap((x, i) =>
              x.bold || x.link
                ? [
                    {
                      start: i,
                      end: i + 1,
                      textStyle: x.bold ? { fontWeight: 700 } : {},
                      ...(x.link ? { href: x.link } : {}),
                    },
                  ]
                : [],
            ),
          }
        : {}),
      ...(lock ? { locks: { style: true } } : {}),
    };
  };
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'model',
      children: ['board'],
      nodes: {
        board: {
          id: 'board',
          type: 'artboard',
          x: 0,
          y: 0,
          width: 400,
          height: 200,
          children: ['t', 'u'],
        },
        t: node('t', locked),
        u: node('u', false),
      },
    }),
  );
  if (!parsed.ok) throw new Error('parse');
  return createDesignSession(parsed.document);
}

interface Layer {
  text: string;
  runs?: TextRun[];
}
const layerOf = (doc: DesignDocument, id = 't') => doc.nodes[id] as unknown as Layer;
const read = ({ text, runs = [] }: Layer): Char[] =>
  [...text].map((c, i) => {
    const run = runs.find((r) => r.start <= i && i < r.end);
    return { c, bold: run?.textStyle.fontWeight === 700, link: run?.href };
  });

/** The text of the layer at every point undo can reach, the current one first. */
function reachable(session: DesignSession): string[] {
  let doc = session.document;
  const seen = [layerOf(doc).text];
  for (const entry of [...session.undoStack].reverse()) {
    doc = applyChanges(doc, entry.changes, 'before');
    seen.push(layerOf(doc).text);
  }
  return seen;
}

/** A Backspace run in progress: what was there, and the steps before it. */
interface Run {
  text: string;
  entries: number;
  /** The run directly follows typing that is still the top step. */
  fresh: boolean;
}

const COUNTS = { splits: 0, folds: 0, refusals: 0, kept: 0, rounds: 0, lostCompositions: 0 };

function round(seed: number) {
  const random = generator(seed);
  const locked = random(2) === 0;
  const session = start(random, locked);
  const initial = session.document;
  let s = editStateFor(session.document, 't') as EditState;
  let chars = read(layerOf(session.document));
  let memory: Memory | undefined;
  let run: Run | undefined;
  /** The last operation typed here, and its step is on top. */
  let typing = false;
  /** An outside change since the Backspaces of the current run. */
  let interrupted = false;
  const trace: string[] = [];
  const at = (label: string) => `seed ${seed}: ${trace.join(', ')}: ${label}`;

  const reopen = () => {
    s = editStateFor(session.document, 't') as EditState;
    chars = read(layerOf(session.document));
    memory = undefined;
    typing = false;
  };
  const sync = () => {
    const same =
      JSON.stringify(read(layerOf(session.document))) === JSON.stringify(read(s as Layer));
    s = rebaseEditState(s, session.document) as EditState;
    if (!same) {
      memory = undefined;
      chars = read(layerOf(session.document));
    }
    typing = false;
  };

  /**
   * A change the editor did not make. One that leaves this layer as it was does
   * not end a Backspace run, but may split its undo step.
   */
  const outside = (change: () => void) => {
    const document = JSON.stringify(session.document);
    const mine = JSON.stringify(layerOf(session.document));
    change();
    if (JSON.stringify(session.document) !== document) {
      if (JSON.stringify(layerOf(session.document)) !== mine) settle();
      else if (run) interrupted = true;
    }
    sync();
  };

  /** Stores one editing call, checking the editor's refusal against the session's. */
  const store = (after: EditState): boolean => {
    if (after.refused) {
      // What the editor would have sent without its lock check.
      expect(after.refused, at('refusal')).toBe('style-locked');
      COUNTS.refusals += 1;
      s = { ...after, refused: undefined };
      memory = undefined;
      typing = false;
      return false;
    }
    const next = storeEdit(session, s, after) as EditState;
    if (next.refused) {
      // Only an outside change between the Backspaces and the retype does this.
      expect([next.refused, interrupted], at('session')).toEqual(['style-locked', true]);
      COUNTS.splits += 1;
      s = next;
      memory = undefined;
      typing = false;
      return false;
    }
    s = next;
    return true;
  };

  /** The account of one call that puts `data` in place of `[from, to)`. */
  const typed = (from: number, to: number, data: string) => {
    const continues = memory && to === memory.end && from >= memory.start;
    const source = chars[from < to || from === 0 ? from : from - 1];
    const [left, right] = from < to ? [chars[from], chars[to - 1]] : [chars[from - 1], chars[from]];
    const inside =
      left?.link !== undefined &&
      left.link === right?.link &&
      chars.slice(from, Math.max(from, to - 1)).every((x) => x.link === left.link);
    const look = continues
      ? (memory as Memory)
      : { bold: source?.bold ?? false, link: inside ? left?.link : undefined };
    const added = [...data].map((c) => ({ c, bold: look.bold, link: look.link }));
    const next = [...chars.slice(0, from), ...added, ...chars.slice(to)];
    return {
      next,
      memory: {
        start: continues ? (memory as Memory).start : from,
        end: from + data.length,
        bold: look.bold,
        link: look.link,
      },
    };
  };

  /** A refused editor call is judged by the session as well. */
  const refusedAlike = (op: (state: EditState) => EditState) => {
    const after = op(s);
    if (after.refused !== 'style-locked') return;
    const free = op({ ...s, styleLocked: false });
    const command = editCommand('t', free);
    if (!command) return;
    const result = session.preview([command], {
      gesture: gestureOf(free),
      ...(free.joins === undefined ? {} : { joins: gestureOf(free, free.joins) }),
    });
    expect(result.ok, at('the session would take what the editor refuses')).toBe(false);
  };

  const call = (op: (state: EditState) => EditState, from: number, to: number, data: string) => {
    const account = typed(from, to, data);
    refusedAlike(op);
    if (!store(op(s))) return false;
    chars = account.next;
    memory = account.memory;
    return true;
  };

  /**
   * Typing just stored a step. One that came to nothing, as a selection typed
   * over with what it held, leaves no step to fold into.
   */
  const fresh = () => typing && session.undoStack.at(-1)?.gesture === gestureOf(s);

  const backspace = (times: number) => {
    const [from, end] = [Math.min(s.anchor, s.focus), Math.max(s.anchor, s.focus)];
    if (from !== end) {
      settle();
      if (!store(deleteBackward(s))) return;
      chars = [...chars.slice(0, from), ...chars.slice(end)];
      memory = undefined;
      typing = false;
      return;
    }
    for (let i = 0; i < times && s.focus > 0; i += 1) {
      const to = s.focus;
      run ??= { text: s.text, entries: session.undoStack.length, fresh: fresh() };
      const takes = memory && memory.end === to && to - 1 >= memory.start;
      if (!store(deleteBackward(s))) return;
      chars = [...chars.slice(0, to - 1), ...chars.slice(to)];
      memory = takes ? { ...(memory as Memory), end: to - 1 } : undefined;
    }
    typing = false;
  };

  /** Ends a Backspace run; `resumed` is what typing in place brought back. */
  const settle = (resumed?: { from: number; before: number }) => {
    if (!run) return false;
    const erased = resumed ? run.text.slice(resumed.from, resumed.before) : '';
    const window = resumed !== undefined && /^[a-z]{0,8}$/.test(erased);
    if (window && run.fresh && !interrupted) {
      expect(session.undoStack.length, at('a fold adds no step')).toBeLessThanOrEqual(run.entries);
      COUNTS.folds += 1;
    }
    if (!window) {
      expect(reachable(session), at('the text before the run is kept')).toContain(run.text);
      COUNTS.kept += 1;
    }
    run = undefined;
    interrupted = false;
    return window;
  };

  /** Typing at the caret, plain or composed. */
  const type = (data: string, composed: boolean) => {
    const [from, to] = [Math.min(s.anchor, s.focus), Math.max(s.anchor, s.focus)];
    // Typing in place right where the run ended; anything else leaves the run behind.
    const inPlace = run && from === to && memory?.end === to;
    const before = run ? run.text.length - (chars.length - to) : 0;
    const ok = call(
      (state) =>
        composed ? compositionEnd(compositionUpdate(state, data), data) : insertText(state, data),
      from,
      to,
      data,
    );
    if (!ok) {
      run = undefined;
      return;
    }
    const rewrote = settle(inPlace ? { from, before } : undefined);
    // Typing again too far back is a step of its own, which starts here.
    if (inPlace && !rewrote && memory) memory = { ...memory, start: from };
    typing = true;
  };

  /** Whether the editor and the session both take one more letter here. */
  const takes = (after: EditState) => {
    const command = editCommand('t', after);
    if (after.refused || !command) return false;
    const joins = after.joins === undefined ? {} : { joins: gestureOf(after, after.joins) };
    return session.preview([command], { gesture: gestureOf(after), ...joins }).ok;
  };

  /**
   * No refusal leaves the editor stuck: a plain letter goes in, at the latest
   * right after the one refusal of a retype that the style lock does not allow.
   */
  const stillTakesTyping = (refusedNow: boolean) => {
    if (s.anchor !== s.focus) return;
    const after = insertText(s, 'a');
    if (takes(after)) return;
    expect(refusedNow, at('refused again right after a refusal')).toBe(false);
    const next = after.refused ? after : (storeEdit(session, s, after) as EditState);
    expect(takes(insertText(next, 'a')), at('typing stays refused')).toBe(true);
  };

  /** A composition that other changes arrive in the middle of. */
  const composeAcross = () => {
    settle();
    const data = word(random, 1 + random(3));
    const composing = compositionUpdate(compositionStart(s), data);
    s = storeEdit(session, s, composing) as EditState;
    for (let n = random(3); n >= 0; n -= 1) {
      const change = random(6);
      if (change === 0) session.apply([{ type: 'set', id: 'u', props: { text: word(random, 3) } }]);
      else if (change === 1)
        session.apply([{ type: 'set', id: 't', props: { text: word(random, 3), runs: null } }], {
          allowLockChanges: true,
        });
      else if (change === 2) session.undo();
      else if (change === 3) session.redo();
      else if (change === 4)
        session.apply([{ type: 'set', id: 't', props: { hidden: random(2) === 0 } }]);
      // A host may also deliver the next event before it has read the change.
      if (random(2) === 0) s = rebaseEditState(s, session.document) as EditState;
    }
    const end = random(4) === 0 ? '' : data;
    s = storeEdit(session, s, compositionEnd(s, end)) as EditState;
    expect(s.composition, at('no composition outlives its end')).toBeUndefined();
    const lost = s.refused !== undefined;
    if (lost) COUNTS.lostCompositions += 1;
    s = rebaseEditState({ ...s, refused: undefined }, session.document) as EditState;
    // The account below starts afresh. A refusal has to do that by itself.
    if (!lost) s = endBurst(s);
    chars = read(layerOf(session.document));
    memory = undefined;
    typing = false;
  };

  const operations: Array<[string, number, () => void]> = [
    ['compose across changes', 3, composeAcross],
    [
      'type',
      8,
      () => type(word(random, 1) === 'a' && random(3) === 0 ? ' ' : word(random, 1), false),
    ],
    ['compose', 2, () => type(word(random, 1 + random(3)), true)],
    ['backspace', 7, () => backspace(1 + random(random(4) === 0 ? 12 : 3))],
    [
      'rewrite',
      5,
      () => {
        const length = memory && s.focus === memory.end ? memory.end - memory.start : 0;
        if (length === 0 || s.anchor !== s.focus) return;
        const k = 1 + random(Math.min(3, length));
        const data = word(random, k + random(2));
        const [from, to] = [s.focus - k, s.focus];
        const method = random(3);
        // A field names the smallest change. An insertion before the end of the
        // word is typing somewhere else, not the word typed again.
        const replaced = s.text.slice(from, to);
        let head = 0;
        while (head < k && data[head] === replaced[head]) head += 1;
        let tail = 0;
        while (tail < k - head && data[data.length - 1 - tail] === replaced[k - 1 - tail])
          tail += 1;
        if (method === 1 && head + tail === k && tail > 0) return;
        if (method === 0) {
          backspace(k);
          type(data, false);
          return;
        }
        const value = s.text.slice(0, from) + data + s.text.slice(to);
        const op = (state: EditState) =>
          method === 1
            ? syncText(state, value, from + data.length)
            : replaceText(state, from, to, data);
        // A field reports the smallest change, which may keep part of the word.
        if (op(s).text === s.text) return;
        settle();
        const entries = session.undoStack.length;
        const onTop = fresh();
        if (!call(op, from, to, data)) return;
        if (onTop && /^[a-z]*$/.test(run?.text ?? s.text.slice(from, to))) {
          expect(session.undoStack.length, at('a rewrite adds no step')).toBeLessThanOrEqual(
            entries,
          );
        }
        typing = true;
      },
    ],
    [
      'word delete',
      1,
      () => {
        const next = deleteBackward(s, 'word');
        const [from, to] = [next.focus, s.focus];
        if (s.anchor !== s.focus || next.text === s.text) return;
        settle();
        if (!store(next)) return;
        chars = [...chars.slice(0, from), ...chars.slice(to)];
        memory = undefined;
        typing = false;
      },
    ],
    [
      'paste',
      1,
      () => {
        settle();
        const data = word(random, 1 + random(4));
        const [from, to] = [Math.min(s.anchor, s.focus), Math.max(s.anchor, s.focus)];
        // Pasted text takes the look of where it lands, not of what was typed.
        memory = undefined;
        const account = typed(from, to, data);
        const op = (state: EditState) => paste(state, { 'text/plain': data });
        refusedAlike(op);
        if (!store(op(s))) return;
        chars = account.next;
        memory = undefined;
        typing = false;
      },
    ],
    [
      'select',
      2,
      () => {
        const a = random(s.text.length + 1);
        const b = random(3) === 0 ? random(s.text.length + 1) : a;
        if (a === s.anchor && b === s.focus) return;
        settle();
        s = setSelection(s, a, b);
        memory = undefined;
        typing = false;
      },
    ],
    [
      'endBurst',
      1,
      () => {
        settle();
        const before = JSON.stringify(session.document);
        s = endBurst(s);
        expect(JSON.stringify(session.document), at('endBurst stores nothing')).toBe(before);
        memory = undefined;
        typing = false;
      },
    ],
    [
      'other layer',
      1,
      () => {
        const mine = JSON.stringify(layerOf(session.document));
        outside(() => {
          session.apply([{ type: 'set', id: 'u', props: { text: word(random, 3) } }]);
        });
        expect(JSON.stringify(layerOf(session.document)), at('another layer')).toBe(mine);
      },
    ],
    [
      'same layer',
      1,
      () => {
        const props = { text: word(random, 1 + random(5)), runs: null };
        outside(() => {
          session.apply([{ type: 'set', id: 't', props }], { allowLockChanges: true });
        });
      },
    ],
    ['undo', 1, () => outside(() => void session.undo())],
    ['redo', 1, () => outside(() => void session.redo())],
    [
      'crash',
      1,
      () => {
        settle();
        reopen();
      },
    ],
  ];
  const total = operations.reduce((n, [, weight]) => n + weight, 0);

  s = setSelection(s, s.text.length);
  for (let step = 0; step < 40; step += 1) {
    let pick = random(total);
    const [name, , act] = operations.find(([, weight]) => {
      pick -= weight;
      return pick < 0;
    }) as (typeof operations)[number];
    trace.push(name);
    const before = COUNTS.refusals + COUNTS.splits + COUNTS.lostCompositions;
    act();
    const refusedNow = COUNTS.refusals + COUNTS.splits + COUNTS.lostCompositions > before;
    const stored = layerOf(session.document);
    expect([s.text, s.runs], at('the screen is stored')).toEqual([stored.text, stored.runs ?? []]);
    expect(read(stored), at('each character keeps its own look')).toEqual(chars);
    let doc = session.document;
    for (const entry of [...session.undoStack].reverse())
      doc = applyChanges(doc, entry.changes, 'before');
    expect(doc, at('undo reaches the start')).toEqual(initial);
    for (const entry of session.undoStack) doc = applyChanges(doc, entry.changes, 'after');
    expect(doc, at('redo reaches the end')).toEqual(session.document);
    stillTakesTyping(refusedNow);
  }
  settle();

  // Undoing everything returns the start, redoing everything the end.
  while (session.redoStack.length > 0) session.redo();
  const end = session.document;
  while (session.undoStack.length > 0) session.undo();
  expect(session.document, at('undo all')).toEqual(initial);
  while (session.redoStack.length > 0) session.redo();
  expect(session.document, at('redo all')).toEqual(end);
  COUNTS.rounds += 1;
}

describe('a long run of editing beside other changes', () => {
  it('stores what is on screen, keeps what is erased and refuses as the session does', () => {
    for (let seed = 1; seed <= 1500; seed += 1) round(seed * 7919);
    expect(COUNTS.rounds).toBe(1500);
    expect(COUNTS.lostCompositions).toBeGreaterThan(100);
    expect(COUNTS.folds).toBeGreaterThan(100);
    expect(COUNTS.kept).toBeGreaterThan(100);
    expect(COUNTS.refusals).toBeGreaterThan(0);
    // The one case where the session refuses what the editor took.
    expect(COUNTS.splits).toBeLessThan(60);
  }, 120_000);
});
