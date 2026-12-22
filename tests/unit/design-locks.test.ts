// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into nodes and build hostile documents.
import { describe, expect, it } from 'vitest';
import {
  applyCommands,
  type Command,
  createDesignSession,
  type DesignDocument,
  parseDesign,
  serializeDesign,
} from '../../src/design/index.js';
import { card } from './design-fixture.js';

const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const ALL = { content: true, style: true, geometry: true, motion: true } as const;
const lock = (id: string, ...aspects: string[]): Command => ({
  type: 'setLocks',
  id,
  locks: aspects.length ? Object.fromEntries(aspects.map((a) => [a, true])) : ALL,
});
function edited(doc: DesignDocument, ...commands: Command[]): DesignDocument {
  const result = applyCommands(doc, commands);
  if (!result.ok) throw new Error(result.message);
  return result.document;
}
const outcome = (doc: DesignDocument, commands: Command[], allowLockChanges = true) => {
  const result = applyCommands(doc, commands, { allowLockChanges });
  return result.ok ? 'applied' : result.code;
};
const node = (doc: DesignDocument, id: string) => doc.nodes[id] as any;
/** The fixture without the widget's own locks, so they cannot mask a result. */
const plain = () => edited(card(), { type: 'setLocks', id: 'chart', locks: {} });

describe('locks are compared for every node', () => {
  it('refuses delete and re-insert that drops a lock', () => {
    const doc = edited(card(), lock('title'));
    const { locks: _dropped, ...bare } = node(doc, 'title');
    const replace: Command[] = [
      { type: 'delete', id: 'title' },
      { type: 'insert', parent: 'panel', index: 0, nodes: [bare] },
    ];
    expect(outcome(doc, replace, false)).toBe('LOCKED');
    expect(outcome(doc, replace, true)).toBe('LOCKED');
    const subtree = [node(doc, 'panel'), bare, node(doc, 'mark'), node(doc, 'photo')];
    expect(
      outcome(
        doc,
        [
          { type: 'delete', id: 'panel' },
          { type: 'insert', parent: 'board', index: 0, nodes: subtree },
        ],
        false,
      ),
    ).toBe('LOCKED');
    const unlocked = edited(doc, { type: 'setLocks', id: 'title', locks: {} });
    expect(outcome(unlocked, [{ type: 'delete', id: 'title' }])).toBe('applied');
  });

  it('refuses adding locks without the right to change them', () => {
    const doc = card();
    const locked = { ...node(doc, 'back'), id: 'new', links: [], locks: ALL };
    expect(outcome(doc, [{ type: 'insert', parent: 'board2', nodes: [locked] }], false)).toBe(
      'LOCKED',
    );
    expect(outcome(doc, [{ type: 'duplicate', id: 'chart' }], false)).toBe('LOCKED');
  });
});

