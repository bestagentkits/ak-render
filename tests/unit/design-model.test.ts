// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into nodes and build invalid documents.
import { describe, expect, it } from 'vitest';
import {
  applyCommands,
  cloneSubtree,
  DESIGN_LIMITS,
  designHash,
  expandNode,
  parseDesign,
  resolveTokens,
  serializeDesign,
  worldBounds,
} from '../../src/design/index.js';
import { asset, card } from './design-fixture.js';

/** Parse a mutated copy of the fixture and return the error codes. */
function codes(mutate: (doc: any) => void): string[] {
  const doc = structuredClone(card()) as any;
  mutate(doc);
  return parseDesign(JSON.stringify(doc))
    .diagnostics.filter((d) => d.severity === 'error')
    .map((d) => d.code);
}

describe('design serialization', () => {
  it('reopens equal and serializes to the same bytes, whatever order it was built in', () => {
    const doc = card();
    const text = serializeDesign(doc);
    const reopened = parseDesign(text);
    expect(reopened.ok && reopened.document).toEqual(doc);
    expect(reopened.ok && serializeDesign(reopened.document)).toBe(text);
    const shuffled = JSON.parse(text, (_k, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).reverse())
        : v,
    );
    expect(serializeDesign(shuffled)).toBe(text);
    expect(designHash(shuffled)).toBe(designHash(doc));
  });
});

describe('scene tree and references', () => {
  it('keeps coordinates relative across a nested move', () => {
    const doc = card();
    expect(worldBounds(doc, 'mark')).toEqual({ x: -184, y: 126, width: 24, height: 24 });
    const moved = applyCommands(doc, [{ type: 'move', id: 'mark', parent: 'board2' }]);
    expect(moved.ok && worldBounds(moved.document, 'mark')).toEqual({
      x: 700,
      y: 110,
      width: 24,
      height: 24,
    });
  });

  it('rotates about the box centre', () => {
    const doc = card();
    const turned = applyCommands(doc, [{ type: 'set', id: 'back', props: { rotation: 90 } }]);
    const bounds = turned.ok ? worldBounds(turned.document, 'back') : undefined;
    expect(bounds?.x).toBeCloseTo(730);
    expect(bounds?.y).toBeCloseTo(20);
    expect(bounds?.width).toBeCloseTo(40);
  });

  it('remaps ids and internal references on clone, deterministically', () => {
    const doc = card();
    const first = cloneSubtree(doc, 'board');
    expect(cloneSubtree(doc, 'board')).toEqual(first);
    expect(first.rootId).toBe('board-c1');
    const byId = Object.fromEntries(first.nodes.map((n) => [n.id, n as any]));
    expect(byId['panel-c1'].children).toEqual(['title-c1', 'mark-c1', 'photo-c1']);
    expect(byId['title-c1'].links).toEqual([{ on: 'click', to: 'board2' }]); // outside the copy
    expect(byId['use-c1'].component).toBe('badge'); // definition not copied

    const inner = structuredClone(doc) as any;
    inner.nodes.board.children.push('badge');
    inner.children = ['board', 'board2'];
    inner.nodes.use.overrides = { label: { text: 'Hot' } };
    const both = cloneSubtree(inner, 'board');
    const use = both.nodes.find((n) => n.id === 'use-c1') as any;
    expect(use.component).toBe('badge-c1');
    expect(use.overrides).toEqual({ 'label-c1': { text: 'Hot' } });
  });

  it('propagates token changes through token chains and component edits to instances', () => {
    const doc = card();
    const recolored = applyCommands(doc, [
      { type: 'setToken', name: 'brand', token: { type: 'color', value: '#ff0000' } },
      { type: 'set', id: 'label', props: { text: 'Mới nhất' } },
    ]);
    if (!recolored.ok) throw new Error(recolored.message);
    const next = recolored.document;
    expect(resolveTokens(next, (next.nodes.mark as any).fills[0].color)).toBe('#ff0000');
    expect(expandNode(next, 'use')?.children.map((c) => [c.key, (c.node as any).text])).toEqual([
      ['use/label', 'Mới nhất'],
    ]);
  });

  it('reports every kind of missing reference', () => {
    const cases: Array<(d: any) => void> = [
      (d) => d.nodes.board.children.push('ghost'),
      (d) => {
        d.nodes.mark.fills[0].color = { token: 'ghost' };
      },
      (d) => {
        d.nodes.photo.asset = 'ghost';
      },
      (d) => {
        d.nodes.use.component = 'panel';
      },
      (d) => {
        d.nodes.use.overrides = { title: { text: 'x' } };
      },
      (d) => {
        d.nodes.back.links[0].to = 'ghost';
      },
    ];
    for (const mutate of cases) expect(codes(mutate)).toContain('DESIGN_MISSING_REF');
  });

  it('rejects dependency cycles but allows prototype loops', () => {
    // card() itself loops board -> board2 -> board through links.
    expect(codes(() => {})).toEqual([]);
    expect(
      codes((d) => {
        d.tokens.brand.value = { token: 'accent' };
      }),
    ).toContain('DESIGN_CYCLE');
    expect(
      codes((d) => {
        d.nodes.other = {
          id: 'other',
          type: 'component',
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          children: ['a'],
        };
        d.nodes.a = {
          id: 'a',
          type: 'instance',
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          component: 'badge',
        };
        d.nodes.b = {
          id: 'b',
          type: 'instance',
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          component: 'other',
        };
        d.nodes.badge.children.push('b');
        d.children.push('other');
      }),
    ).toContain('DESIGN_CYCLE');
  });

  it('enforces a single parent, no orphans and no parent loop', () => {
    expect(codes((d) => d.nodes.board2.children.push('title'))).toContain('DESIGN_TREE');
    expect(
      codes((d) => {
        d.nodes.stray = { ...d.nodes.label, id: 'stray' };
      }),
    ).toContain('DESIGN_TREE');
    expect(
      codes((d) => {
        d.nodes.board.children = ['use', 'chart'];
        d.nodes.panel.children.push('panel');
      }),
    ).toContain('DESIGN_TREE');
    expect(
      codes((d) => {
        d.nodes.panel.type = 'artboard';
      }),
    ).toContain('DESIGN_TREE');
  });
});

