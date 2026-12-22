import { describe, expect, it } from 'vitest';
import {
  applyStyle,
  CLIPBOARD_TYPE,
  compositionEnd,
  compositionStart,
  compositionUpdate,
  copySelection,
  createEditState,
  deleteBackward,
  type EditState,
  editCommand,
  endBurst,
  fromInlineSpans,
  gestureOf,
  insertText,
  normalizeRuns,
  paste,
  pasteText,
  replaceText,
  setSelection,
  setStyle,
  syncText,
} from '../../src/canvas/text/index.js';
import { createDesignSession, parseDesign, serializeDesign } from '../../src/design/index.js';

const bold = { fontWeight: 700 };
const link = (start: number, end: number, href = '#a', textStyle = {}) => ({
  start,
  end,
  textStyle,
  href,
});
// "Đọc tài liệu nhé": the link covers "tài liệu".
const TEXT = 'Đọc tài liệu nhé';
const state = (runs: EditState['runs'] = [link(4, 12)]) => createEditState({ text: TEXT, runs });
const links = (s: { text: string; runs?: EditState['runs'] }) =>
  (s.runs ?? []).flatMap((r) => (r.href ? [[s.text.slice(r.start, r.end), r.href]] : []));
const at = (start: number, end = start) => setSelection(state(), start, end);
const type = (s: EditState, data: string) => [...data].reduce(insertText, s);
const compose = (s: EditState, steps: string[]) =>
  compositionEnd(steps.reduce(compositionUpdate, compositionStart(s)), steps.at(-1) ?? '');

describe('canvas text links', () => {
  it('keeps runs that only link and never joins different targets', () => {
    const runs = [link(0, 1), link(1, 2), link(2, 3, '#b'), { start: 3, end: 4, textStyle: {} }];
    expect(normalizeRuns('abcd', runs)).toEqual([link(0, 2), link(2, 3, '#b')]);
  });

  it('links text typed strictly inside a link and not at either edge', () => {
    expect(links(insertText(at(7), 'x'))).toEqual([['tàix liệu', '#a']]);
    expect(links(insertText(at(4), 'x'))).toEqual([['tài liệu', '#a']]);
    expect(links(insertText(at(12), 'x'))).toEqual([['tài liệu', '#a']]);
    expect(links(pasteText(at(7), 'ơ'))).toEqual([['tàiơ liệu', '#a']]);
    const between = createEditState({ text: 'ab', runs: [link(0, 1), link(1, 2, '#b')] });
    expect(links(insertText(setSelection(between, 1), 'x'))).toEqual([
      ['a', '#a'],
      ['b', '#b'],
    ]);
  });

  it('keeps a link over its replacement and drops it across an edge', () => {
    expect(links(insertText(at(8, 12), 'sản'))).toEqual([['tài sản', '#a']]);
    expect(links(replaceText(state(), 4, 7, 'Tài'))).toEqual([['Tài liệu', '#a']]);
    // Typing goes on replacing: the whole new label is linked, not its first letter.
    expect(links(type(at(4, 12), 'sổ tay'))).toEqual([['sổ tay', '#a']]);
    expect(links(type(setSelection(setSelection(type(at(4, 12), 'sổ'), 0), 6), '!'))).toEqual([
      ['sổ', '#a'],
    ]);
    const crossing = insertText(at(2, 7), 'x');
    expect([crossing.text, links(crossing)]).toEqual(['Đọx liệu nhé', [[' liệu', '#a']]]);
  });

  it('keeps links through input methods and a plain field', () => {
    expect(links(compose(at(7), ['o', 'ô', 'ộ']))).toEqual([['tàiộ liệu', '#a']]);
    expect(links(compose(at(12), ['ấ']))).toEqual([['tài liệu', '#a']]);
    const replaced = compose(at(4, 12), ['s', 'so', 'sổ']);
    expect(links(replaced)).toEqual([['sổ', '#a']]);
    expect(links(compose(replaced, [' tay']))).toEqual([['sổ tay', '#a']]);
    // The field reports only its new value; the selection says what was replaced.
    const field = syncText(at(4, 12), 'Đọc t nhé', 5);
    expect(links(field)).toEqual([['t', '#a']]);
    expect(links(syncText(field, 'Đọc tệ nhé', 6))).toEqual([['tệ', '#a']]);
    expect(links(syncText(at(4), 'Đọc xtài liệu nhé', 5))).toEqual([['tài liệu', '#a']]);
  });

  it('keeps links through styling, deleting and copying', () => {
    const styled = setStyle(at(0, 7), bold);
    expect(styled.runs).toEqual([
      { start: 0, end: 4, textStyle: bold },
      link(4, 7, '#a', bold),
      link(7, 12),
    ]);
    expect(links(deleteBackward(at(8)))).toEqual([['tàiliệu', '#a']]);
    const clip = copySelection(at(4, 7));
    expect(JSON.parse(clip[CLIPBOARD_TYPE]).runs).toEqual([link(0, 3)]);
    expect(links(paste(createEditState({ text: '' }), clip))).toEqual([['tài', '#a']]);
    // Pasted text without a link of its own takes the link it lands inside.
    const plain = copySelection(setSelection(createEditState({ text: 'ư' }), 0, 1));
    expect(links(paste(at(7), plain))).toEqual([['tàiư liệu', '#a']]);
    const other = copySelection(
      setSelection(createEditState({ text: 'ư', runs: [link(0, 1, '#b')] }), 0, 1),
    );
    expect(links(paste(at(7), other))).toEqual([
      ['tài', '#a'],
      ['ư', '#b'],
      [' liệu', '#a'],
    ]);
  });

  it('refuses unsafe links from typed spans and the clipboard', () => {
    const got = fromInlineSpans([
      { text: 'Đọc ', href: ' javascript:alert(1)' },
      { text: 'tài liệu', href: 'docs/a.html' },
    ]);
    expect(links(got)).toEqual([['tài liệu', 'docs/a.html']]);
    expect(got.droppedLinks).toEqual([{ start: 0, end: 4, href: ' javascript:alert(1)' }]);
    for (const href of ['javascript:alert(1)', 'data:text/html,x', '\\\\evil', 7]) {
      const data = {
        'text/plain': 'ab',
        [CLIPBOARD_TYPE]: JSON.stringify({
          version: 1,
          text: 'ab',
          runs: [{ start: 0, end: 2, textStyle: {}, href }],
        }),
      };
      const pasted = paste(createEditState({ text: '' }), data);
      expect([pasted.text, pasted.runs], String(href)).toEqual(['ab', []]);
    }
  });
});

