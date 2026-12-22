import { describe, expect, it } from 'vitest';
import {
  applyLink,
  compositionEnd,
  compositionUpdate,
  copySelection,
  createEditState,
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
  setStyle,
  storeEdit,
  syncText,
} from '../../src/canvas/text/index.js';
import { createDesignSession, parseDesign } from '../../src/design/index.js';
import { keepsStyles } from '../../src/design/style-survival.js';

const bold = { fontWeight: 700 };
const URL = 'https://example.com/a';
const state = (text: string, runs: EditState['runs'] = [], styleLocked = false) =>
  createEditState({ text, runs }, { styleLocked });

/** The bold and linked parts of a value, as text ranges. */
const marked = (s: EditState) => ({
  bold: s.runs
    .filter((r) => r.textStyle.fontWeight === 700)
    .map((r) => s.text.slice(r.start, r.end)),
  link: s.runs.filter((r) => r.href !== undefined).map((r) => s.text.slice(r.start, r.end)),
});

/** What a host does with each call. */
type Store = (before: EditState, after: EditState) => EditState;
type Method = (s: EditState, value: string, store: Store) => EditState;

/** How a plain field reports each change. */
const viaSync: Method = (s, value, store) => {
  // The caret sits after the text the field now holds up to the unchanged tail.
  const tail = s.text.length - Math.max(s.anchor, s.focus);
  return store(s, syncText(s, value, value.length - tail));
};

/** Backspaces to the shared start, then types the rest. */
const viaKeys: Method = (s, value, store) => {
  const caret = s.focus;
  const tail = s.text.slice(Math.max(s.anchor, s.focus));
  const wanted = value.slice(0, value.length - tail.length);
  let next = s;
  if (s.anchor !== s.focus)
    return store(s, insertText(s, wanted.slice(Math.min(s.anchor, s.focus))));
  let shared = 0;
  while (shared < caret && shared < wanted.length && wanted[shared] === s.text[shared]) shared += 1;
  for (let i = caret; i > shared; i -= 1) next = store(next, deleteBackward(next));
  return store(next, insertText(next, wanted.slice(shared)));
};

/** Replaces the changed stretch in one call, as autocorrect does. */
const viaReplace: Method = (s, value, store) => {
  const [from, to] = [Math.min(s.anchor, s.focus), Math.max(s.anchor, s.focus)];
  if (from !== to)
    return store(s, insertText(s, value.slice(from, value.length - (s.text.length - to))));
  // What follows the caret stays, so the change ends there.
  const end = value.length - (s.text.length - from);
  let shared = 0;
  while (shared < Math.min(from, end) && value[shared] === s.text[shared]) shared += 1;
  return store(s, replaceText(s, shared, from, value.slice(shared, end)));
};

const methods: Array<[string, Method]> = [
  ['a field value', viaSync],
  ['backspace and retype', viaKeys],
  ['range replacement', viaReplace],
];

/** Every value in turn, stored in a design: all of them are one undo step. */
function burst(start: EditState, values: string[], method: Method): EditState {
  const locks = start.styleLocked ? { style: true } : undefined;
  const session = designWith(start.text, start.runs, locks);
  let s: EditState = { ...start, nodeId: 't' };
  for (const value of values) {
    s = method(s, value, storing(session));
    expect([s.text, s.refused, textOf(session)]).toEqual([value, undefined, value]);
  }
  expect(session.undoStack).toHaveLength(1);
  session.undo();
  expect(textOf(session)).toBe(start.text);
  return s;
}

