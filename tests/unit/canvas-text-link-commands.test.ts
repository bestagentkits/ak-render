import { describe, expect, it } from 'vitest';
import {
  createEditState,
  createFontRegistry,
  type EditState,
  editCommand,
  editStateFor,
  gestureOf,
  insertText,
  layoutText,
  setLink,
  setSelection,
} from '../../src/canvas/text/index.js';
import { createDesignSession, parseDesign } from '../../src/design/index.js';

// "Đọc tài liệu nhé": "tài liệu" is 4 to 12.
const TEXT = 'Đọc tài liệu nhé';
const link = (start: number, end: number, href = '#a') => ({ start, end, textStyle: {}, href });
const state = (runs: EditState['runs'] = []) => createEditState({ text: TEXT, runs });
const at = (start: number, end = start, runs: EditState['runs'] = []) =>
  setSelection(state(runs), start, end);

describe('link command', () => {
  it('sets a link on a selection, leaving spaces at its ends out', () => {
    const made = setLink(at(3, 13), 'docs/a.html');
    expect(made.runs).toEqual([link(4, 12, 'docs/a.html')]);
    expect([made.anchor, made.focus]).toEqual([3, 13]);
  });

  it('changes and removes the link at the caret, as a whole', () => {
    expect(setLink(at(7, 7, [link(4, 12)]), '#b').runs).toEqual([link(4, 12, '#b')]);
    expect(setLink(at(12, 12, [link(4, 12)]), '#b').runs).toEqual([link(4, 12, '#b')]);
    expect(setLink(at(7, 7, [link(4, 12)]), null).runs).toEqual([]);
    // Over a selection only the selected part is unlinked.
    expect(setLink(at(4, 7, [link(4, 12)]), null).runs).toEqual([link(7, 12)]);
    expect(setLink(at(4, 7, [link(4, 12)]), '#b').runs).toEqual([link(4, 7, '#b'), link(7, 12)]);
  });

  it('refuses what it cannot link, with a reason, and changes nothing', () => {
    for (const [from, to, href, reason] of [
      [4, 12, 'javascript:alert(1)', 'unsafe-link'],
      [4, 12, ' #a', 'unsafe-link'],
      [3, 4, '#a', 'nothing-to-link'],
      [7, 7, '#a', 'nothing-to-link'],
      [7, 7, null, 'nothing-to-link'],
    ] as const) {
      const before = at(from, to);
      const after = setLink(before, href);
      expect([after.refused, after.runs, after.burst], `${from} ${to} ${href}`).toEqual([
        reason,
        before.runs,
        before.burst,
      ]);
    }
  });

  it('is one undo step and is refused under a content lock', () => {
    const open = (locks: Record<string, true>) => {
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
              width: 9,
              height: 9,
              children: ['t'],
            },
            t: { id: 't', type: 'text', x: 0, y: 0, width: 9, height: 9, text: TEXT, locks },
          },
        }),
      );
      if (!parsed.ok) throw new Error('fixture');
      return createDesignSession(parsed.document);
    };
    const session = open({});
    let s = editStateFor(session.document, 't') as EditState;
    const send = () => session.apply([editCommand('t', s) as never], { gesture: gestureOf(s) }).ok;
    s = insertText(s, '!');
    send();
    s = setLink(setSelection(s, 4, 12), '#a');
    send();
    s = insertText(setSelection(s, 17), '?');
    send();
    expect(session.undoStack).toHaveLength(3);
    session.undo();
    session.undo();
    expect((session.document.nodes.t as { runs?: unknown }).runs).toBeUndefined();

    for (const style of [false, true]) {
      const locked = open(style ? { style: true } : { content: true });
      const made = setLink(
        setSelection(editStateFor(locked.document, 't') as EditState, 4, 12),
        '#a',
      );
      // A link is content, so only the content lock stands in its way.
      expect(made.refused).toBe(style ? undefined : 'content-locked');
      const forced = { ...made, runs: [link(4, 12)] };
      const result = locked.apply([editCommand('t', forced) as never]);
      expect(result.ok ? 'ok' : result.code).toBe(style ? 'ok' : 'LOCKED');
    }
  });
});

describe('link fragments', () => {
  const lay = (runs: EditState['runs'], width?: number) =>
    layoutText({ text: TEXT, runs }, { width }, createFontRegistry());
  const fragments = (layout: ReturnType<typeof lay>) =>
    layout.lines.flatMap((l) => l.fragments.map((f) => [TEXT.slice(f.start, f.end), f.href]));

  it('carry the link of their run and never mix two', () => {
    const style = { fontWeight: 700 };
    const runs = [
      { start: 0, end: 4, textStyle: style, href: '#a' },
      { start: 4, end: 7, textStyle: style, href: '#b' },
      { start: 7, end: 12, textStyle: style },
    ];
    expect(fragments(lay(runs))).toEqual([
      ['Đọc ', '#a'],
      ['tài', '#b'],
      [' liệu', undefined],
      [' nhé', undefined],
    ]);
    const wrapped = lay([link(4, 12)], 60);
    expect(wrapped.lines.length).toBeGreaterThan(1);
    for (const line of wrapped.lines)
      for (const f of line.fragments)
        expect(f.href).toBe(f.start >= 4 && f.end <= 12 ? '#a' : undefined);
    expect(lay([]).lines[0]?.fragments[0]).not.toHaveProperty('href');
  });

  it('never carry an unsafe target', () => {
    const layout = lay([link(4, 12, 'javascript:alert(1)')]);
    expect(fragments(layout).every(([, href]) => href === undefined)).toBe(true);
    expect(layout.diagnostics.map((d) => d.code)).toContain('unsafe-link');
  });
});
