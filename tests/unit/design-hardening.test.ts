// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into nodes and build hostile documents.
import { describe, expect, it } from 'vitest';
import {
  applyCommands,
  type Command,
  createDesignSession,
  DESIGN_LIMITS,
  type DesignDocument,
  expandNode,
  parseDesign,
  saveDesign,
  serializeDesign,
  validateDesign,
} from '../../src/design/index.js';
import { createMemoryBackend } from '../../src/document/local-history.js';
import { card } from './design-fixture.js';

const box = { x: 0, y: 0, width: 1, height: 1 };
const doc = (mutate: (d: any) => void = () => {}): any => {
  const value = structuredClone(card()) as any;
  mutate(value);
  return value;
};
const parse = (mutate: (d: any) => void) => parseDesign(JSON.stringify(doc(mutate)));
const codes = (mutate: (d: any) => void) =>
  parse(mutate)
    .diagnostics.filter((d) => d.severity === 'error')
    .map((d) => d.code);
const run = (document: DesignDocument, commands: Command[], allowLockChanges = true) =>
  applyCommands(document, commands, { allowLockChanges });
const code = (result: any) => (result.ok ? 'applied' : result.code);
const insert = (node: any, parent: string | null = 'board'): Command => ({
  type: 'insert',
  parent,
  nodes: [node],
});

describe('accepted means it can be saved and reopened', () => {
  it('bounds the canonical text, not only the source', () => {
    const point = { x: 123456.125, y: 123456.125 };
    const big = doc((d) => {
      for (let i = 0; i < 34; i += 1) {
        d.nodes[`p${i}`] = {
          id: `p${i}`,
          type: 'path',
          ...box,
          subpaths: [{ closed: false, points: Array(20_000).fill(point) }],
        };
        d.nodes.board.children.push(`p${i}`);
      }
    });
    const source = JSON.stringify(big);
    expect(source.length).toBeLessThan(DESIGN_LIMITS.sourceLength);
    const parsed = parseDesign(source);
    expect(!parsed.ok && parsed.diagnostics[0]?.code).toBe('DESIGN_BOUNDS');
  }, 60_000);

  it('measures the canonical text exactly at the limit', () => {
    const filled = (length: number) =>
      doc((d) => {
        d.filler = [] as string[];
        let left = length - serializeDesign(d).length;
        while (left > 0) {
          const take = Math.min(left, 1_000_000);
          d.filler.push('é"\n'.repeat(1) + 'a'.repeat(Math.max(0, take - 14)));
          left = length - serializeDesign(d).length;
        }
      });
    const near = filled(DESIGN_LIMITS.sourceLength);
    const length = serializeDesign(near).length;
    expect(Math.abs(length - DESIGN_LIMITS.sourceLength)).toBeLessThan(32);
    expect(parseDesign(JSON.stringify(near)).ok).toBe(length <= DESIGN_LIMITS.sourceLength);
    near.name = 'x'.repeat(64);
    expect(parseDesign(JSON.stringify(near)).ok).toBe(false);
  }, 60_000);

  it('refuses a command whose result would be nested too deeply to reopen', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 40; i += 1) deep = [deep];
    const result = run(card(), [set('title', { alt: deep })]);
    expect(result.ok).toBe(false);
    expect(
      codes((d) => {
        d.later = deep;
      }),
    ).toContain('DESIGN_BOUNDS');
    const direct = validateDesign(
      doc((d) => {
        d.later = deep;
      }),
    );
    expect(direct.map((d) => d.code)).toContain('DESIGN_BOUNDS');
  });

  it('does not parse instances quadratically', () => {
    const many = doc((d) => {
      for (let i = 0; i < 8000; i += 1) {
        d.nodes[`l${i}`] = { id: `l${i}`, type: 'shape', shape: 'ellipse', ...box };
        d.nodes.badge.children.push(`l${i}`);
        d.nodes[`u${i}`] = { id: `u${i}`, type: 'instance', ...box, component: 'badge' };
        d.nodes.board2.children.push(`u${i}`);
      }
    });
    const source = JSON.stringify(many);
    const started = performance.now();
    const parsed = parseDesign(source);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(!parsed.ok && parsed.diagnostics[0]?.code).toBe('DESIGN_BOUNDS');
  }, 60_000);

  it('bounds component nesting instead of overflowing the stack', () => {
    const chain = doc((d) => {
      for (let i = 0; i < 12_000; i += 1) {
        const inner = i === 0 ? 'badge' : `c${i - 1}`;
        d.nodes[`c${i}`] = { id: `c${i}`, type: 'component', ...box, children: [`n${i}`] };
        d.nodes[`n${i}`] = { id: `n${i}`, type: 'instance', ...box, component: inner };
        // Deepest first, so the walk cannot lean on results memoised for shallower ones.
        d.children.unshift(`c${i}`);
      }
    });
    const parsed = parseDesign(JSON.stringify(chain));
    expect(!parsed.ok && parsed.diagnostics[0]?.code).toBe('DESIGN_BOUNDS');
  }, 60_000);

  it('returns a result for hostile values instead of throwing', () => {
    const trap = { toString: 1 };
    expect(
      codes((d) => {
        d.nodes.title.type = trap;
      }),
    ).not.toEqual([]);
    expect(
      codes((d) => {
        d.assets.img.mime = trap;
      }),
    ).not.toEqual([]);
    expect(
      run(card(), [
        { type: 'setAsset', id: 'x', asset: { mime: trap, sha256: '', size: 0 } as any },
      ]).ok,
    ).toBe(false);
    expect(run(card(), [{ type: trap } as any]).ok).toBe(false);
    expect(run(card(), [{ type: 'delete', id: trap } as any]).ok).toBe(false);
    const cyclic: any = {};
    cyclic.self = cyclic;
    expect(code(run(card(), [set('title', { textStyle: cyclic })]))).toBe('INVALID_COMMAND');
    expect(code(run(card(), [set('title', { textStyle: new Date() })]))).toBe('INVALID_COMMAND');
  });

  it('refuses numbers that cannot be written back', () => {
    for (const value of ['1e400', '-1e999']) {
      const source = JSON.stringify(
        doc((d) => {
          d.later = 424242;
        }),
      ).replace('424242', value);
      expect(parseDesign(source).ok).toBe(false);
    }
  });

  it('keeps messages and paths short', () => {
    const long = 'k'.repeat(1_000_000);
    const result = parse((d) => {
      d.nodes.title[long] = 1;
      d.nodes.mark.fills[0].color = { token: long };
      d.nodes.back.type = long;
      d.nodes.use.component = long;
    });
    for (const d of result.diagnostics) expect(d.message.length + d.path.length).toBeLessThan(500);
  });

  it('reports duplicate keys instead of keeping the last one', () => {
    const source = JSON.stringify(card()).replace('"nodes":{', '"nodes":{"title":{},');
    const parsed = parseDesign(source);
    expect(!parsed.ok && parsed.diagnostics[0]?.message).toMatch(/duplicate key/);
    expect(
      parseDesign(source.replace('"nodes":{"title":{},', '"nodes":{"ti\\u0074le":{},')).ok,
    ).toBe(false);
  });
});

