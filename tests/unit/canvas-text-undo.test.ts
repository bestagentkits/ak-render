import { describe, expect, it } from 'vitest';
import {
  compositionEnd,
  compositionStart,
  compositionUpdate,
  deleteBackward,
  type EditState,
  editStateFor,
  endBurst,
  gestureOf,
  insertText,
  paste,
  rebaseEditState,
  replaceText,
  setLink,
  setSelection,
  storeEdit,
  syncText,
} from '../../src/canvas/text/index.js';
import { createDesignSession, type DesignSession, parseDesign } from '../../src/design/index.js';
import type { TextRun } from '../../src/design/types.js';

const bold = { fontWeight: 700 };
const URL = 'https://example.com/a';

interface Layer {
  text: string;
  runs?: TextRun[];
  locks?: Record<string, boolean>;
}

function design(layers: Record<string, Layer>): DesignSession {
  const ids = Object.keys(layers);
  const nodes = Object.fromEntries(
    ids.map((id) => [id, { id, type: 'text', x: 0, y: 0, width: 300, height: 100, ...layers[id] }]),
  );
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'undo',
      children: ['board'],
      nodes: {
        board: {
          id: 'board',
          type: 'artboard',
          x: 0,
          y: 0,
          width: 400,
          height: 200,
          children: ids,
        },
        ...nodes,
      },
    }),
  );
  if (!parsed.ok) throw new Error('parse');
  return createDesignSession(parsed.document);
}

const layer = (session: DesignSession, id = 't') => {
  const node = session.document.nodes[id] as unknown as { text: string; runs?: TextRun[] };
  return { text: node.text, runs: node.runs ?? [] };
};
const textOf = (session: DesignSession, id = 't') => layer(session, id).text;
const open = (session: DesignSession) => editStateFor(session.document, 't') as EditState;

type Op = (s: EditState) => EditState;

/** A host: it stores what every call returns. */
function host(session: DesignSession) {
  const h = {
    s: open(session),
    do(op: Op): EditState {
      h.s = storeEdit(session, h.s, op(h.s)) as EditState;
      expect(h.s.refused).toBeUndefined();
      return h.s;
    },
    type(value: string) {
      for (const char of value) h.do((s) => insertText(s, char));
    },
    back(times: number) {
      for (let i = 0; i < times; i += 1) h.do((s) => deleteBackward(s));
    },
  };
  return h;
}

/** The layer after each undo, down to the start. */
const undone = (session: DesignSession) => {
  const seen: string[] = [];
  while (session.undoStack.length > 0) {
    session.undo();
    seen.push(textOf(session));
  }
  return seen;
};

const shared = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n += 1;
  return n;
};

/** How an input method turns the text before the caret from one value into the next. */
const delivery: Record<string, (h: ReturnType<typeof host>, value: string) => void> = {
  'a field value': (h, value) => h.do((s) => syncText(s, value)),
  'backspaces and typing': (h, value) => {
    const keep = shared(h.s.text, value);
    h.back(h.s.text.length - keep);
    if (value.length > keep) h.do((s) => insertText(s, value.slice(keep)));
  },
  'a range replacement': (h, value) => {
    const keep = shared(h.s.text, value);
    h.do((s) => replaceText(s, keep, s.text.length, value.slice(keep)));
  },
  'a composition per word': (h, value) => h.do((s) => compositionUpdate(s, value)),
};

// The values a field shows. Telex and VNI tone keys are consumed by the input
// method, so both show the same values.
const words: Record<string, string[]> = {
  'Telex: Việt': ['V', 'Vi', 'Vie', 'Viê', 'Viêt', 'Việt'],
  'Telex: đường': ['d', 'đ', 'đu', 'đư', 'đưo', 'đươ', 'đươn', 'đương', 'đường'],
  'VNI: người': ['n', 'ng', 'ngu', 'ngư', 'ngưo', 'ngươ', 'ngươi', 'người'],
  'VNI: nghiêng': ['n', 'ng', 'ngh', 'nghi', 'nghie', 'nghiê', 'nghiên', 'nghiêng'],
};

