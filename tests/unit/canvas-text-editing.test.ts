import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyStyle,
  CLIPBOARD_TYPE,
  caretAt,
  compositionEnd,
  compositionStart,
  compositionUpdate,
  copySelection,
  createEditState,
  createFontRegistry,
  deleteBackward,
  deleteForward,
  type EditState,
  editCommand,
  editStateFor,
  fromInlineSpans,
  gestureOf,
  graphemeBoundaries,
  insertText,
  layoutText,
  moveCaret,
  offsetAtPoint,
  paste,
  rebaseEditState,
  replaceText,
  selectionRects,
  setSelection,
  setStyle,
  syncText,
  wordBoundary,
  wordRangeAt,
} from '../../src/canvas/text/index.js';
import { createDesignSession, parseDesign, serializeDesign } from '../../src/design/index.js';

interface Sequence {
  name: string;
  method: string;
  keys: string;
  steps: string[];
  commit: string;
}
const sequences = JSON.parse(
  readFileSync(new URL('../../fixtures/canvas/text/ime.json', import.meta.url), 'utf8'),
) as Sequence[];
const bold = { fontWeight: 700 };
const run = (start: number, end: number) => ({ start, end, textStyle: bold });
const state = (text: string, runs: EditState['runs'] = []) => createEditState({ text, runs });

const compose = (start: EditState, steps: string[]) => {
  let s = compositionStart(start);
  for (const step of steps) {
    s = compositionUpdate(s, step);
    expect(editCommand('t', s)).toBeUndefined();
  }
  return compositionEnd(s, steps.at(-1) ?? '');
};