function set(id: string, props: Record<string, unknown>): Command {
  return { type: 'set', id, props };
}

describe('unknown nodes', () => {
  const sticker = { id: 'new', type: 'txt', ...box };
  const preserved = () =>
    parse((d) => {
      d.nodes.back = { ...d.nodes.back, type: 'sticker', links: [] };
    });
  const opened = () => {
    const parsed = preserved();
    if (!parsed.ok) throw new Error('fixture');
    return parsed.document;
  };

  it('cannot be inserted', () => {
    expect(code(run(card(), [insert(sticker)], false))).toBe('INVALID_COMMAND');
    expect(code(run(card(), [insert(sticker)]))).toBe('INVALID_COMMAND');
  });

  it('can be deleted or unlocked by a permitted person only', () => {
    for (const id of ['back', 'board2']) {
      const commands: Command[] = [{ type: 'delete', id }, set('title', { links: [] })];
      expect(code(run(opened(), commands, false))).toBe('LOCKED');
      expect(code(run(opened(), commands))).toBe('applied');
    }
    expect(code(run(opened(), [set('back', { x: 5 })]))).toBe('LOCKED');
    const unlocked = run(opened(), [{ type: 'setLocks', id: 'back', locks: {} }]);
    if (!unlocked.ok) throw new Error(unlocked.message);
    expect(code(run(unlocked.document, [set('back', { x: 5 })], false))).toBe('applied');
    expect(code(run(unlocked.document, [set('back', { emoji: 'x' })]))).toBe('INVALID_COMMAND');
    const again = parseDesign(serializeDesign(unlocked.document));
    expect(again.ok && code(run(again.document, [set('back', { x: 6 })], false))).toBe('applied');
  });
});

