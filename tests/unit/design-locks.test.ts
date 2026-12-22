// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into nodes and build hostile documents.
import { describe, expect, it } from 'vitest';
import { lockViolations } from '../../src/design/commands/locks.js';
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

/** Every ordering of `items`. */
function orders<T>(items: T[]): T[][] {
  if (items.length < 2) return [items];
  return items.flatMap((item, i) =>
    orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}
const box = (id: string, extra: object = {}) =>
  ({ id, type: 'shape', shape: 'rectangle', x: 0, y: 0, width: 10, height: 10, ...extra }) as any;
function row(ids: string[], locked: string): DesignDocument {
  const nodes = ids.map((id) => [id, box(id, id === locked ? { locks: { geometry: true } } : {})]);
  return {
    format: 'akdesign',
    version: 1,
    id: 'd',
    children: ids,
    nodes: Object.fromEntries(nodes),
  };
}

describe('the set of layers under a locked one', () => {
  it('is compared exactly for sequential ids', () => {
    for (const stem of ['n', 'layer-', 'title-c', 'r']) {
      const ids = [0, 1, 2, 3, 4, 5].map((i) => `${stem}${i}`);
      const start = [...ids.slice(0, 3), 'logo', ...ids.slice(3)];
      const before = row(start, 'logo');
      const under = (list: string[]) => list.slice(0, list.indexOf('logo')).sort().join();
      for (const order of orders(ids)) {
        const next = [...order.slice(0, 3), 'logo', ...order.slice(3)];
        const found = lockViolations(before, { ...before, children: next });
        expect(found.length > 0, next.join()).toBe(under(next) !== under(start));
      }
    }
  }, 60_000);

  it('refuses two-for-two swaps across it', () => {
    for (const stem of ['n', 'layer-', 'title-c', 'r']) {
      const ids = Array.from({ length: 12 }, (_, i) => `${stem}${i}`);
      for (let a = 0; a < 6; a += 1)
        for (let b = a + 1; b < 6; b += 1)
          for (let c = 6; c < 12; c += 1)
            for (let d = c + 1; d < 12; d += 1) {
              const under = [ids[a], ids[b]] as string[];
              const over = [ids[c], ids[d]] as string[];
              const before = row([...under, 'logo', ...over], 'logo');
              const after = { ...before, children: [...over, 'logo', ...under] };
              expect(lockViolations(before, after), `${under} ${over}`).not.toEqual([]);
            }
    }
  }, 60_000);
});

describe('hidden set through an instance override', () => {
  it('is judged as the instance shows it in auto-layout', () => {
    const comp = {
      id: 'comp',
      type: 'component',
      x: 0,
      y: 0,
      width: 40,
      height: 10,
      layout: { mode: 'row' },
      children: ['a', 'b'],
    };
    const use = { ...box('use'), type: 'instance', component: 'comp', shape: undefined };
    delete use.shape;
    const doc = (overrides?: object, held = 'use') =>
      ({
        format: 'akdesign',
        version: 1,
        id: 'd',
        children: ['comp', 'use'],
        nodes: {
          comp,
          a: box('a'),
          b: box('b', { locks: { geometry: true } }),
          use: {
            ...use,
            ...(overrides ? { overrides } : {}),
            ...(held === 'use' ? { locks: { geometry: true } } : {}),
          },
        },
      }) as DesignDocument;
    const parsed = parseDesign(JSON.stringify(doc()));
    expect(parsed.ok).toBe(true);
    const hide = { a: { hidden: true } };
    expect(outcome(doc(), [set('use', { overrides: hide })], false)).toBe('LOCKED');
    expect(outcome(doc(hide), [set('use', { overrides: null })], false)).toBe('LOCKED');
    expect(outcome(doc(hide), [set('use', { overrides: { a: {} } })], false)).toBe('LOCKED');
  });
});

describe('skipping untouched locked layers', () => {
  it('finds exactly what a full comparison finds', () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const pick = <T>(list: readonly T[]) => list[random(list.length)] as T;
    let violations = 0;
    for (let round = 0; round < 1500; round += 1) {
      let before = card();
      const ids = Object.keys(before.nodes);
      before = edited(
        before,
        lock(pick(ids), pick(['content', 'style', 'geometry', 'motion'])),
        lock(pick(ids), 'geometry'),
        set('panel', { layout: { mode: 'row' } }),
      );
      const nodes = { ...before.nodes } as any;
      let { children, tokens } = before as any;
      for (let edits = 1 + random(2); edits > 0; edits -= 1) {
        const id = pick(ids);
        const list = nodes[id].children;
        pick<() => void>([
          () => {
            const patch = pick<object>([
              { x: 3 },
              { width: 7 },
              { opacity: 0.5 },
              { hidden: true },
              { clip: true },
              { text: 'z' },
              { motion: { recipe: 'fade' } },
              { layoutItem: { absolute: true } },
            ]);
            nodes[id] = { ...nodes[id], ...patch };
          },
          () => {
            if (list?.length > 1) nodes[id] = { ...nodes[id], children: [...list].reverse() };
          },
          () => {
            children = [...children].reverse();
          },
          () => {
            tokens = { ...tokens, brand: { type: 'color', value: '#123456' } };
          },
        ])();
      }
      const after = { ...before, children, tokens, nodes };
      const found = lockViolations(before, after);
      violations += found.length;
      // New identities everywhere, so nothing can be skipped.
      expect(found, `round ${round}`).toEqual(lockViolations(before, structuredClone(after)));
    }
    expect(violations).toBeGreaterThan(300);
  }, 60_000);
});

