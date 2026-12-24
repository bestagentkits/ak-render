import { describe, expect, it } from 'vitest';
import { resolveLayout } from '../../src/canvas/layout/resolve.js';
import { parseLibrary, switchVariant, variantsOf } from '../../src/canvas/library/index.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import {
  type DesignNode,
  expandNode,
  type InstanceNode,
  resolveToken,
} from '../../src/design/index.js';
import { design, library, OPTIONS, page, run, source } from './canvas-library-fixture.js';

// biome-ignore lint/suspicious/noExplicitAny: the tests write invalid files on purpose.
type Value = any;
const file = (change: (value: Value) => void = () => {}) => {
  const doc = source();
  const value = {
    kind: 'ak-library',
    version: 1,
    ...structuredClone(OPTIONS),
    children: [...doc.children],
    nodes: structuredClone(doc.nodes) as Record<string, Value[string]>,
    tokens: structuredClone(doc.tokens) as Record<string, Value[string]>,
  };
  change(value);
  return value;
};
const problems = (change: Parameters<typeof file>[0]) => {
  const result = parseLibrary(JSON.stringify(file(change)));
  if (result.ok) return [];
  return result.problems.map((p) => `${p.code} ${p.path} ${p.message}`);
};

describe('reading a library', () => {
  it('reads the fixture it then breaks', () => {
    expect(problems(() => {})).toEqual([]);
  });

  it('rejects components that hold each other, with the path', () => {
    const found = problems((value) => {
      value.nodes.button.children.push('loop');
      value.nodes.loop = {
        id: 'loop',
        type: 'instance',
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        component: 'card',
      };
    });
    expect(found.join('\n')).toContain(
      'dependency cycle: component:button -> component:card -> component:button',
    );
  });

  it('rejects tokens that alias each other in a mode, with the path', () => {
    const found = problems((value) => {
      value.tokens.a = { type: 'color', value: '#000000', modes: { dark: { token: 'b' } } };
      value.tokens.b = { type: 'color', value: { token: 'a' } };
    });
    expect(found.join('\n')).toContain('dependency cycle: token:a -> token:b -> token:a');
  });

  it.each([
    ['markup', (v: Value) => (v.nodes.bg.html = '<b>'), 'DESIGN_UNSAFE'],
    ['a handler', (v: Value) => (v.license = { onClick: 'x' }), 'DESIGN_UNSAFE'],
    ['an unknown field', (v: Value) => (v.nodes.bg.glow = 1), 'DESIGN_UNKNOWN'],
    ['a style in a token', (v: Value) => (v.tokens.brand.value = 'url(x)'), 'DESIGN_INVALID'],
    [
      'a bad mode value',
      (v: Value) => (v.tokens.brand.modes = { dark: 'red;}' }),
      'DESIGN_INVALID',
    ],
    ['a layer at the top', (v: Value) => v.children.push('nowhere'), 'DESIGN_'],
    ['another kind', (v: Value) => (v.kind = 'zip'), 'LIBRARY_INVALID'],
    ['a newer version', (v: Value) => (v.version = 2), 'DESIGN_VERSION'],
    ['a long id', (v: Value) => (v.id = 'x'.repeat(33)), 'LIBRARY_INVALID'],
    ['release zero', (v: Value) => (v.release = 0), 'DESIGN_INVALID'],
    ['a script link', (v: Value) => (v.license.url = 'javascript:alert(1)'), 'DESIGN_UNSAFE'],
  ])('refuses %s', (_name, change, code) => {
    expect(problems(change).join('\n')).toContain(code);
  });

  it('bounds and scans the text before parsing it', () => {
    const deep = parseLibrary(`${'['.repeat(100)}${']'.repeat(100)}`);
    expect(!deep.ok && deep.problems[0]?.code).toBe('DESIGN_BOUNDS');
    const twice = parseLibrary('{"kind":"ak-library","kind":"ak-library"}');
    expect(!twice.ok && twice.problems[0]?.code).toBe('DESIGN_PARSE');
    const huge = parseLibrary(' '.repeat(49 * 1024 * 1024));
    expect(!huge.ok && huge.problems[0]?.code).toBe('DESIGN_BOUNDS');
  });

  it('hashes content, not the way it is written', () => {
    const value = file();
    const a = parseLibrary(JSON.stringify(value));
    const b = parseLibrary(JSON.stringify(value, null, 4).replaceAll('\n', '\r\n'));
    expect(a.ok && b.ok && a.library.sha256 === b.library.sha256).toBe(true);
  });
});