describe.each(Object.entries(delivery))('a word rewritten as %s', (name, deliver) => {
  it.each(Object.entries(words))('is one undo step: %s', (_, values) => {
    const session = design({ t: { text: '' } });
    const h = host(session);
    for (const value of values) deliver(h, value);
    const word = values[values.length - 1] as string;
    if (name === 'a composition per word') h.do((s) => compositionEnd(s, word));
    expect(textOf(session)).toBe(word);
    expect(session.undoStack).toHaveLength(1);
    expect(undone(session)).toEqual(['']);
  });
});

it('splits a word whose tone digit reaches the field and is taken back by Backspace', () => {
  const session = design({ t: { text: '' } });
  const h = host(session);
  h.type('tie6');
  h.back(2);
  h.type('ê');
  expect(textOf(session)).toBe('tiê');
  // The digit ends the run of letters, so nothing is folded and nothing is lost.
  expect(undone(session)).toEqual(['ti', 'tie6', '']);
});

describe('text erased by single Backspaces', () => {
  it.each([
    'Dear team, the launch moves to Friday.',
    'the launch moves to Friday',
    '我们星期五发布新版本',
    'わたしたちは金曜日に公開します',
    'เราจะเปิดตัวในวันศุกร์',
    'bestagentkits.best/pricing?plan=team',
  ])('comes back by undo after something else is typed: %s', (sentence) => {
    const session = design({ t: { text: '' } });
    const h = host(session);
    h.type(sentence);
    h.back([...new Intl.Segmenter().segment(sentence)].length);
    expect(textOf(session)).toBe('');
    h.type('X');
    expect(undone(session)).toEqual(['', sentence, '']);
  });

  it.each(['Friday', '金曜日', 'วันศุกร์'])('comes back when nothing follows: %s', (word) => {
    const session = design({ t: { text: '' } });
    const h = host(session);
    h.type(word);
    h.back([...new Intl.Segmenter().segment(word)].length);
    expect(undone(session)).toEqual([word, '']);
  });
});

describe('a Backspace run that something else follows', () => {
  const two = () => design({ t: { text: '' }, u: { text: 'other' } });
  const elsewhere = (session: DesignSession) =>
    session.apply([{ type: 'set', id: 'u', props: { text: 'changed' } }]);

  it.each([false, true])(
    'keeps the screen stored when another layer changes, typing on: %s',
    (more) => {
      const session = two();
      const h = host(session);
      h.type('Friday');
      h.back(3);
      elsewhere(session);
      h.s = rebaseEditState(h.s, session.document) as EditState;
      endBurst(h.s);
      expect(textOf(session)).toBe(h.s.text);
      expect(textOf(session)).toBe('Fri');
      if (more) {
        h.type('es');
        expect(textOf(session)).toBe('Fries');
      }
      while (session.undoStack.length > 0 && textOf(session) !== 'Friday') session.undo();
      expect(textOf(session)).toBe('Friday');
    },
  );

  it.each<[string, Op]>([
    ['a paste', (s) => paste(s, { 'text/plain': 'zz' })],
    ['a word delete', (s) => deleteBackward(s, 'word')],
    ['a link', (s) => setLink(setSelection(s, 0, 3), URL)],
  ])('is one undo from %s', (_, op) => {
    const session = two();
    const h = host(session);
    h.type('see Friday');
    h.back(2);
    const after = { text: h.s.text, runs: h.s.runs };
    h.do(op);
    session.undo();
    expect(layer(session)).toEqual(after);
  });
});

it('keeps a link while its text is retyped and the document changes elsewhere', () => {
  const session = design({
    t: { text: 'xem tại liệu', runs: [{ start: 4, end: 12, textStyle: {}, href: URL }] },
    u: { text: 'other' },
  });
  const h = host(session);
  h.do((s) => setSelection(s, 4, 12));
  h.do((s) => insertText(s, 'd'));
  h.back(1);
  h.type('đâ');
  session.apply([{ type: 'set', id: 'u', props: { text: 'changed' } }]);
  h.s = rebaseEditState(h.s, session.document) as EditState;
  h.type('y');
  expect(layer(session).runs).toEqual([{ start: 4, end: 7, textStyle: {}, href: URL }]);
});