describe.each(methods)('a burst typed as %s', (_, method) => {
  it('keeps the link of a selection that is deleted and retyped', () => {
    const linked = applyLink({ text: 'xem tại liệu', runs: [] }, 4, 12, URL);
    const s = burst(
      setSelection(state(linked.text, linked.runs), 4, 12),
      ['xem d', 'xem ', 'xem đ', 'xem đâ', 'xem đây'],
      method,
    );
    expect(marked(s).link).toEqual(['đây']);
  });

  it('keeps it when a vowel is taken back to add its tone', () => {
    const linked = applyLink({ text: 'xem tại liệu', runs: [] }, 4, 12, URL);
    const s = burst(
      setSelection(state(linked.text, linked.runs), 4, 12),
      ['xem c', 'xem ca', 'xem c', 'xem cá', 'xem cái'],
      method,
    );
    expect(marked(s).link).toEqual(['cái']);
  });

  it('keeps the chosen style while the word is retyped', () => {
    const s = burst(setStyle(state('xin '), bold), ['xin d', 'xin ', 'xin đ', 'xin đi'], method);
    expect(marked(s).bold).toEqual(['đi']);
  });

  it.each([false, true])('keeps the replaced style, style lock %s', (locked) => {
    const s = burst(
      setSelection(state('ab cd', [{ start: 3, end: 5, textStyle: bold }], locked), 3, 5),
      ['ab d', 'ab ', 'ab đ'],
      method,
    );
    expect(marked(s).bold).toEqual(['đ']);
  });

  it('is one undo step in a design', () => {
    const session = designWith('xin ', []);
    let s = editStateFor(session.document, 't') as EditState;
    const word = [
      't',
      'ti',
      'tie',
      'ti',
      'tiê',
      'tiên',
      'tiêng',
      'tiên',
      'tiê',
      'ti',
      'tiế',
      'tiến',
      'tiếng',
    ];
    for (const value of word) {
      s = method(s, `xin ${value}`, storing(session));
    }
    expect(textOf(session)).toBe('xin tiếng');
    expect(session.undoStack).toHaveLength(1);
    session.undo();
    expect(textOf(session)).toBe('xin ');
  });

  it('is accepted by a style lock of the design at every step', () => {
    const session = designWith('ab cd', [{ start: 0, end: 2, textStyle: bold }], { style: true });
    let s = setSelection(editStateFor(session.document, 't') as EditState, 0, 2);
    for (const value of ['d cd', ' cd', 'đ cd', 'đi cd']) {
      s = method(s, value, storing(session));
      expect(s.refused).toBeUndefined();
    }
    expect(textOf(session)).toBe('đi cd');
    expect(marked(s).bold).toEqual(['đi']);
    expect(session.undoStack).toHaveLength(1);
  });
});

describe.each([
  ['a field value', (s: EditState, kept: number) => syncText(s, s.text.slice(0, kept))],
  ['a range replacement', (s: EditState, kept: number) => replaceText(s, kept, s.text.length, '')],
] as Array<[string, (s: EditState, kept: number) => EditState]>)(
  'more than one character taken away through %s',
  (_, cut) => {
    it.each([
      ['a word', 'Hi. the launch moves to '.length],
      ['a line', 'Hi. the launch'.length],
      ['all that was typed', 'Hi. '.length],
      ['two characters', 'Hi. the launch moves to Frida'.length - 1],
    ])('is a step of its own: %s', (_, kept) => {
      const session = designWith('Hi. ', []);
      let s = editStateFor(session.document, 't') as EditState;
      for (const char of 'the launch moves to Friday') {
        s = send(session, s, syncText(s, s.text + char));
      }
      const full = s.text;
      s = send(session, s, cut(s, kept));
      expect(textOf(session)).toBe(full.slice(0, kept));
      session.undo();
      expect(textOf(session)).toBe(full);
      session.undo();
      expect(textOf(session)).toBe('Hi. ');
    });
  },
);

