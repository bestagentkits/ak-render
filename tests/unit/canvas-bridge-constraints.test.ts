/** A frame is pinned at the size it is laid out at, and its layers stay where the export has them. */
import { describe, expect, it } from 'vitest';
import { extractSnapshot } from '../../src/canvas/bridge/snapshot.js';
import { resolveScene } from '../../src/canvas/render/resolved.js';
import { createFontRegistry, documentFonts } from '../../src/canvas/text/fonts.js';
import { nodeDecompressors } from '../../src/canvas/text/node-fonts.js';
import type { DesignDocument } from '../../src/design/index.js';
import { board, fontAsset, text } from './canvas-export-fixtures.js';

function places(document: DesignDocument) {
  const fonts = documentFonts(document, nodeDecompressors).faces;
  const scene = resolveScene(document, createFontRegistry(fonts));
  const out: unknown[] = [];
  const walk = (key: string, depth: number) => {
    const item = scene.items.get(key);
    if (!item || item.node.hidden === true || item.node.opacity === 0) return;
    const { x, y, width, height } = item.shown;
    const place = depth === 0 ? [width, height] : [x, y, width, height];
    out.push([key, ...place.map((v) => Math.round(v * 1000) / 1000)]);
    for (const child of item.shown.children) walk(child, depth + 1);
  };
  walk('board', 0);
  return out;
}

const pin = (source: DesignDocument) => extractSnapshot(source, 'board', nodeDecompressors);
const pinnedAsDrawn = (source: DesignDocument) => {
  const { document } = pin(source);
  expect(places(document)).toEqual(places(source));
  return document;
};

const box = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  type: 'shape',
  shape: 'rectangle',
  x: 370,
  y: 170,
  width: 20,
  height: 20,
  fills: [{ kind: 'solid', color: '#dc2626' }],
  ...more,
});

/** A 400 by 200 frame whose children are laid out around one absolute layer. */
const card = (
  frame: Record<string, unknown>,
  badge: Record<string, unknown>,
  extra: Record<string, unknown>[] = [],
) => {
  const document = board(
    [
      text('title', 'A card', { width: 160, height: 24 }),
      box('badge', badge),
      ...(extra as never[]),
    ],
    {},
    { width: 400, height: 200 },
  ) as DesignDocument;
  Object.assign(document.nodes.board as object, frame);
  return document;
};

const column = { mode: 'column', gap: 8, padding: 16 };
const absolute = (horizontal: string, vertical: string) => ({
  layoutItem: { absolute: true },
  constraints: { horizontal, vertical },
});

describe('a root that hugs or is limited', () => {
  const roots = {
    hug: { layout: column, layoutItem: { width: 'hug', height: 'hug' } },
    'maximum size': { layout: column, layoutItem: { maxWidth: 300, maxHeight: 120 } },
    'minimum size': { layout: column, layoutItem: { minWidth: 500, minHeight: 260 } },
    'limits without layout': { layoutItem: { maxWidth: 300, maxHeight: 150 } },
  };
  for (const [name, root] of Object.entries(roots))
    for (const [horizontal, vertical] of [
      ['left', 'top'],
      ['right', 'bottom'],
      ['center', 'center'],
      ['scale', 'scale'],
      ['left-right', 'top-bottom'],
    ] as const)
      it(`keeps a ${horizontal}/${vertical} layer in place under ${name}`, () => {
        pinnedAsDrawn(card(root, absolute(horizontal, vertical)));
      });

  it('keeps what is constrained inside a stretched layer of the frame', () => {
    const panel = {
      id: 'panel',
      type: 'frame',
      x: 10,
      y: 100,
      width: 380,
      height: 90,
      ...absolute('left-right', 'scale'),
      children: ['dot', 'bar'],
    };
    const source = card(roots['maximum size'], absolute('right', 'bottom'), [
      panel,
      box('dot', { x: 350, y: 60, constraints: { horizontal: 'right', vertical: 'bottom' } }),
      box('bar', { x: 10, y: 10, constraints: { horizontal: 'scale', vertical: 'center' } }),
    ]);
    const frame = source.nodes.board as unknown as { children: string[] };
    frame.children = ['title', 'badge', 'panel'];
    pinnedAsDrawn(source);
  });
});

/** A board that shows instances of `row`, a definition beside it holding the text `l`. */
const instanced = (
  instances: Record<string, unknown>[],
  definition: Record<string, unknown> = {},
  words = 'old words',
  extra: Record<string, unknown> = {},
) => {
  const component = { id: 'row', type: 'component', x: 900, y: 0, width: 100, height: 40 };
  const document = board(
    [...instances, { ...component, children: ['l'] }, text('l', words, definition)] as never[],
    extra,
  ) as DesignDocument;
  const frame = document.nodes.board as unknown as { children: string[] };
  frame.children = frame.children.filter((id) => id !== 'row');
  document.children.push('row');
  return document;
};
const row = (id: string, y: number, override?: Record<string, unknown>) => ({
  id,
  type: 'instance',
  x: 0,
  y,
  width: 100,
  height: 40,
  component: 'row',
  ...(override ? { overrides: { l: override } } : {}),
});

describe('a layer that is hidden and transparent', () => {
  const unseen = { hidden: true, opacity: 0 };

  it('is left out of the pin', () => {
    const source = board([text('seen', 'Hello'), text('old', 'old words', unseen)]);
    expect(pin(source as DesignDocument).text).not.toContain('old words');
  });

  for (const [name, definition, override] of [
    ['an instance hides a transparent layer', { opacity: 0 }, { hidden: true }],
    ['an instance fades a hidden layer', { hidden: true }, { opacity: 0 }],
  ] as const)
    it(`pins when ${name}`, () => {
      const source = instanced([row('one', 0, override)], definition);
      pinnedAsDrawn(source);
      expect(pin(source).text).not.toContain('old words');
    });
});

describe('an override on a layer hidden in that place', () => {
  const source = (hiddenPlace: Record<string, unknown>) =>
    instanced([row('a', 0), row('b', 50, hiddenPlace)], {}, 'shown', {
      assets: { brand: { ...fontAsset(0), family: 'Unreleased Rebrand Sans' } },
    });

  it('carries neither its style nor the font it names', () => {
    const { text: written, document } = pin(
      source({
        hidden: true,
        textStyle: { fontFamily: 'Unreleased Rebrand Sans' },
        fills: [{ kind: 'solid', color: '#abcdef' }],
      }),
    );
    expect(written).not.toContain('abcdef');
    expect(written).not.toContain('Unreleased');
    expect(document.assets).toBeUndefined();
  });
});