describe('canvas text editing', () => {
  it.each(sequences)('composes $name with $method ($keys)', ({ steps, commit }) => {
    for (const form of ['NFC', 'NFD'] as const) {
      const s = compose(
        setSelection(state('a  b'), 2),
        steps.map((x) => x.normalize(form)),
      );
      expect(s.text).toBe(`a ${commit.normalize(form)} b`);
      expect(s.focus).toBe(2 + commit.normalize(form).length);
      expect(s.composition).toBeUndefined();
    }
  });

  it('keeps one undo step for a sentence typed through an input method', () => {
    let s = state('');
    s = compose(s, ['t', 'ti', 'tiếng']);
    const first = gestureOf(s);
    s = insertText(s, ' ');
    s = compose(s, ['V', 'Việt']);
    expect(gestureOf(s)).toBe(first);
    expect(s.text).toBe('tiếng Việt');
    expect(gestureOf(setSelection(s, 0))).toBe(first);
    expect(gestureOf(insertText(setSelection(s, 0), 'x'))).not.toBe(first);
  });

  it('composes over a selection with the style of what it replaces, and can cancel', () => {
    const start = setSelection(
      state('xin chao bạn', [{ start: 4, end: 8, textStyle: bold }]),
      4,
      8,
    );
    const done = compose(start, ['c', 'chà', 'chào']);
    expect(done.text).toBe('xin chào bạn');
    expect(done.runs).toEqual([{ start: 4, end: 8, textStyle: bold }]);
    const cancelled = compositionEnd(compositionUpdate(compositionStart(start), 'ch'), '');
    expect(cancelled.text).toBe(start.text);
    expect(cancelled.runs).toEqual(start.runs);
  });

  it('ignores keys while composing', () => {
    const s = compositionUpdate(compositionStart(state('a')), 'o');
    expect(insertText(s, 'x')).toBe(s);
    expect(deleteBackward(s)).toBe(s);
    expect(setStyle(s, bold)).toBe(s);
  });

  it('follows a method that deletes and retypes instead of composing', () => {
    let s = state('');
    for (const value of ['t', 'ti', 'tie', 'ti', 'tiê', 'tiên', 'tiêng', 'ti', 'tiếng'])
      s = syncText(s, value);
    expect(s.text).toBe('tiếng');
    expect(s.focus).toBe(5);
  });

  it('places a repeated letter where the caret says', () => {
    const s = syncText(state('aa', [{ start: 0, end: 1, textStyle: bold }]), 'aaa', 1);
    expect(s.runs).toEqual([{ start: 0, end: 2, textStyle: bold }]);
    expect(s.focus).toBe(1);
  });

  it('deletes and moves by grapheme cluster, composed or not', () => {
    for (const unit of ['ệ'.normalize('NFD'), 'ệ', '👨‍👩‍👧‍👦', '🇻🇳', '👩🏽‍💻', '\r\n']) {
      const s = state(`a${unit}b`);
      expect(deleteBackward(setSelection(s, 1 + unit.length)).text).toBe('ab');
      expect(deleteForward(setSelection(s, 1)).text).toBe('ab');
      const bounds = graphemeBoundaries(s.text);
      const layout = layoutText({ text: s.text }, {}, createFontRegistry());
      expect(moveCaret(layout, bounds, { offset: 1 }, 'right').offset).toBe(1 + unit.length);
      expect(moveCaret(layout, bounds, { offset: 1 + unit.length }, 'left').offset).toBe(1);
    }
  });

  it('snaps a selection out of the middle of a character', () => {
    const s = setSelection(state('e\u0301e\u0301'), 1, 3);
    expect([s.anchor, s.focus]).toEqual([0, 4]);
  });

  it('deletes by word', () => {
    expect(deleteBackward(state('xin chào bạn  '), 'word').text).toBe('xin chào ');
    expect(deleteForward(setSelection(state('xin chào'), 0), 'word').text).toBe(' chào');
  });

  it('splits and merges runs as styles change', () => {
    let s = setStyle(setSelection(state('Việt Nam ơi'), 5, 8), bold);
    expect(s.runs).toEqual([{ start: 5, end: 8, textStyle: bold }]);
    s = setStyle(setSelection(s, 0, 5), bold);
    expect(s.runs).toEqual([{ start: 0, end: 8, textStyle: bold }]);
    s = setStyle(setSelection(s, 2, 4), { fontWeight: null, italic: true });
    expect(s.runs.map((r) => [r.start, r.end])).toEqual([
      [0, 2],
      [2, 4],
      [4, 8],
    ]);
    s = deleteBackward(setSelection(s, 2, 4));
    expect(s.runs).toEqual([{ start: 0, end: 6, textStyle: bold }]);
  });

  it('types with a pending style', () => {
    let s = setStyle(state('a'), bold);
    s = insertText(s, 'b');
    expect(s.runs).toEqual([{ start: 1, end: 2, textStyle: bold }]);
  });

  it('copies typed runs and pastes them, or plain text when they are not ours', () => {
    const from = setSelection(state('xin chào', [{ start: 4, end: 8, textStyle: bold }]), 4, 8);
    const data = copySelection(from);
    expect(data['text/plain']).toBe('chào');
    expect(paste(state('> '), data).runs).toEqual([{ start: 2, end: 6, textStyle: bold }]);
    for (const payload of [
      '{',
      'null',
      JSON.stringify({ version: 1, text: 'chào', runs: [{ start: 0, end: 99, textStyle: {} }] }),
      JSON.stringify({
        version: 1,
        text: 'chào',
        runs: [{ start: 0, end: 4, textStyle: { css: 'x' } }],
      }),
      JSON.stringify({ version: 1, text: 'other', runs: [] }),
    ]) {
      const s = paste(state(''), { 'text/plain': 'chào', [CLIPBOARD_TYPE]: payload });
      expect([s.text, s.runs]).toEqual(['chào', []]);
    }
    expect(paste(state(''), { 'text/plain': '<b>a</b>' }).text).toBe('<b>a</b>');
  });

  it('refuses a paste past the design limits and keeps the text', () => {
    const s = paste(state('a'), { 'text/plain': 'x'.repeat(100_000) });
    expect([s.refused, s.text]).toEqual(['too-long', 'a']);
  });

  it('drops a composition that would pass the length limit', () => {
    const s = compose(state('x'.repeat(99_999)), ['ab']);
    expect([s.refused, s.text.length, s.composition]).toEqual(['too-long', 99_999, undefined]);
    const selected = setSelection(state('x'.repeat(99_999)), 0, 3);
    const kept = compose(selected, ['abcde']);
    expect([kept.text === selected.text, kept.anchor, kept.focus]).toEqual([true, 0, 3]);
  });

  it('reads typed marks and links', () => {
    const got = fromInlineSpans([
      { text: 'Đọc ', marks: ['strong', 'em'] },
      { text: 'tài liệu', href: 'docs/a.html', marks: ['code'] },
    ]);
    expect(got.text).toBe('Đọc tài liệu');
    expect(got.runs).toEqual([
      { start: 0, end: 4, textStyle: { fontWeight: 700, italic: true } },
      { start: 4, end: 12, textStyle: { fontFamily: 'AK JetBrains Mono' }, href: 'docs/a.html' },
    ]);
    expect(got.droppedLinks).toEqual([]);
    expect(applyStyle(got, 0, 12, { italic: null }).runs).toHaveLength(2);
  });

  it('gives caret, hit and selection geometry across lines', () => {
    const text = 'một hai ba\nbốn';
    const layout = layoutText({ text }, { width: 70 }, createFontRegistry());
    expect(layout.lines.map((l) => l.breakKind)).toEqual(['wrap', 'hard', 'end']);
    const wrap = layout.lines[0]?.end as number;
    expect(caretAt(layout, wrap, 'upstream').line).toBe(0);
    expect(caretAt(layout, wrap).line).toBe(1);
    expect(offsetAtPoint(layout, 999, 0)).toEqual({ offset: wrap, affinity: 'upstream' });
    expect(offsetAtPoint(layout, -5, 999).offset).toBe(text.length - 3);
    const rects = selectionRects(layout, 1, text.length - 1);
    expect(rects).toHaveLength(3);
    expect(rects.every((r) => r.width > 0)).toBe(true);
    const bounds = graphemeBoundaries(text);
    const down = moveCaret(layout, bounds, { offset: 2 }, 'down');
    expect(moveCaret(layout, bounds, down, 'up').offset).toBe(2);
    expect(moveCaret(layout, bounds, { offset: 1 }, 'line-end')).toEqual({
      offset: wrap,
      affinity: 'upstream',
    });
  });

  it('undoes one typing burst as one step and lays out the same after save and reopen', () => {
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
          t: { id: 't', type: 'text', x: 0, y: 0, width: 140, height: 100, text: 'Chào' },
        },
      }),
    );
    if (!parsed.ok) throw new Error('fixture');
    const session = createDesignSession(parsed.document);
    let s = state('Chào');
    for (const data of [' ', 'b', 'ạ', 'n'.normalize('NFD'), ' ơ'.normalize('NFD')]) {
      s = insertText(s, data);
      const command = editCommand('t', s);
      if (!command) throw new Error('composing');
      expect(session.apply([command], { gesture: gestureOf(s) }).ok).toBe(true);
    }
    session.endGesture();
    s = setStyle(setSelection(s, 0, 4), bold);
    session.apply([editCommand('t', s) as never], { gesture: gestureOf(s) });
    const saved = serializeDesign(session.document);
    const reopened = parseDesign(saved);
    if (!reopened.ok) throw new Error('reopen');
    const lay = (doc: typeof parsed.document) =>
      layoutText(doc.nodes.t as never, { width: 140 }, createFontRegistry());
    expect((reopened.document.nodes.t as { text: string }).text).toBe(s.text);
    expect(lay(reopened.document)).toEqual(lay(session.document));
    session.endGesture();
    session.undo();
    expect((session.document.nodes.t as { runs?: unknown }).runs).toBeUndefined();
    session.undo();
    expect((session.document.nodes.t as { text: string }).text).toBe('Chào');
  });
});