describe('a run of backspaces over typed text', () => {
  const sentence = 'Dear team, the launch moves to Friday.';

  const open = (session: Session) => editStateFor(session.document, 't') as EditState;
  const type = (session: Session, from: EditState, value: string) =>
    [...value].reduce((s, char) => send(session, s, insertText(s, char)), from);
  const back = (session: Session, from: EditState, times: number) => {
    let s = from;
    for (let i = 0; i < times; i += 1) s = send(session, s, deleteBackward(s));
    return s;
  };
  const undone = (session: Session) =>
    session.undoStack.map(() => {
      session.undo();
      return textOf(session);
    });

  it('can be undone once it has taken more than one word', () => {
    const session = designWith('', []);
    back(session, type(session, open(session), sentence), sentence.length);
    expect(textOf(session)).toBe('');
    session.undo();
    expect(textOf(session)).toBe(sentence);
  });

  it('can be undone when the field is left in the middle of a word', () => {
    const session = designWith('', []);
    const s = back(session, type(session, open(session), 'Friday'), 4);
    endBurst(s);
    expect(textOf(session)).toBe('Fr');
    session.undo();
    expect(textOf(session)).toBe('Friday');
  });

  it('joins the typing while it corrects the current word', () => {
    const session = designWith('', []);
    const s = back(session, type(session, open(session), 'to Fridya'), 2);
    type(session, s, 'ay');
    expect(textOf(session)).toBe('to Friday');
    expect(undone(session)).toEqual(['']);
  });

  it('keeps its own step when it goes back over the space just typed', () => {
    const session = designWith('', []);
    const s = back(session, type(session, open(session), 'teh '), 3);
    type(session, s, 'he ');
    expect(textOf(session)).toBe('the ');
    expect(undone(session)).toEqual(['t', 'teh ', '']);
  });
});

it('keeps link and style when a composed word is taken back and composed again', () => {
  const linked = applyLink({ text: 'xem tại liệu', runs: [] }, 4, 12, URL);
  const session = designWith(linked.text, linked.runs);
  let s = setSelection(editStateFor(session.document, 't') as EditState, 4, 12);
  s = send(session, s, compositionEnd(compositionUpdate(s, 'd'), 'd'));
  s = send(session, s, deleteBackward(s));
  s = send(session, s, compositionEnd(compositionUpdate(s, 'đây'), 'đây'));
  expect([textOf(session), marked(s).link]).toEqual(['xem đây', ['đây']]);
  expect(session.undoStack).toHaveLength(1);
  session.undo();
  expect(textOf(session)).toBe(linked.text);
});

it('corrects a word without giving it the style chosen for the next one', () => {
  const s = setStyle(insertText(state(''), 'teh '), bold);
  const corrected = replaceText(s, 0, 4, 'the ');
  expect(marked(corrected).bold).toEqual([]);
  expect(marked(insertText(corrected, 'x')).bold).toEqual(['x']);
});

it('stores a word left empty at once, and takes it back typed again', () => {
  const session = designWith('ab cd', [{ start: 0, end: 2, textStyle: bold }], { style: true });
  let s = setSelection(editStateFor(session.document, 't') as EditState, 0, 2);
  s = send(session, s, insertText(s, 'd'));
  s = send(session, s, deleteBackward(s));
  expect(textOf(session)).toBe(' cd');
  s = send(session, s, insertText(s, 'đ'));
  expect([textOf(session), marked(s).bold]).toEqual(['đ cd', ['đ']]);
  expect(session.undoStack).toHaveLength(1);
});

it('makes a run of backspaces its own step from the first one', () => {
  const session = designWith('ab ', []);
  let s = setSelection(editStateFor(session.document, 't') as EditState, 3);
  s = send(session, s, insertText(s, 'c'));
  s = send(session, s, deleteBackward(s));
  s = send(session, s, deleteBackward(s));
  expect([textOf(session), session.undoStack.length]).toEqual(['ab', 2]);
  session.undo();
  expect(textOf(session)).toBe('ab c');
  // A word deleted is a step of its own too.
  const word = insertText(state('ab '), 'cd');
  expect(gestureOf(deleteBackward(word, 'word'))).not.toBe(gestureOf(word));
});

it('leaves the state as it is when the selection does not move', () => {
  const linked = applyLink({ text: 'ab', runs: [] }, 0, 2, URL);
  const s = setStyle(insertText(setSelection(state(linked.text, linked.runs), 0, 2), 'c'), bold);
  expect(setSelection(s, s.anchor, s.focus)).toBe(s);
  expect(marked(insertText(setSelection(s, 1), 'd')).link.join('')).toBe('cd');
});