describe('every input that changes a locked layer', () => {
  it('covers the component definition an instance shows', () => {
    const doc = edited(plain(), lock('use'));
    for (const props of [
      { fills: [{ kind: 'solid', color: '#ff0000' }] },
      { opacity: 0 },
      { radius: 8 },
      { clip: true },
      { layout: { mode: 'row', padding: 8 } },
      { hidden: true },
      { width: 200 },
    ])
      expect(outcome(doc, [set('badge', props)]), JSON.stringify(props)).toBe('LOCKED');
    expect(outcome(doc, [set('badge', { x: 900 })])).toBe('applied');
  });

  it('resolves tokens in ancestor layout', () => {
    const base = edited(
      plain(),
      { type: 'setToken', name: 'gap', token: { type: 'number', value: 4 } },
      { type: 'setToken', name: 'pad', token: { type: 'number', value: 2 } },
      set('panel', { layout: { mode: 'row', gap: { token: 'gap' }, padding: { token: 'pad' } } }),
      lock('mark', 'geometry'),
    );
    for (const name of ['gap', 'pad'])
      expect(
        outcome(base, [{ type: 'setToken', name, token: { type: 'number', value: 400 } }]),
      ).toBe('LOCKED');
  });

  it('covers clipping ancestors', () => {
    const doc = edited(plain(), lock('title'));
    expect(outcome(doc, [set('panel', { clip: true })])).toBe('LOCKED');
    expect(outcome(doc, [set('board', { clip: true, width: 1, height: 1 })])).toBe('LOCKED');
    expect(outcome(doc, [set('board', { x: 900, y: -900 })])).toBe('applied');
  });

  it('covers stacking order at every level', () => {
    const doc = edited(plain(), lock('title'));
    expect(outcome(doc, [{ type: 'move', id: 'title', parent: 'panel', index: 2 }])).toBe('LOCKED');
    expect(outcome(doc, [{ type: 'move', id: 'panel', parent: 'board', index: 2 }])).toBe('LOCKED');
    const column = edited(
      plain(),
      set('board', { layout: { mode: 'column' } }),
      lock('title', 'geometry'),
    );
    expect(outcome(column, [{ type: 'move', id: 'panel', parent: 'board', index: 2 }])).toBe(
      'LOCKED',
    );
    expect(outcome(column, [set('use', { height: 90 })])).toBe('LOCKED');
  });

  it('checks a large locked auto-layout in linear time', () => {
    const doc = structuredClone(card()) as any;
    for (let i = 0; i < 4000; i += 1) {
      doc.nodes[`r${i}`] = {
        id: `r${i}`,
        type: 'shape',
        shape: 'rectangle',
        x: i,
        y: 0,
        width: 1,
        height: 1,
        locks: { geometry: true },
      };
      doc.nodes.board2.children.push(`r${i}`);
    }
    doc.nodes.board2.layout = { mode: 'row' };
    const started = performance.now();
    expect(outcome(doc, [{ type: 'setName', name: 'x' }])).toBe('applied');
    expect(performance.now() - started).toBeLessThan(1000);
  }, 60_000);
});

describe('history takes the same permission as commands', () => {
  it('cannot undo or redo a lock away', () => {
    const session = createDesignSession(card());
    session.apply([lock('title')]);
    const refused = session.undo({ allowLockChanges: false }) as any;
    expect(refused.code).toBe('LOCKED');
    expect(session.undoStack).toHaveLength(1);
    expect(node(session.document, 'title').locks).toEqual(ALL);
    expect(session.undo()?.ok).toBe(true);
    session.redo();
    session.apply([{ type: 'setLocks', id: 'title', locks: {} }]);
    session.undo();
    expect((session.redo({ allowLockChanges: false }) as any).code).toBe('LOCKED');
  });

  it('keeps locks on restore unless a permitted person overrides', () => {
    const session = createDesignSession(card());
    session.apply([lock('title')]);
    const refused = session.restore(card()) as any;
    expect(refused.code).toBe('LOCKED');
    const agent = session.restore(card(), { overrideLocks: true, allowLockChanges: false }) as any;
    expect(agent.code).toBe('LOCKED');
    expect(session.restore(card(), { overrideLocks: true }).ok).toBe(true);
  });
});