describe('format policy for unknown fields', () => {
  const future = () =>
    parse((d) => {
      d.nodes.title.blend = 'multiply';
      d.nodes.title.textStyle.kerning = 2;
      d.tokens.ink.note = 'n';
    });

  it('preserves them with a warning and lets other edits through', () => {
    const parsed = future();
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
    expect(parsed.diagnostics.map((d) => d.code)).toEqual(Array(3).fill('DESIGN_UNKNOWN'));
    const moved = run(parsed.document, [
      set('title', { x: 3 }),
      { type: 'duplicate', id: 'title' },
    ]);
    expect(moved.ok && (moved.document.nodes.title as any).blend).toBe('multiply');
    const style = (parsed.document.nodes.title as any).textStyle;
    expect(
      code(run(parsed.document, [set('title', { textStyle: { ...style, fontSize: 20 } })])),
    ).toBe('applied');
  });

  it('never lets a command write them', () => {
    const parsed = future();
    if (!parsed.ok) throw new Error('fixture');
    for (const command of [
      set('title', { blend: 'screen' }),
      set('mark', { blend: 'multiply', radius: 1, invented: 1 }),
      set('title', { textStyle: { kerning: 3 } }),
      insert({ id: 'n', type: 'shape', shape: 'ellipse', ...box, invented: true }),
      { type: 'setToken', name: 'spare', token: { type: 'number', value: 1, invented: 1 } } as any,
    ])
      expect(code(run(parsed.document, [command]))).toBe('INVALID_COMMAND');
  });

  it('still scans them for unsafe keys', () => {
    expect(
      codes((d) => {
        d.nodes.title.later = { innerHTML: 'x' };
      }),
    ).toContain('DESIGN_UNSAFE');
    expect(
      codes((d) => {
        d.tokens.ink.later = { script: 'x' };
      }),
    ).toContain('DESIGN_UNSAFE');
    expect(
      codes((d) => {
        d.nodes.back = { ...d.nodes.back, type: 'sticker', overrides: [{ innerHTML: 'x' }] };
      }),
    ).toContain('DESIGN_UNSAFE');
  });
});

describe('references and values', () => {
  it('validates the runs an instance ends up showing', () => {
    const base = (d: any) => {
      d.nodes.label.runs = [{ start: 0, end: 3, textStyle: {} }];
    };
    const short = parse((d) => {
      base(d);
      d.nodes.use.overrides = { label: { text: 'a' } };
    });
    if (!short.ok) throw new Error('inherited runs are dropped when text is overridden');
    expect((expandNode(short.document, 'use') as any).root.children[0].node.runs).toBeUndefined();
    expect(
      codes((d) => {
        base(d);
        d.nodes.use.overrides = { label: { runs: [{ start: 50, end: 2, textStyle: {} }] } };
      }),
    ).toContain('DESIGN_INVALID');
    expect(
      codes((d) => {
        d.nodes.use.overrides = { badge: { opacity: 0 } };
      }),
    ).toContain('DESIGN_MISSING_REF');
  });

  it('range-checks what a number token resolves to', () => {
    for (const props of [
      { textStyle: { fontSize: { token: 'n' } } },
      { textStyle: { fontWeight: { token: 'n' } } },
      { strokes: [{ paint: { kind: 'solid', color: '#000' }, width: { token: 'n' } }] },
    ]) {
      const commands: Command[] = [
        { type: 'setToken', name: 'n', token: { type: 'number', value: -5 } },
        set('title', props),
      ];
      expect(code(run(card(), commands))).toBe('INVALID_DOCUMENT');
    }
  });

  it('keeps token references closed and images on image assets', () => {
    expect(
      codes((d) => {
        d.nodes.mark.fills[0].color = { token: 'brand', anything: 'x' };
      }),
    ).toContain('DESIGN_INVALID');
    const font = { mime: 'font/woff2', sha256: 'a'.repeat(64), size: 4 };
    expect(
      codes((d) => {
        d.assets.f = font;
        d.nodes.photo.asset = 'f';
      }),
    ).toContain('DESIGN_INVALID');
    expect(
      codes((d) => {
        d.assets.f = font;
        d.nodes.chart.preview = 'f';
      }),
    ).toContain('DESIGN_INVALID');
    expect(
      codes((d) => {
        d.assets.f = font;
        d.nodes.use.overrides = { label: { asset: 'f' } };
      }),
    ).toContain('DESIGN_INVALID');
  });

  it('accepts only relative safe widget documents', () => {
    const check = (value: string) =>
      codes((d) => {
        d.nodes.chart.ref.document = value;
      });
    for (const bad of [
      ' https://a',
      'https://a',
      'ht\ttps://a',
      '\thttps://a',
      '//a',
      '\\\\a\\b',
      '/a',
      '..',
      'a/../b',
      './a',
      'a//b',
      'a b',
      'a%2e%2e',
      'data:x',
      '',
    ])
      expect(check(bad), JSON.stringify(bad)).toContain('DESIGN_INVALID');
    for (const good of ['a..b', 'report.yaml', 'docs/q3-report.json', 'báo-cáo.yaml', 'n-1f3a'])
      expect(check(good), good).toEqual([]);
  });
});