const open = (locks: Record<string, true>, runs: unknown[] = [link(4, 12)]) => {
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'd',
      children: ['board'],
      nodes: {
        board: {
          id: 'board',
          type: 'artboard',
          x: 0,
          y: 0,
          width: 400,
          height: 300,
          children: ['t'],
        },
        t: { id: 't', type: 'text', x: 0, y: 0, width: 200, height: 100, text: TEXT, runs, locks },
      },
    }),
  );
  if (!parsed.ok) throw new Error('fixture');
  return createDesignSession(parsed.document);
};
const outcome = (session: ReturnType<typeof open>, s: EditState) => {
  const result = session.apply([editCommand('t', s) as never]);
  return result.ok ? 'ok' : result.code;
};

describe('canvas text links under locks', () => {
  it('a content lock covers link targets', () => {
    const relinked = { ...state(), runs: [link(4, 12, '#b')] };
    expect(outcome(open({ content: true }), relinked)).toBe('LOCKED');
    expect(outcome(open({ content: true }), { ...state(), runs: [] })).toBe('LOCKED');
    expect(outcome(open({ content: true }), setStyle(at(0, 7), bold))).toBe('ok');
    expect(outcome(open({ style: true }), relinked)).toBe('ok');
  });

  it('a style lock covers the rest of a run', () => {
    const session = open({ style: true });
    expect(outcome(session, { ...state(), runs: [link(4, 12, '#a', bold)] })).toBe('LOCKED');
    // Moving a link is not a restyle, so the editing state lets it through.
    const locked = createEditState({ text: TEXT, runs: [link(4, 12)] }, { styleLocked: true });
    const typed = insertText(setSelection(locked, 0), 'x');
    expect([typed.refused, outcome(session, typed)]).toEqual([undefined, 'ok']);
    const styled = createEditState(
      { text: TEXT, runs: [{ start: 4, end: 7, textStyle: bold }] },
      { styleLocked: true },
    );
    expect(insertText(setSelection(styled, 0), 'x').refused).toBeUndefined();
    expect(setStyle(setSelection(styled, 4, 7), { italic: true }).refused).toBe('style-locked');
  });
});

