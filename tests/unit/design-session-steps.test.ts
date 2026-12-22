import { describe, expect, it } from 'vitest';
import { applyChanges, type Command } from '../../src/design/commands/index.js';
import { lockChanges, lockViolations } from '../../src/design/commands/locks.js';
import { createDesignSession, type DesignSession, parseDesign } from '../../src/design/index.js';
import type { DesignDocument, TextRun } from '../../src/design/types.js';

// A batch that continues an undo step may be judged against where the step
// began. Whatever passes that way must be allowed in one batch from there.

function generator(seed: number) {
  let value = seed;
  return (n: number) => {
    value = (value * 48271) % 2147483647;
    return value % n;
  };
}
type Random = ReturnType<typeof generator>;

const pick = <T>(random: Random, items: T[]) => items[random(items.length)] as T;

function props(random: Random): Record<string, unknown> {
  const text = pick(random, ['', 'ab cd', 'a cd', ' cd', 'đ cd', 'ab', 'cd ab', 'AB cd']);
  const runs: TextRun[] = [];
  let at = 0;
  while (at < text.length) {
    const end = at + 1 + random(text.length - at);
    if (random(2))
      runs.push({ start: at, end, textStyle: { fontWeight: pick(random, [700, 300]) } });
    at = end;
  }
  return pick<Record<string, unknown>>(random, [
    { text, runs: runs.length ? runs : null },
    { text, runs: runs.length ? runs : null },
    { x: random(3) },
    { textStyle: { fontSize: pick(random, [12, 20]) } },
    { name: pick(random, ['one', 'two']) },
  ]);
}

function design(random: Random) {
  const locks = pick(random, [{ style: true }, { content: true }, { geometry: true }]);
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'locks',
      children: ['board'],
      nodes: {
        board: {
          id: 'board',
          type: 'artboard',
          x: 0,
          y: 0,
          width: 400,
          height: 200,
          children: ['t'],
        },
        t: {
          id: 't',
          type: 'text',
          x: 0,
          y: 0,
          width: 300,
          height: 100,
          text: 'ab cd',
          runs: [{ start: 0, end: 2, textStyle: { fontWeight: 700 } }],
          locks,
        },
      },
    }),
  );
  if (!parsed.ok) throw new Error('parse');
  return createDesignSession(parsed.document);
}

const violations = (from: DesignDocument, to: DesignDocument) => [
  ...lockChanges(from, to),
  ...lockViolations(from, to),
];

describe('locks across the batches of an undo step', () => {
  it('accepts nothing that one batch from the start of the step could not do', () => {
    let widened = 0;
    for (let seed = 1; seed <= 3000; seed += 1) {
      const random = generator(seed * 7919);
      const session = design(random);
      for (let step = 0; step < 14; step += 1) {
        const before = session.document;
        const gesture = pick(random, ['a', 'b']);
        const joins = random(2) ? pick(random, ['a', 'b']) : undefined;
        const command: Command = { type: 'set', id: 't', props: props(random) };
        const alone = createDesignSession(before).apply([command]);
        // Where the step this batch may continue began.
        const starts = [before];
        let start = before;
        for (const entry of [...session.undoStack].reverse().slice(0, 2)) {
          start = applyChanges(start, entry.changes, 'before');
          starts.push(start);
        }
        const result = session.apply([command], { gesture, ...(joins ? { joins } : {}) });
        if (!result.ok) {
          expect(session.document).toBe(before);
          continue;
        }
        if (alone.ok) continue;
        widened += 1;
        expect([
          seed,
          step,
          starts.slice(1).some((s) => !violations(s, session.document).length),
        ]).toEqual([seed, step, true]);
      }
    }
    // The path under test was taken.
    expect(widened).toBeGreaterThan(20);
  }, 60_000);
});

function twoLayers() {
  const node = { type: 'text', x: 0, y: 0, width: 300, height: 100, text: '' };
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'folds',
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
        t: { id: 't', ...node },
        u: { id: 'u', ...node },
      },
    }),
  );
  if (!parsed.ok) throw new Error('parse');
  return createDesignSession(parsed.document);
}

const textOf = (session: DesignSession) => (session.document.nodes.t as { text: string }).text;

/** The layer after each undo, down to the start. */
const undone = (session: DesignSession) => {
  const seen: string[] = [];
  while (session.undoStack.length > 0) {
    session.undo();
    seen.push(textOf(session));
  }
  return seen;
};

describe('a session folding steps', () => {
  const put = (session: DesignSession, text: string, gesture: string, joins?: string, id = 't') => {
    const options = { gesture, ...(joins === undefined ? {} : { joins }) };
    expect(session.apply([{ type: 'set', id, props: { text } }], options).ok).toBe(true);
  };
  it('makes one step of the one below, the open one and the batch', () => {
    const session = twoLayers();
    put(session, 'ab', 'a');
    put(session, 'a', 'b');
    put(session, 'ac', 'b', 'a');
    expect(session.undoStack.map((e) => e.gesture)).toEqual(['b']);
    put(session, 'acd', 'b');
    expect(undone(session)).toEqual(['']);
    session.redo();
    expect(textOf(session)).toBe('acd');
  });

  it('drops a fold that nets to nothing and restores the redo it displaced', () => {
    const session = twoLayers();
    put(session, 'kept', 'x');
    session.undo();
    put(session, 'ab', 'a');
    put(session, 'a', 'b');
    put(session, '', 'b', 'a');
    expect(session.undoStack).toHaveLength(0);
    session.redo();
    expect(textOf(session)).toBe('kept');
  });

  it('does not fold past another step', () => {
    const session = twoLayers();
    put(session, 'ab', 'a');
    put(session, 'other', 'c', undefined, 'u');
    put(session, 'a', 'b');
    put(session, 'ac', 'b', 'a');
    expect(session.undoStack.map((e) => e.gesture)).toEqual(['a', 'c', 'b']);
    expect(undone(session)).toEqual(['ab', 'ab', '']);
  });

  it('does not fold into an undone step', () => {
    const session = twoLayers();
    put(session, 'ab', 'a');
    put(session, 'a', 'b');
    session.undo();
    put(session, 'abc', 'b', 'a');
    expect(session.undoStack.map((e) => e.gesture)).toEqual(['a', 'b']);
  });
});