describe('a style lock', () => {
  const locked = () =>
    design({
      t: { text: 'ab cd', runs: [{ start: 0, end: 2, textStyle: bold }], locks: { style: true } },
    });

  it('accepts a word rewritten through empty, as one step', () => {
    const session = locked();
    const h = host(session);
    h.do((s) => setSelection(s, 0, 2));
    h.type('d');
    h.back(1);
    h.type('đi');
    expect(textOf(session)).toBe('đi cd');
    expect(layer(session).runs).toEqual([{ start: 0, end: 2, textStyle: bold }]);
    expect(session.undoStack).toHaveLength(1);
  });

  it('does not let the same step style anything else', () => {
    const session = locked();
    const h = host(session);
    h.do((s) => setSelection(s, 0, 2));
    h.type('d');
    h.back(1);
    const runs = [{ start: 2, end: 3, textStyle: bold }];
    const command = { type: 'set' as const, id: 't', props: { text: ' cd', runs } };
    const result = session.apply([command], { gesture: gestureOf(h.s) });
    expect(result).toMatchObject({ ok: false, code: 'LOCKED' });
  });

  // What typing again may give back ends with the step. Outside the letters a
  // Backspace run can be rewritten in, the emptied style cannot be typed again.
  it.each([
    ['ab cd', 'xin cha'],
    ['中文 cd', '中'],
  ])('refuses visibly to restyle past the rewrite window: %s', (text, first) => {
    const span = text.indexOf(' ');
    const session = design({
      t: { text, runs: [{ start: 0, end: span, textStyle: bold }], locks: { style: true } },
    });
    const h = host(session);
    h.do((s) => setSelection(s, 0, span));
    h.type(first);
    h.back(first.length);
    const next = storeEdit(session, h.s, insertText(h.s, 'x')) as EditState;
    expect([next.refused, textOf(session)]).toEqual(['style-locked', ' cd']);
    session.undo();
    session.undo();
    expect(textOf(session)).toBe(text);
  });

  it.each<[string, Op]>([
    ['a key', (s) => insertText(s, 'x')],
    ['an input method that replaces at the caret', (s) => replaceText(s, s.focus, s.focus, 'x')],
  ])('takes the next letter after refusing one from %s', (_, op) => {
    const session = locked();
    const h = host(session);
    h.do((s) => setSelection(s, 0, 2));
    h.type('xin cha');
    h.back(7);
    const refused = storeEdit(session, h.s, op(h.s)) as EditState;
    expect(refused.refused).toBe('style-locked');
    const next = storeEdit(session, refused, insertText(refused, 'y')) as EditState;
    expect([next.refused, textOf(session)]).toEqual([undefined, 'y cd']);
  });

  it('refuses visibly when an outside change splits the step over the emptied span', () => {
    const session = locked();
    const h = host(session);
    h.do((s) => setSelection(s, 0, 2));
    h.type('d');
    h.back(1);
    session.apply([{ type: 'set', id: 'board', props: { x: 1 } }]);
    const next = storeEdit(session, h.s, insertText(h.s, 'đ')) as EditState;
    expect([next.refused, next.text, textOf(session)]).toEqual(['style-locked', ' cd', ' cd']);
  });
});

describe('a host that is behind the document', () => {
  it('stores nothing over an outside change of the layer and says so', () => {
    const session = design({ t: { text: 'ab' } });
    const before = open(session);
    session.apply([{ type: 'set', id: 't', props: { text: 'outside' } }]);
    const next = storeEdit(session, before, insertText(before, 'x')) as EditState;
    expect([next.refused, next.text, textOf(session)]).toEqual(['conflict', 'outside', 'outside']);
  });

  it('returns nothing when the layer is gone', () => {
    const session = design({ t: { text: 'ab' } });
    const before = open(session);
    session.apply([{ type: 'delete', id: 't' }]);
    expect(storeEdit(session, before, insertText(before, 'x'))).toBeUndefined();
  });
});