describe('canvas text editing against a model', () => {
  interface Unit {
    char: string;
    bold: boolean;
    href: string | undefined;
  }
  const units = (s: { text: string; runs?: EditState['runs'] }): Unit[] =>
    Array.from({ length: s.text.length }, (_, i) => {
      const run = s.runs?.find((r) => r.start <= i && i < r.end);
      return {
        char: s.text[i] as string,
        bold: run?.textStyle.fontWeight === 700,
        href: run?.href,
      };
    });
  const spliced = (list: Unit[], at: number, count: number, ...add: Unit[]) => [
    ...list.slice(0, at),
    ...add,
    ...list.slice(at + count),
  ];
  const LETTERS = ['a', ' ', 'đ', 'ệ', 'ư', 'ỗ'];

  it('keeps text, styles and links in step over seeded edits, saved and undone', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      let random = seed;
      const next = (n: number) => {
        random = (Math.imul(random, 1_103_515_245) + 12_345) >>> 0;
        return (random >>> 16) % n;
      };
      const runs = [link(4, 12), { start: 13, end: 16, textStyle: bold }];
      const session = open({}, runs);
      let s = createEditState({ id: 't', text: TEXT, runs }, { session: `m${seed}` });
      let model = units(s);
      const store = (now: EditState) => {
        const command = editCommand('t', now);
        if (command) expect(session.apply([command], { gesture: gestureOf(now) }).ok).toBe(true);
      };
      const start = model;
      /** What the typing burst has put in, with what its text looks like. */
      let burst:
        | { start: number; end: number; bold: boolean; href: string | undefined }
        | undefined;
      for (let step = 0; step < 30; step += 1) {
        const where = `seed ${seed} step ${step}`;
        const kind = next(6);
        if (kind === 0 || kind === 1) {
          const a = next(model.length + 1);
          const b = kind === 0 ? a : Math.min(model.length, a + next(6));
          const moved = a !== s.anchor || b !== s.focus;
          s = setSelection(s, a, b);
          if (moved) burst = undefined;
          continue;
        }
        const from = Math.min(s.anchor, s.focus);
        const to = Math.max(s.anchor, s.focus);
        const inside =
          from < to
            ? model.slice(from, to).every((u) => u.href === model[from]?.href)
              ? model[from]?.href
              : undefined
            : model[from - 1]?.href === model[from]?.href
              ? model[from]?.href
              : undefined;
        const typed = LETTERS[next(LETTERS.length)] as string;
        const bolded = model[from < to || from === 0 ? from : from - 1]?.bold === true;
        if (kind === 2 || kind === 3) {
          const same = from === to && burst?.end === from ? burst : undefined;
          const look = same ? { bold: same.bold, href: same.href } : { bold: bolded, href: inside };
          s = kind === 2 ? insertText(s, typed) : compose(s, [typed]);
          model = spliced(model, from, to - from, { char: typed, ...look });
          burst = { start: same?.start ?? from, end: from + 1, ...look };
        } else if (kind === 4) {
          if (from === to && from === 0) continue;
          s = deleteBackward(s);
          model = from < to ? spliced(model, from, to - from) : spliced(model, from - 1, 1);
          const takenBack = from === to && burst?.end === from && from > burst.start;
          burst = takenBack && burst ? { ...burst, end: from - 1 } : undefined;
        } else {
          if (from === to) continue;
          const on = !model.slice(from, to).every((u) => u.bold);
          s = setStyle(s, { fontWeight: on ? 700 : null });
          model = model.map((u, i) => (i >= from && i < to ? { ...u, bold: on } : u));
          burst = undefined;
        }
        expect(units(s), where).toEqual(model);
        expect(s.runs, where).toEqual(normalizeRuns(s.text, s.runs));
        store(s);
      }
      // What a take-back left unstored is stored as the field is left.
      s = endBurst(s);
      store(s);
      const saved = parseDesign(serializeDesign(session.document));
      if (!saved.ok) throw new Error('reopen');
      expect(units(saved.document.nodes.t as never)).toEqual(model);
      session.endGesture();
      while (session.undoStack.length > 0) session.undo();
      expect(units(session.document.nodes.t as never)).toEqual(start);
    }
  });

  it('applies a style over a link without moving it', () => {
    const value = { text: TEXT, runs: [link(4, 12)] };
    expect(links({ text: TEXT, runs: applyStyle(value, 0, 16, bold).runs })).toEqual([
      ['tài liệu', '#a'],
    ]);
  });
});