describe('untrusted input', () => {
  it('keeps unknown safe nodes verbatim and refuses unsafe ones', () => {
    const doc = structuredClone(card()) as any;
    doc.nodes.back = { ...doc.nodes.back, type: 'sticker', emoji: '⭐', extra: { depth: 2 } };
    const parsed = parseDesign(JSON.stringify(doc));
    expect(parsed.ok && parsed.document.nodes.back).toEqual(doc.nodes.back);
    expect(parsed.diagnostics.map((d) => d.code)).toContain('DESIGN_UNKNOWN');
    for (const unsafe of ['html', 'css', 'script', 'onClick', 'iframe'])
      expect(
        codes((d) => {
          d.nodes.back = { ...d.nodes.back, type: 'sticker', [unsafe]: 'x' };
        }),
      ).toContain('DESIGN_UNSAFE');
  });

  it('refuses raw style values, URLs, unknown fields and tampered assets', () => {
    expect(
      codes((d) => {
        d.nodes.mark.fills[0].color = 'url(https://x)';
      }),
    ).toContain('DESIGN_INVALID');
    expect(
      codes((d) => {
        d.nodes.chart.ref.document = 'https://example.com/a';
      }),
    ).toContain('DESIGN_INVALID');
    expect(
      codes((d) => {
        d.nodes.mark.surprise = 1;
      }),
    ).toContain('DESIGN_INVALID');
    expect(
      codes((d) => {
        d.assets.img.sha256 = 'a'.repeat(64);
      }),
    ).toContain('DESIGN_ASSET');
    expect(
      codes((d) => {
        d.assets.img.size = 4;
      }),
    ).toContain('DESIGN_ASSET');
    expect(
      codes((d) => {
        d.assets.img = { ...asset, mime: 'image/svg+xml' };
      }),
    ).toContain('DESIGN_ASSET');
    expect(
      codes((d) => {
        d.nodes.title.runs = [{ start: 0, end: 999, textStyle: {} }];
      }),
    ).toContain('DESIGN_INVALID');
    expect(
      codes((d) => {
        d.nodes.title.x = 1e12;
      }),
    ).toContain('DESIGN_INVALID');
  });

  it('bounds the source before parsing it', () => {
    const deep = parseDesign('['.repeat(5000));
    expect(!deep.ok && deep.diagnostics[0]?.code).toBe('DESIGN_BOUNDS');
    const long = parseDesign(' '.repeat(DESIGN_LIMITS.sourceLength + 1));
    expect(!long.ok && long.diagnostics[0]?.code).toBe('DESIGN_BOUNDS');
    const broken = parseDesign('{');
    expect(!broken.ok && broken.diagnostics[0]?.code).toBe('DESIGN_PARSE');
    expect(
      codes((d) => {
        d.nodes.constructor2 = d.nodes.label;
      }),
    ).toContain('DESIGN_INVALID');
  });

  it('refuses component nesting that would expand without bound', () => {
    expect(
      codes((d) => {
        const box = { x: 0, y: 0, width: 1, height: 1 };
        for (let level = 1; level <= 6; level += 1) {
          const children = Array.from({ length: 10 }, (_, i) => `i${level}-${i}`);
          d.nodes[`c${level}`] = { id: `c${level}`, type: 'component', ...box, children };
          const component = level === 1 ? 'badge' : `c${level - 1}`;
          for (const id of children) d.nodes[id] = { id, type: 'instance', ...box, component };
          d.children.push(`c${level}`);
        }
      }),
    ).toContain('DESIGN_BOUNDS');
  });

  it('accepts a node id that happens to be a reserved word as an override key', () => {
    expect(
      codes((d) => {
        d.nodes.template = { ...d.nodes.label, id: 'template' };
        d.nodes.badge.children = ['template'];
        delete d.nodes.label;
        d.nodes.use.overrides = { template: { text: 'Hot' } };
      }),
    ).toEqual([]);
  });

  it('upgrades older versions through migrations and refuses newer ones', () => {
    const doc = structuredClone(card()) as any;
    const old = JSON.stringify({ ...doc, version: 0, id: undefined, key: doc.id });
    const upgraded = parseDesign(old, {
      migrations: { 0: ({ key, ...rest }) => ({ ...rest, id: key }) },
    });
    expect(upgraded.ok && upgraded.migratedFrom).toBe(0);
    expect(upgraded.ok && upgraded.document).toEqual(card());
    const newer = parseDesign(JSON.stringify({ ...doc, version: 2 }));
    expect(!newer.ok && newer.diagnostics[0]?.code).toBe('DESIGN_VERSION');
  });
});