describe('a clipboard with no usable text', () => {
  const s = setSelection(state('abc'), 0, 2);
  it.each([{}, { 'text/plain': '' }, { 'application/x-ak-render-text+json': '{' }])(
    'changes nothing: %j',
    (data) => {
      expect(paste(s, data)).toBe(s);
    },
  );
});

describe('unknown run fields', () => {
  const runs = [
    { start: 0, end: 3, textStyle: bold, note: 'keep' },
  ] as unknown as EditState['runs'];

  it('survive typing, deleting and restyling', () => {
    let s = insertText(setSelection(state('abc def', runs), 1), 'x');
    expect(s.runs).toEqual([{ start: 0, end: 4, textStyle: bold, note: 'keep' }]);
    s = setStyle(setSelection(deleteBackward(s), 0, 1), { italic: true });
    expect(s.runs.map((r) => (r as { note?: string }).note)).toEqual(['keep', 'keep']);
    const locked = insertText(setSelection(state('abc def', runs, true), 1), 'x');
    expect(locked.refused).toBeUndefined();
  });

  it('are left out of a copy, which stays typed', () => {
    const data = copySelection(setSelection(state('abc def', runs), 0, 3));
    expect(data['application/x-ak-render-text+json']).not.toContain('note');
    expect(marked(paste(state(''), data)).bold).toEqual(['abc']);
  });
});

describe('a document that changes under a composition', () => {
  const rebase = (s: EditState, text: string) =>
    rebaseEditState(s, designWith(text, []).document) as EditState;

  it('keeps the preedit apart from the text it is typed into', () => {
    let s = compositionUpdate(setSelection({ ...state('abc def'), nodeId: 't' }, 3), 'xyz');
    s = rebase(s, 'abc def');
    expect(s.text).toBe('abcxyz def');
    expect(editCommand('t', s)).toBeUndefined();
    expect(compositionEnd(s, 'xyzw').text).toBe('abcxyzw def');
  });

  it('still replaces the selection it was composed over', () => {
    let s = compositionUpdate(setSelection({ ...state('abc def'), nodeId: 't' }, 4, 7), 'ghijk');
    s = rebase(s, 'abc def');
    expect(compositionEnd(s, 'ghijk').text).toBe('abc ghijk');
  });

  it('follows text added before it, and replaces nothing that changed', () => {
    const s = compositionUpdate(setSelection({ ...state('abc def'), nodeId: 't' }, 4, 7), 'gh');
    expect(compositionEnd(rebase(s, 'so: abc def'), 'gh').text).toBe('so: abc gh');
    expect(compositionEnd(rebase(s, 'abc dXf'), 'gh').text).toBe('abc ghdXf');
  });
});

function designWith(text: string, runs: EditState['runs'], locks?: Record<string, boolean>) {
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'bursts',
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
          text,
          ...(runs.length ? { runs } : {}),
          ...(locks ? { locks } : {}),
        },
      },
    }),
  );
  if (!parsed.ok) throw new Error('parse');
  return createDesignSession(parsed.document);
}

type Session = ReturnType<typeof designWith>;
const textOf = (session: Session) => (session.document.nodes.t as { text: string }).text;

/** What an editor does after every call. */
function send(session: Session, before: EditState, after: EditState): EditState {
  const next = storeEdit(session, before, after) as EditState;
  expect(next).toBe(after);
  return next;
}

const storing =
  (session: Session): Store =>
  (before, after) =>
    send(session, before, after);