const documentOf = (text: string, extra: Record<string, unknown> = {}) => {
  const node = { type: 'text', x: 0, y: 0, width: 200, height: 100 };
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
          children: ['t', 'u'],
        },
        t: { id: 't', ...node, text, ...extra },
        u: { id: 'u', ...node, text },
      },
    }),
  );
  if (!parsed.ok) throw new Error('fixture');
  return createDesignSession(parsed.document);
};
const textOf = (session: ReturnType<typeof documentOf>, id = 't') =>
  session.document.nodes[id] as unknown as { text: string; runs?: EditState['runs'] };
const send = (session: ReturnType<typeof documentOf>, id: string, s: EditState) =>
  session.apply([editCommand(id, s) as never], { gesture: gestureOf(s) });

describe('canvas text editing against a design session', () => {
  it('keeps the undo steps of two layers and of a reopened one apart', () => {
    const session = documentOf('a');
    for (const id of ['t', 'u', 't'])
      send(session, id, insertText(createEditState(textOf(session, id) as never), 'x'));
    expect(session.undoStack).toHaveLength(3);
    const first = createEditState({ id: 't', text: 'a' }, { session: 's1' });
    expect(gestureOf(insertText(first, 'x'))).toBe('text-t-s1-1');
  });

  it('refuses a composition that passes the run limit', () => {
    const runs = Array.from({ length: 2000 }, (_, i) => ({
      start: i,
      end: i + 1,
      textStyle: { fontSize: 10 + (i % 2) },
    }));
    const start = setStyle(setSelection(state('a'.repeat(2000), runs), 1000), bold);
    const done = compose(start, ['\u1ed9']);
    expect([done.refused, done.text.length, done.runs.length]).toEqual([
      'too-many-runs',
      2000,
      2000,
    ]);
  });

  it('gives a plain field the pending style and the undo grouping of typing', () => {
    const pending = setStyle(state('a'), bold);
    expect(syncText(pending, 'ab').runs).toEqual(insertText(pending, 'b').runs);
    const typed = insertText(state(''), 'ab');
    expect(syncText(typed, 'ab\n').burst).toBe(typed.burst + 1);
    const selected = setSelection(typed, 0, 2);
    expect(syncText({ ...selected, lastKind: 'type' }, 'c').burst).toBe(typed.burst + 1);
  });

  it('rebuilds a state from the document after a revision conflict', () => {
    const session = documentOf('abc');
    const s = setSelection(createEditState(textOf(session) as never), 3);
    const baseHash = session.hash;
    session.apply([{ type: 'set', id: 't', props: { text: 'x' } }]);
    const typed = insertText(s, 'd');
    const refused = session.apply([editCommand('t', typed) as never], { baseHash });
    expect(refused.ok ? '' : refused.code).toBe('REVISION_CONFLICT');
    const fresh = rebaseEditState(typed, session.document) as EditState;
    expect([fresh.text, fresh.anchor, fresh.focus]).toEqual(['x', 1, 1]);
    expect(gestureOf(insertText(fresh, 'd'))).not.toBe(gestureOf(typed));
  });

  it('pastes thousands of typed runs without stalling', () => {
    const text = 'a'.repeat(2000);
    const runs = Array.from({ length: 2000 }, (_, i) => ({
      start: i,
      end: i + 1,
      textStyle: { fontSize: 10 + (i % 2) },
    }));
    const data = copySelection(setSelection(state(text, runs), 0, 2000));
    const started = performance.now();
    const s = paste(state(''), data);
    expect(performance.now() - started).toBeLessThan(500);
    expect(s.runs).toEqual(runs);
  });

  it('moves and selects by the same words that word delete removes', () => {
    const text = 'Ti\u1ebfng Vi\u1ec7t\nr\u1ea5t hay';
    expect(wordBoundary(text, 0, 1)).toBe(5);
    expect(wordBoundary(text, text.length, -1)).toBe(text.length - 3);
    expect(wordBoundary(text, 11, -1)).toBe(6);
    expect(wordRangeAt(text, 7)).toEqual([6, 10]);
    expect(wordRangeAt(text, 10)).toEqual([10, 11]);
    const layout = layoutText({ text }, {}, createFontRegistry());
    const bounds = graphemeBoundaries(text);
    expect(moveCaret(layout, bounds, { offset: 0 }, 'word-right', text).offset).toBe(5);
    expect(moveCaret(layout, bounds, { offset: 11 }, 'word-left', text).offset).toBe(6);
    const deleted = deleteBackward(setSelection(state(text), 11), 'word');
    expect(deleted.focus).toBe(wordBoundary(text, 11, -1));
  });

  it('edits the text of a style-locked layer and refuses restyling it', () => {
    const runs = [{ start: 1, end: 3, textStyle: bold }];
    const open = () => {
      const session = documentOf('abcde', { runs, locks: { style: true } });
      return { session, s: editStateFor(session.document, 't') as EditState };
    };
    for (const edit of [
      (s: EditState) => insertText(setSelection(s, 0), 'x'),
      (s: EditState) => compose(setSelection(s, 2), ['x']),
      (s: EditState) => syncText(setSelection(s, 0), 'xabcde', 1),
      (s: EditState) => deleteBackward(setSelection(s, 3)),
      // Pasted styles give way to the ones typing there would have.
      (s: EditState) =>
        paste(setSelection(s, 0), copySelection(setSelection(state('z', [run(0, 1)]), 0, 1))),
    ]) {
      const { session, s } = open();
      const edited = edit(s);
      expect([edited.refused, edited.text === 'abcde']).toEqual([undefined, false]);
      expect(send(session, 't', edited).ok).toBe(true);
    }
    const { s } = open();
    expect(setStyle(setSelection(s, 0, 2), bold).refused).toBe('style-locked');
    expect(setStyle(setSelection(s, 1, 3), { italic: true }).refused).toBe('style-locked');
  });

  it('never leaves a run edge on half of a pair, whole or not', () => {
    const session = documentOf('ab', { runs: [{ start: 0, end: 2, textStyle: bold }] });
    const s = paste(createEditState(textOf(session) as never), { 'text/plain': '\udc00z' });
    expect(send(session, 't', s).ok).toBe(true);
  });

  it('moves run edges off the inside of a character', () => {
    const s = insertText(setStyle(state('e'), bold), '\u0301');
    expect(s.runs).toEqual([]);
    const joined = deleteBackward(
      setSelection(state('\u1100x\u1161', [{ start: 1, end: 3, textStyle: bold }]), 2),
    );
    expect(joined.runs).toEqual([]);
  });

  it('keeps typed runs when only the line endings differ', () => {
    const data = copySelection(
      setSelection(state('a\nb', [{ start: 0, end: 1, textStyle: { italic: true } }]), 0, 3),
    );
    const s = paste(state(''), { ...data, 'text/plain': 'a\r\nb' });
    expect([s.text, s.runs.length]).toEqual(['a\nb', 1]);
  });

  it('orders a replaced range and refuses one outside the text', () => {
    expect(replaceText(state('hello'), 4, 1, 'X').text).toBe('hXo');
    const outside = replaceText(state('hello'), 10, 12, 'X');
    expect([outside.text, outside.refused]).toEqual(['hello', 'invalid-range']);
    expect(replaceText(state('a\u{1f642}b'), 2, 2, 'X').text).toBe('aX\u{1f642}b');
    expect(replaceText(state('a\u{1f642}b'), 1, 2, 'X').text).toBe('aXb');
  });

  it('keeps a dragged style control in one step and a pending style through a cancel', () => {
    let s = setSelection(state('abc'), 0, 3);
    s = setStyle(s, { fontSize: 20 }, 'size-drag');
    const first = gestureOf(s);
    s = setStyle(s, { fontSize: 30 }, 'size-drag');
    expect(gestureOf(s)).toBe(first);
    expect(gestureOf(setStyle(s, { fontSize: 40 }))).not.toBe(first);
    const pending = setStyle(state('a'), bold);
    const cancelled = compositionEnd(compositionStart(pending), '');
    expect(cancelled.pending).toEqual(bold);
  });
});