describe('large batches', () => {
  const many = (count: number, extra: object = {}) => {
    const ids = Array.from({ length: count }, (_, i) => `n${i}`);
    const doc = row(ids, '');
    for (const id of ids) Object.assign(doc.nodes[id] as object, extra);
    return doc;
  };
  const time = (task: () => unknown) => {
    const started = performance.now();
    task();
    return performance.now() - started;
  };

  it('moves many layers for little more than one edit', () => {
    const doc = many(20_000);
    applyCommands(doc, [{ type: 'setName', name: 'warm' }]);
    const one = time(() => expect(outcome(doc, [set('n1', { x: 5 })])).toBe('applied'));
    const moves: Command[] = Array.from({ length: 500 }, (_, i) => ({
      type: 'move',
      id: `n${i}`,
      parent: null,
    }));
    const all = time(() => expect(outcome(doc, moves)).toBe('applied'));
    expect(all).toBeLessThan(3 * one + 500);
  }, 120_000);

  it('duplicates many layers carrying unknown fields quickly', () => {
    const doc = many(0) as any;
    doc.nodes.g = { ...box('g'), type: 'group', children: [] };
    delete doc.nodes.g.shape;
    doc.children = ['g'];
    for (let i = 0; i < 4000; i += 1) {
      doc.nodes[`s${i}`] = box(`s${i}`, { later: i });
      doc.nodes.g.children.push(`s${i}`);
    }
    const spent = time(() =>
      expect(outcome(doc, [{ type: 'duplicate', id: 'g' }])).toBe('applied'),
    );
    expect(spent).toBeLessThan(2500);
  }, 120_000);
});

describe('what a session hands out', () => {
  it('cannot be used to rewrite history or the document', () => {
    const session = createDesignSession(card());
    const result = session.apply([set('title', { textStyle: { fontSize: 20 } })]) as any;
    const { before, after } = result.changes[0];
    expect(() => {
      before.text = 'MUTATED';
    }).toThrow();
    expect(() => {
      after.textStyle.fontSize = 99;
    }).toThrow();
    expect(() => {
      (session.document.nodes.title as any).text = 'MUTATED';
    }).toThrow();
    expect(() => {
      (session.document.nodes.board as any).children.reverse();
    }).toThrow();
    (session.undoStack as any[]).length = 0;
    session.undo();
    expect(serializeDesign(session.document)).toBe(serializeDesign(card()));
  });

  it('refuses optional-marker keys on an unknown layer', () => {
    const doc = card() as any;
    doc.nodes.z = { ...box('z'), type: 'future', shape: undefined, locks: {} };
    delete doc.nodes.z.shape;
    doc.children = [...doc.children, 'z'];
    for (const key of ['name?', 'opacity?', 'locks?'])
      expect(outcome(doc, [set('z', { [key]: 1 })]), key).toBe('INVALID_COMMAND');
    expect(outcome(doc, [set('z', { name: 'ok' })])).toBe('applied');
  });
});