describe('token modes', () => {
  /** No layer here holds text. */
  const unmeasured = (): never => {
    throw new Error('nothing to measure');
  };
  const square = (id: string) =>
    ({ id, type: 'shape', x: 0, y: 0, width: 10, height: 10, shape: 'rectangle' }) as const;
  const themed = () =>
    design(
      [
        {
          id: 'board',
          type: 'artboard',
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          children: ['a', 'b'],
          layout: { mode: 'row', gap: { token: 'space' } },
        },
        square('a'),
        square('b'),
      ],
      ['board'],
      {
        tokens: {
          paper: { type: 'color', value: '#ffffff', modes: { dark: '#000000' } },
          surface: { type: 'color', value: { token: 'paper' } },
          space: { type: 'number', value: 8, modes: { dense: 4 } },
        },
      },
    );

  it('draws the values of the chosen mode, through aliases', () => {
    let doc = themed();
    expect(resolveToken(doc, 'surface')).toBe('#ffffff');
    doc = run(doc, [{ type: 'setMode', mode: 'dark' }]);
    expect(resolveToken(doc, 'surface')).toBe('#000000');
    expect(resolveToken(doc, 'space')).toBe(8);
    doc = run(doc, [{ type: 'setMode', mode: null }]);
    expect(doc).not.toHaveProperty('mode');
  });

  it('checks every mode where a number is used', () => {
    expect(() =>
      run(themed(), [
        { type: 'setToken', name: 'space', token: { type: 'number', value: 8, modes: { x: -1 } } },
      ]),
    ).toThrow(/number/);
  });

  it('lays out again when the mode changes', () => {
    const doc = themed();
    expect(resolveLayout(doc, unmeasured).nodes.get('b')?.x).toBe(18);
    const dense = run(doc, [{ type: 'setMode', mode: 'dense' }]);
    expect(resolveLayout(dense, unmeasured).nodes.get('b')?.x).toBe(14);
  });

  it('does not let a mode move a layer whose geometry is locked', () => {
    const doc = run(themed(), [{ type: 'setLocks', id: 'b', locks: { geometry: true } }]);
    expect(applyCommands(doc, [{ type: 'setMode', mode: 'dense' }])).toMatchObject({
      ok: false,
      code: 'LOCKED',
    });
    expect(applyCommands(doc, [{ type: 'setMode', mode: 'dark' }]).ok).toBe(true);
  });
});

/** Two states of a button; their layers share parts, not ids. */
function states() {
  return run(source(), [
    {
      type: 'set',
      id: 'button',
      props: { variant: { set: 'btn', values: [{ axis: 'state', value: 'default' }] } },
    },
    { type: 'set', id: 'label', props: { part: 'text' } },
    {
      type: 'insert',
      parent: null,
      nodes: [
        {
          id: 'busy',
          type: 'component',
          x: 400,
          y: 0,
          width: 140,
          height: 40,
          children: ['wait'],
          variant: { set: 'btn', values: [{ axis: 'state', value: 'busy' }] },
        },
        {
          id: 'wait',
          part: 'text',
          type: 'text',
          x: 0,
          y: 0,
          width: 100,
          height: 40,
          text: 'Đang gửi',
        },
      ] as DesignNode[],
    },
    {
      type: 'insert',
      parent: null,
      nodes: [
        {
          id: 'use',
          type: 'instance',
          x: 0,
          y: 500,
          width: 100,
          height: 40,
          component: 'button',
          overrides: { label: { text: 'Gửi' }, bg: { opacity: 0.5 } },
        },
      ] as DesignNode[],
    },
  ]);
}