describe('a composition that the store refuses', () => {
  const put = (session: DesignSession, id: string, props: Record<string, unknown>) =>
    expect(session.apply([{ type: 'set', id, props }]).ok).toBe(true);

  /** The bold selection typed over, emptied, then another layer changes. */
  const locked = () => {
    const session = design({
      t: { text: 'ab cd', runs: [{ start: 0, end: 2, textStyle: bold }], locks: { style: true } },
      u: { text: 'other' },
    });
    const h = host(session);
    h.do((s) => setSelection(s, 0, 2));
    h.type('d');
    h.back(1);
    put(session, 'u', { text: 'changed' });
    h.s = rebaseEditState(h.s, session.document) as EditState;
    return { session, s: h.s, stored: ' cd', reason: 'style-locked' };
  };
  /** The layer changes and the input method ends before the host reads it. */
  const conflicting = () => {
    const session = design({ t: { text: 'ab' } });
    return { session, s: open(session), stored: 'zz', reason: 'conflict' };
  };

  const refusedEnd = (make: typeof locked) => {
    const { session, s, stored, reason } = make();
    const composing = storeEdit(session, s, compositionUpdate(compositionStart(s), 'đ'));
    if (reason === 'conflict') put(session, 't', { text: stored });
    const before = composing as EditState;
    const after = storeEdit(session, before, compositionEnd(before, 'đ')) as EditState;
    expect([after.refused, after.composition, after.text]).toEqual([reason, undefined, stored]);
    expect(textOf(session)).toBe(stored);
    return { session, s: after };
  };

  describe.each([
    ['by a style lock', locked],
    ['by a conflict', conflicting],
  ])('%s', (_, make) => {
    it.each<[string, Op]>([
      ['typing', (s) => insertText(s, 'x')],
      ['a field value', (s) => syncText(s, `${s.text}!`)],
      ['a paste', (s) => paste(s, { 'text/plain': 'q' })],
      ['a Backspace', (s) => deleteBackward(s)],
      ['a new composition', (s) => compositionEnd(compositionUpdate(s, 'đi'), 'đi')],
    ])('takes %s afterwards', (_, op) => {
      const { session, s } = refusedEnd(make);
      const end = setSelection(s, s.text.length);
      // A caret already at the end keeps the state as the refusal left it.
      const start = s.anchor === s.text.length ? s : end;
      const next = storeEdit(session, start, op(start)) as EditState;
      expect([next.refused, next.composition]).toEqual([undefined, undefined]);
      expect(textOf(session)).toBe(next.text);
      expect(next.text).not.toBe(s.text);
    });

    it('takes typing where the caret was left', () => {
      const { session, s } = refusedEnd(make);
      const next = storeEdit(session, s, insertText(s, 'x')) as EditState;
      expect([next.refused, textOf(session)]).toEqual([undefined, next.text]);
      expect(next.text).not.toBe(s.text);
    });
  });

  it('stays open while the input method still composes', () => {
    const session = design({ t: { text: 'ab' } });
    const s = storeEdit(session, open(session), compositionUpdate(open(session), 'c')) as EditState;
    put(session, 't', { text: 'zz' });
    const next = storeEdit(session, s, compositionUpdate(s, 'cd')) as EditState;
    expect([next.refused, next.composition !== undefined]).toEqual(['conflict', true]);
    const done = storeEdit(session, next, compositionEnd(next, 'cd')) as EditState;
    expect([done.composition, textOf(session)]).toEqual([undefined, done.text]);
  });
});

describe('a refusal by the editor', () => {
  it('leaves typing open at the same caret', () => {
    const session = design({
      t: { text: 'ab cd', runs: [{ start: 0, end: 2, textStyle: bold }], locks: { style: true } },
    });
    const h = host(session);
    h.do((s) => setSelection(s, 0, 2));
    h.type('xin cha');
    h.back(7);
    const refused = storeEdit(session, h.s, insertText(h.s, 'x')) as EditState;
    expect(refused.refused).toBe('style-locked');
    const next = storeEdit(session, refused, insertText(refused, 'x')) as EditState;
    expect([next.refused, textOf(session)]).toEqual([undefined, 'x cd']);
  });
});