describe('a stored run edge inside a character under a lock', () => {
  const text = 'Tiếng Việt'.normalize('NFD');
  const cases = [3, 4].flatMap((end) =>
    [
      ['typing at the end', (s: EditState) => insertText(setSelection(s, s.text.length), 'x')],
      ['typing at the start', (s: EditState) => insertText(setSelection(s, 0), 'x')],
      ['a deletion', (s: EditState) => deleteBackward(setSelection(s, s.text.length))],
      [
        'typing taken back',
        (s: EditState) => deleteBackward(insertText(setSelection(s, s.text.length), 'x')),
      ],
    ].map(([name, edit]) => [end, name, edit] as [number, string, (s: EditState) => EditState]),
  );

  it.each(cases)('with the run ending at %i does not refuse %s', (end, _, edit) => {
    const runs = [{ start: 0, end, textStyle: bold }];
    const session = documentOf(text, { runs, locks: { style: true } });
    const edited = edit(editStateFor(session.document, 't') as EditState);
    expect(edited.refused).toBeUndefined();
    const command = editCommand('t', edited);
    if (!command) return;
    const result = session.apply([command], { allowLockChanges: false });
    expect(result.ok ? '' : result.message).toBe('');
  });

  it('still refuses restyling a whole character', () => {
    const runs = [{ start: 0, end: 3, textStyle: bold }];
    const session = documentOf(text, { runs, locks: { style: true } });
    const s = editStateFor(session.document, 't') as EditState;
    expect(setStyle(setSelection(s, 0, 2), { italic: true }).refused).toBe('style-locked');
    const restyle = (end: number) =>
      session.apply(
        [{ type: 'set', id: 't', props: { runs: [{ start: 0, end, textStyle: bold }] } }],
        { allowLockChanges: false },
      ).ok;
    expect(restyle(2)).toBe(false);
    // The same characters in the same style, however the run says it.
    expect(restyle(5)).toBe(true);
  });

  it('compares links by whole characters too, under a content lock', () => {
    const runs = [{ start: 0, end: 3, textStyle: {}, href: 'https://example.com/a' }];
    const session = documentOf(text, { runs, locks: { content: true } });
    const s = editStateFor(session.document, 't') as EditState;
    const edited = setStyle(setSelection(s, s.text.length - 4, s.text.length), bold);
    expect(edited.refused).toBeUndefined();
    const command = editCommand('t', edited);
    const result = session.apply([command as never], { allowLockChanges: false });
    expect(result.ok ? '' : result.message).toBe('');
  });
});