// A seeded run of bursts with its own account of who owns each character.
describe('ownership of typed text', () => {
  interface Char {
    c: string;
    bold: boolean;
    link: string | undefined;
  }
  const runsOf = (chars: Char[]): EditState['runs'] =>
    chars.flatMap((x, i) =>
      x.bold || x.link
        ? [
            {
              start: i,
              end: i + 1,
              textStyle: x.bold ? bold : {},
              ...(x.link ? { href: x.link } : {}),
            },
          ]
        : [],
    );
  const read = (s: EditState): Char[] =>
    [...s.text].map((c, i) => {
      const run = s.runs.find((r) => r.start <= i && i < r.end);
      return { c, bold: run?.textStyle.fontWeight === 700, link: run?.href };
    });

  it('matches through delete-and-retype by every method', () => {
    let seed = 254;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const letters = 'abcde ';
    let refusals = 0;
    for (let round = 0; round < 1500; round += 1) {
      let at = 0;
      const chars: Char[] = [];
      while (at < 3 + random(10)) {
        const piece = {
          bold: random(2) === 0,
          link: random(3) === 0 ? `${URL}/${random(2)}` : undefined,
        };
        for (let n = 1 + random(4); n > 0; n -= 1, at += 1)
          chars.push({ c: letters[random(letters.length)] as string, ...piece });
      }
      const a = random(chars.length + 1);
      const b = random(3) === 0 ? random(chars.length + 1) : a;
      const [from, to] = a < b ? [a, b] : [b, a];
      const locked = random(3) === 0;
      let s = setSelection(state(chars.map((x) => x.c).join(''), runsOf(chars), locked), a, b);
      const source = chars[from < to || from === 0 ? from : from - 1];
      let isBold = source?.bold ?? false;
      if (from === to && !locked && random(3) === 0) {
        isBold = !isBold;
        s = setStyle(s, { fontWeight: isBold ? 700 : null });
      }
      // A link covers the new text when it held the whole selection, or the caret inside it.
      const [left, right] =
        from < to ? [chars[from], chars[to - 1]] : [chars[from - 1], chars[from]];
      const whole =
        left?.link !== undefined &&
        left.link === right?.link &&
        chars.slice(from, Math.max(from, to - 1)).every((x) => x.link === left.link);
      const link = whole ? left?.link : undefined;

      const before = chars.slice(0, from);
      const after = chars.slice(to);
      let word = '';
      const [name, method] = methods[random(methods.length)] as [string, Method];
      for (let step = 0; step < 2 + random(8); step += 1) {
        // Type a letter, or take back one or all of those typed here and type again.
        const kind = step === 0 ? 0 : random(4);
        const keep = kind === 1 ? Math.max(0, word.length - 1) : kind === 2 ? 0 : word.length;
        const next = kind === 1 || kind === 2 ? word.slice(0, keep) : word + letters[random(5)];
        if (next === word) continue;
        // Typed again without the delivery: a field or a range that loses more than
        // one character at once takes them away for good.
        const atOnce = name !== 'backspace and retype' && word.length - next.length > 1;
        const removal = kind === 1 || kind === 2;
        word = next;
        const was = s;
        let last = s;
        s = method(
          s,
          before.map((x) => x.c).join('') + word + after.map((x) => x.c).join(''),
          (prev, next) => {
            last = prev;
            return next;
          },
        );
        // A field that types its selection over again unchanged reports nothing,
        // so nothing after it can be told from an edit made without that typing.
        if (s === was && from < to) break;
        if (removal && atOnce) {
          expect([round, name, s.text]).toEqual([
            round,
            name,
            before.map((x) => x.c).join('') + word + after.map((x) => x.c).join(''),
          ]);
          if (s !== was) expect(gestureOf(s)).not.toBe(gestureOf(was));
          break;
        }
        const expected = [
          ...before,
          ...[...word].map((c) => ({ c, bold: isBold, link })),
          ...after,
        ];
        // The design's lock keeps what text it can, so it may read a typed letter
        // as one of the replaced ones restyled. The editor must answer as it does.
        if (s.refused === 'style-locked') {
          const next = { text: expected.map((x) => x.c).join(''), runs: runsOf(expected) };
          expect(keepsStyles(last, next)).toBe(false);
          expect(last.base !== undefined && keepsStyles(last.base, next)).toBe(false);
          refusals += 1;
          break;
        }
        expect([round, name, s.refused, read(s)]).toEqual([round, name, undefined, expected]);
      }
    }
    expect(refusals).toBeLessThan(40);
  });
});