describe('optional sections and fields set to null', () => {
  it('are refused, or the design can still be hashed and saved', async () => {
    const base = card() as any;
    base.name = 'n';
    const paths: string[][] = [['tokens'], ['assets'], ['name']];
    const walk = (value: any, path: string[]) => {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        paths.push([...path, key]);
        walk(child, [...path, key]);
      }
    };
    walk(base, []);
    for (const id of Object.keys(base.nodes))
      for (const key of ['name', 'fills', 'locks', 'links', 'layout', 'children', 'motion'])
        paths.push(['nodes', id, key]);
    for (const path of paths) {
      const doc = structuredClone(base);
      let at = doc;
      for (const key of path.slice(0, -1)) at = at[key];
      at[path[path.length - 1] as string] = null;
      const parsed = parseDesign(JSON.stringify(doc));
      if (!parsed.ok) continue;
      expect(() => createDesignSession(parsed.document).hash, path.join('.')).not.toThrow();
      const saved = await saveDesign(createMemoryBackend(), parsed.document, {
        baseRevision: null,
        actor: { kind: 'person' },
        at: '2026-01-01T00:00:00.000Z',
      });
      expect(saved.ok, path.join('.')).toBe(true);
    }
    // Nothing refers to a section here, so only the null itself can be refused.
    const bare = { format: 'akdesign', version: 1, id: 'd', children: [], nodes: {} };
    for (const key of ['tokens', 'assets', 'name'])
      expect(parseDesign(JSON.stringify({ ...bare, [key]: null })).ok, key).toBe(false);
  }, 60_000);
});

describe('malformed trees, runs and token maps', () => {
  const parse = (change: (doc: any) => void) => {
    const doc = structuredClone(card()) as any;
    change(doc);
    return parseDesign(JSON.stringify(doc));
  };
  const errors = (result: ReturnType<typeof parseDesign>) =>
    result.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);

  it('refuses children on a layer type that cannot hold any', () => {
    const result = parse((d) => {
      d.nodes.title.children = ['mark'];
      d.nodes.panel.children = ['title', 'photo'];
    });
    expect(result.ok).toBe(false);
    expect(errors(result)).toContain('DESIGN_TREE');
  });

  it('answers a hostile child entry with diagnostics', () => {
    const hostile = { toString: null, valueOf: null };
    expect(parse((d) => d.children.push(hostile)).ok).toBe(false);
    expect(parse((d) => d.nodes.panel.children.push(hostile)).ok).toBe(false);
  });

  it('takes whole run offsets only', () => {
    const run = [{ start: 0.5, end: 1.25, textStyle: {} }];
    expect(parse((d) => Object.assign(d.nodes.title, { runs: run })).ok).toBe(false);
    expect(
      parse((d) => Object.assign(d.nodes.use, { overrides: { label: { runs: run } } })).ok,
    ).toBe(false);
  });

  it('stops at the token limit instead of walking every chain', () => {
    const tokens: Record<string, object> = {};
    for (let i = 0; i < 120_000; i += 1)
      tokens[`t${i}`] = { type: 'number', value: { token: `t${i + 1}` } };
    tokens.t120000 = { type: 'number', value: 1 };
    const source = JSON.stringify({ ...card(), tokens });
    const started = performance.now();
    const result = parseDesign(source);
    expect(errors(result)).toEqual(['DESIGN_BOUNDS']);
    expect(performance.now() - started).toBeLessThan(3000);
  }, 120_000);
});