/** An independent view of what a lock protects, written without the implementation's helpers. */
function protectedView(doc: DesignDocument): Map<string, string> {
  const parents = new Map<string, string>();
  for (const [id, n] of Object.entries(doc.nodes))
    for (const child of (n as any).children ?? []) parents.set(child, id);
  const literal = (value: any): any => {
    if (Array.isArray(value)) return value.map(literal);
    if (!value || typeof value !== 'object') return value;
    if (typeof value.token === 'string') return literal(doc.tokens?.[value.token]?.value);
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, literal(value[k])]),
    );
  };
  const fields: Record<string, string[]> = {
    content: ['text', 'asset', 'component', 'subpaths', 'shape', 'ref'],
    style: ['fills', 'opacity', 'hidden', 'textStyle', 'clip', 'radius'],
    geometry: ['x', 'y', 'width', 'height', 'rotation', 'layout'],
    motion: ['motion'],
  };
  const view = new Map<string, string>();
  for (const [id, n] of Object.entries(doc.nodes) as Array<[string, any]>) {
    for (const aspect of Object.keys(n.locks ?? {})) {
      const covered: unknown[] = [];
      const plainValue = (node: any, f: string) =>
        literal(node[f] ?? { opacity: 1, rotation: 0, hidden: false, clip: false }[f] ?? null);
      const walk = (at: string) => {
        const current = doc.nodes[at] as any;
        const inner =
          current.type === 'instance' ? (doc.nodes[current.component] as any) : undefined;
        covered.push([
          at,
          fields[aspect]?.map((f) => plainValue(current, f)),
          inner &&
            fields[aspect]?.filter((f) => f !== 'x' && f !== 'y').map((f) => plainValue(inner, f)),
        ]);
        for (const child of current.children ?? inner?.children ?? []) walk(child);
      };
      walk(id);
      for (let at = parents.get(id); at; at = parents.get(at)) {
        const up = doc.nodes[at] as any;
        if (aspect === 'geometry')
          covered.push([
            at,
            up.rotation ?? 0,
            literal(up.layout),
            parents.has(at) ? [up.x, up.y] : null,
          ]);
        // Only what an ancestor contributes: one with nothing set changes nothing.
        if (aspect === 'style' && ((up.opacity ?? 1) !== 1 || up.hidden || up.clip))
          covered.push([
            up.opacity ?? 1,
            up.hidden ?? false,
            up.clip ? [up.width, up.height] : null,
          ]);
        if (aspect === 'motion' && up.motion) covered.push(literal(up.motion));
      }
      view.set(`${id}:${aspect}`, JSON.stringify(covered));
    }
  }
  return view;
}

describe('random edits without the right to change locks', () => {
  it('never changes a locked layer or drops a lock', () => {
    let seed = 1;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const pick = <T>(list: readonly T[]) => list[random(list.length)] as T;
    let applied = 0;
    let refused = 0;
    for (let round = 0; round < 40; round += 1) {
      const start = card();
      const ids = Object.keys(start.nodes);
      const locks = Array.from({ length: 1 + random(3) }, () =>
        lock(pick(ids), pick(['content', 'style', 'geometry', 'motion'])),
      );
      const session = createDesignSession(edited(start, ...locks));
      const before = protectedView(session.document);
      const versions = [card(), session.document];
      const command = (): Command => {
        const now = Object.keys(session.document.nodes);
        const id = pick(now);
        const parent = pick([...now, null]);
        return pick<() => Command>([
          () => set(id, { x: random(50) }),
          () => set(id, { width: 1 + random(500) }),
          () => set(id, { opacity: random(2) }),
          () => set(id, { hidden: true }),
          () => set(id, { clip: true }),
          () => set(id, { rotation: random(90) }),
          () => set(id, { layout: { mode: 'row', gap: random(9) } }),
          () => set(id, { motion: { recipe: 'fade' } }),
          () => set(id, { text: `t${random(9)}` }),
          () => set(id, { fills: [{ kind: 'solid', color: '#000' }] }),
          () => ({ type: 'move', id, parent, index: random(3) }),
          () => ({ type: 'delete', id }),
          () => ({ type: 'duplicate', id }),
          () => ({ type: 'setLocks', id, locks: {} }),
          () => ({
            type: 'setToken',
            name: pick(['brand', 'ink', 'body']),
            token: { type: 'color', value: '#fff' },
          }),
          () => ({
            type: 'insert',
            parent,
            nodes: [{ ...(session.document.nodes[id] as any), id, locks: {} }],
          }),
        ])();
      };
      for (let step = 0; step < 60; step += 1) {
        const choice = random(10);
        const result: any =
          choice === 0
            ? session.undo({ allowLockChanges: false })
            : choice === 1
              ? session.redo({ allowLockChanges: false })
              : choice === 2
                ? session.restore(pick(versions), { allowLockChanges: false })
                : session.apply(Array.from({ length: 1 + random(3) }, command), {
                    allowLockChanges: false,
                  });
        if (result?.ok) applied += 1;
        else refused += 1;
        const after = protectedView(session.document);
        for (const [key, value] of before)
          expect(after.get(key), `round ${round} step ${step} ${key}`).toBe(value);
      }
      expect(parseDesign(serializeDesign(session.document)).ok).toBe(true);
    }
    expect(applied).toBeGreaterThan(300);
    expect(refused).toBeGreaterThan(300);
  }, 60_000);
});
