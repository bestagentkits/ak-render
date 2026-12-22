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
  fromInlineSpans,
  gestureOf,
  graphemeBoundaries,
  insertText,
  layoutText,
  moveCaret,
  offsetAtPoint,
  paste,
  selectionRects,
  setSelection,
  setStyle,
  syncText,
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
    expect(cancelled.text).toBe('xin  bạn');
    expect(cancelled.runs).toEqual([]);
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

  it('reads typed marks and returns the links a design cannot hold', () => {
    const got = fromInlineSpans([
      { text: 'Đọc ', marks: ['strong', 'em'] },
      { text: 'tài liệu', href: 'docs/a.html', marks: ['code'] },
    ]);
    expect(got.text).toBe('Đọc tài liệu');
    expect(got.runs).toEqual([
      { start: 0, end: 4, textStyle: { fontWeight: 700, italic: true } },
      { start: 4, end: 12, textStyle: { fontFamily: 'AK JetBrains Mono' } },
    ]);
    expect(got.droppedLinks).toEqual([{ start: 4, end: 12, href: 'docs/a.html' }]);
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