describe('variants', () => {
  it('switches, carrying overrides by part and keeping the rest aside', () => {
    const doc = states();
    expect(variantsOf(doc, 'button').map((m) => m.values.state)).toEqual(['busy', 'default']);
    const found = switchVariant(doc, 'use', { state: 'busy' });
    if (!found.ok) throw new Error(found.message);
    expect(found.orphaned).toEqual(['bg']);
    const busy = run(doc, found.commands);
    expect(busy.nodes.use).toMatchObject({
      component: 'busy',
      width: 140,
      overrides: { wait: { text: 'Gửi' } },
      orphaned: [{ at: 'bg', override: { opacity: 0.5 } }],
    });
    const back = switchVariant(busy, 'use', { state: 'default' });
    if (!back.ok) throw new Error(back.message);
    expect(back.restored).toEqual(['bg']);
    expect(run(busy, back.commands).nodes.use).toEqual(doc.nodes.use);
  });

  it('says when no member has the values', () => {
    expect(switchVariant(states(), 'use', { state: 'gone' })).toMatchObject({ ok: false });
  });

  it('survives packing and taking', () => {
    const doc = page(library(states(), { components: ['button', 'card', 'tag', 'busy'] }));
    expect(variantsOf(doc, 'ui:button').map((m) => m.id)).toEqual(['ui:busy', 'ui:button']);
  });
});

describe('nested overrides', () => {
  const nested = [{ at: 'ui:cta/ui:label', override: { text: 'Đổi' } }];

  it('respects a lock on the instance that holds them', () => {
    const doc = run(page(), [{ type: 'setLocks', id: 'hero', locks: { content: true } }]);
    expect(applyCommands(doc, [{ type: 'set', id: 'hero', props: { nested } }])).toMatchObject({
      ok: false,
      code: 'LOCKED',
    });
  });

  it('refuses a path that leads nowhere or is listed twice', () => {
    for (const value of [
      [{ at: 'ui:cta/ui:gone', override: { text: 'x' } }],
      [...nested, ...nested],
      [{ at: 'ui:title', override: { text: 'x' } }],
    ])
      expect(
        applyCommands(page(), [{ type: 'set', id: 'hero', props: { nested: value } }]).ok,
      ).toBe(false);
  });

  it('wins over the override an inner instance already has', () => {
    const doc = run(page(), [
      { type: 'set', id: 'ui:cta', props: { overrides: { 'ui:label': { text: 'Trong' } } } },
    ]);
    const drawn = expandNode(doc, 'hero');
    const cta = drawn.ok ? drawn.root.children.find((c) => c.key === 'hero/ui:cta') : undefined;
    expect(cta?.children.find((c) => c.node.type === 'text')?.node).toMatchObject({
      text: 'Đăng ký',
    });
  });

  it('follows its layers when they are duplicated with the instance', () => {
    const at = { x: 0, y: 0, width: 10, height: 10 };
    const doc = design(
      [
        { id: 'kit', type: 'group', ...at, children: ['inner', 'wrap', 'use'] },
        { id: 'inner', type: 'component', ...at, children: ['label'] },
        { id: 'label', type: 'text', ...at, text: 'a' },
        { id: 'wrap', type: 'component', ...at, children: ['in'] },
        { id: 'in', type: 'instance', ...at, component: 'inner' },
        {
          id: 'use',
          type: 'instance',
          ...at,
          component: 'wrap',
          nested: [{ at: 'in/label', override: { text: 'b' } }],
        },
      ],
      ['kit'],
    );
    const copied = run(doc, [{ type: 'duplicate', id: 'kit' }]);
    const copy = Object.values(copied.nodes).find(
      (n) => n.type === 'instance' && n.id !== 'use' && 'nested' in n,
    ) as InstanceNode;
    const [inner, label] = (copy.nested?.[0]?.at ?? '').split('/') as [string, string];
    expect([inner, label]).not.toEqual(['in', 'label']);
    expect(copied.nodes[inner]).toMatchObject({ type: 'instance' });
    expect(copied.nodes[label]).toMatchObject({ type: 'text' });
  });
});
