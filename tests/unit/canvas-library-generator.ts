/**
 * Seeded pairs of library releases and designs that use them, and what every
 * plan between them has to keep. A failure names the seed that makes it again.
 */
import { createHash } from 'node:crypto';
import {
  type Library,
  type Plan,
  type PlanOptions,
  packLibrary,
  parseLibrary,
  planLibrary,
} from '../../src/canvas/library/index.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import { createDesignSession } from '../../src/design/commands/session.js';
import type { Command } from '../../src/design/commands/types.js';
import {
  type DesignDocument,
  type DesignNode,
  expandNode,
  type InstanceNode,
  parseDesign,
  serializeDesign,
} from '../../src/design/index.js';
import { subtreeIds } from '../../src/design/tree.js';
import { validateDesign } from '../../src/design/validate.js';

type Random = <T>(from: readonly T[]) => T;
interface Dice {
  pick: Random;
  int: (below: number) => number;
  chance: (p: number) => boolean;
}

function dice(seed: number): Dice {
  let state = seed >>> 0 || 1;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (below: number) => Math.floor(next() * below);
  return { int, chance: (p) => next() < p, pick: (from) => from[int(from.length)] as never };
}

const box = (x = 0, y = 0, width = 100, height = 40) => ({ x, y, width, height });
const FAMILIES = ['Serif One', 'Sans Two'];

function fontAsset(family: string, version: number, weight: number) {
  const bytes = Buffer.from(`wOF2${family}${version}`);
  return {
    mime: 'font/woff2',
    family,
    weight,
    fontStyle: 'normal',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    data: bytes.toString('base64'),
  };
}

function picture(version: number) {
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from([version])]);
  return {
    mime: 'image/png',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    data: bytes.toString('base64'),
  };
}

const nodes = (doc: DesignDocument) => Object.values(doc.nodes);
const components = (doc: DesignDocument) => nodes(doc).filter((n) => n.type === 'component');
const layers = (doc: DesignDocument) => nodes(doc).filter((n) => n.type !== 'component');

/** `doc` after `commands`, or `doc` itself when they are refused. */
const attempt = (doc: DesignDocument, commands: Command[]): DesignDocument => {
  const result = applyCommands(doc, commands);
  return result.ok ? result.document : doc;
};

const colour = (d: Dice) => d.pick(['#111111', '#222222', '#c00000', '#00c000']);

/** A weight written out, or named through a token that stands for another. */
const weight = (d: Dice, doc: DesignDocument) =>
  d.chance(0.6)
    ? {}
    : {
        fontWeight:
          doc.tokens?.heading && d.chance(0.6) ? { token: 'heading' } : d.pick([400, 700]),
      };

function newLayer(d: Dice, doc: DesignDocument, id: string): DesignNode {
  const tokens = Object.entries(doc.tokens ?? {});
  const of = (type: string) => tokens.filter(([, t]) => t.type === type).map(([name]) => name);
  const fill = () => [
    {
      kind: 'solid',
      color: of('color').length > 0 && d.chance(0.6) ? { token: d.pick(of('color')) } : colour(d),
    },
  ];
  const kind = d.pick(['shape', 'text', 'text', 'image', 'instance', 'group']);
  const base = {
    id,
    ...box(d.int(50), d.int(50)),
    ...(d.chance(0.4) ? { name: `n${d.int(2)}` } : {}),
  };
  if (kind === 'text') {
    const family =
      of('font').length > 0 && d.chance(0.4)
        ? { token: d.pick(of('font')) }
        : d.pick([...FAMILIES, 'serif']);
    return {
      ...base,
      type: 'text',
      text: `t${d.int(100)}`,
      textStyle: { fontFamily: family, ...weight(d, doc) },
    } as DesignNode;
  }
  const images = Object.entries(doc.assets ?? {}).filter(([, a]) => a.mime.startsWith('image/'));
  if (kind === 'image' && images.length > 0)
    return { ...base, type: 'image', asset: d.pick(images)[0] } as DesignNode;
  const others = components(doc);
  if (kind === 'instance' && others.length > 0)
    return { ...base, type: 'instance', component: d.pick(others).id } as DesignNode;
  if (kind === 'group') return { ...base, type: 'group', children: [] } as DesignNode;
  return { ...base, type: 'shape', shape: 'rectangle', fills: fill() } as DesignNode;
}

const containers = (doc: DesignDocument) =>
  nodes(doc).filter((n) => n.type === 'component' || n.type === 'group');

function sourceDesign(d: Dice): DesignDocument {
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'src',
      children: [],
      nodes: {},
      tokens: {
        brand: { type: 'color', value: colour(d), modes: { dark: colour(d) } },
        accent: { type: 'color', value: { token: 'brand' } },
        face: { type: 'font', value: d.pick(FAMILIES) },
        bold: { type: 'number', value: 700 },
        heading: { type: 'number', value: { token: 'bold' } },
      },
      assets: {
        f0: fontAsset('Serif One', 1, 400),
        f1: fontAsset('Sans Two', 1, 400),
        p0: picture(1),
      },
    }),
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  let doc = parsed.document;
  let serial = 0;
  for (let c = 0; c < 2 + d.int(3); c += 1)
    doc = attempt(doc, [
      {
        type: 'insert',
        parent: null,
        nodes: [{ id: `c${c}`, type: 'component', ...box(c * 200, 0), children: [] }],
      },
    ]);
  // A component defined inside another.
  if (d.chance(0.4))
    doc = attempt(doc, [
      {
        type: 'insert',
        parent: 'c0',
        nodes: [{ id: 'in', type: 'component', ...box(5, 5), children: [] }],
      },
    ]);
  for (let i = 0; i < 4 + d.int(8); i += 1) {
    serial += 1;
    doc = attempt(doc, [
      {
        type: 'insert',
        parent: d.pick(containers(doc)).id,
        nodes: [newLayer(d, doc, `l${serial}`)],
      },
    ]);
  }
  for (let i = 0; i < d.int(3); i += 1) doc = link(d, doc);
  const variants = components(doc);
  if (d.chance(0.3) && variants.length > 1)
    for (const [i, node] of variants.slice(0, 2).entries())
      doc = attempt(doc, [
        {
          type: 'set',
          id: node.id,
          props: {
            variant: {
              set: 'btn',
              values: [
                { axis: 'size', value: `s${i}` },
                ...(d.chance(0.5) ? [{ axis: 'state', value: d.pick(['idle', 'busy']) }] : []),
              ],
            },
          },
        },
      ]);
  return doc;
}

/** A link from one layer of a definition to another of the same one. */
function link(d: Dice, doc: DesignDocument): DesignDocument {
  const comps = components(doc);
  if (comps.length === 0) return doc;
  const inside = subtreeIds(doc, d.pick(comps).id).slice(1);
  if (inside.length < 2) return doc;
  const from = d.pick(inside);
  const to = d.pick(inside);
  return attempt(doc, [{ type: 'set', id: from, props: { links: [{ on: 'click', to }] } }]);
}

/** One change an author might make between two releases. */
function mutate(d: Dice, doc: DesignDocument, fresh: () => string): DesignDocument {
  const all = layers(doc);
  const layer = all.length > 0 ? d.pick(all) : undefined;
  const comps = components(doc);
  const tokens = Object.entries(doc.tokens ?? {});
  switch (d.int(15)) {
    case 0:
    case 1:
    case 2:
      // Between components, or deeper.
      return layer && containers(doc).length > 0
        ? attempt(doc, [{ type: 'move', id: layer.id, parent: d.pick(containers(doc)).id }])
        : doc;
    case 3:
      return comps.length > 1
        ? attempt(doc, [{ type: 'move', id: d.pick(comps).id, parent: d.pick(containers(doc)).id }])
        : doc;
    case 4: {
      const id = `c${fresh()}`;
      let next = attempt(doc, [
        {
          type: 'insert',
          parent: null,
          index: d.int(doc.children.length + 1),
          nodes: [{ id, type: 'component', ...box(0, 300), children: [] }],
        },
      ]);
      if (layer && d.chance(0.7))
        next = attempt(next, [{ type: 'move', id: layer.id, parent: id }]);
      return next;
    }
    case 5:
      return comps.length + all.length > 0
        ? attempt(doc, [{ type: 'delete', id: d.pick([...comps, ...all]).id }])
        : doc;
    case 6:
    case 7: {
      // Another id for the same layer, or another type under the same id.
      if (!layer || 'children' in layer) return doc;
      const parent = comps
        .concat(layers(doc) as never)
        .find((n) => 'children' in n && (n.children as string[]).includes(layer.id));
      if (!parent) return doc;
      const next = d.chance(0.5)
        ? ({ ...layer, id: `l${fresh()}`, part: layer.id } as DesignNode)
        : newLayer(d, doc, layer.id);
      return attempt(doc, [
        { type: 'delete', id: layer.id },
        { type: 'insert', parent: parent.id, nodes: [next] },
      ]);
    }
    case 8: {
      // Wrapped in a group.
      if (!layer) return doc;
      const parent = nodes(doc).find(
        (n) => 'children' in n && (n.children as string[]).includes(layer.id),
      );
      if (!parent) return doc;
      const id = `g${fresh()}`;
      return attempt(doc, [
        {
          type: 'insert',
          parent: parent.id,
          nodes: [{ id, type: 'group', ...box(), children: [] } as DesignNode],
        },
        { type: 'move', id: layer.id, parent: id },
      ]);
    }
    case 9: {
      if (tokens.length === 0) return doc;
      const [name, token] = d.pick(tokens);
      if (token.type === 'number') return doc;
      if (token.type !== 'color') {
        const value = d.pick(FAMILIES);
        return attempt(doc, [{ type: 'setToken', name, token: { type: 'font', value } }]);
      }
      const other = d.pick(tokens.filter(([n, t]) => n !== name && t.type === 'color'));
      const value = other && d.chance(0.4) ? { token: other[0] } : colour(d);
      const mode = d.pick(['dark', 'night', undefined]);
      return attempt(doc, [
        {
          type: 'setToken',
          name,
          token: { type: 'color', value, ...(mode ? { modes: { [mode]: colour(d) } } : {}) },
        },
      ]);
    }
    case 10: {
      if (d.chance(0.5) && tokens.length > 0)
        return attempt(doc, [{ type: 'setToken', name: d.pick(tokens)[0], token: null }]);
      return attempt(doc, [
        { type: 'setToken', name: `k${d.int(4)}`, token: { type: 'color', value: colour(d) } },
      ]);
    }
    case 11: {
      const id = d.pick(['f0', 'f1', 'f2', 'f2', 'p0', 'p1']);
      const value = id.startsWith('p')
        ? picture(2 + d.int(3))
        : fontAsset(id === 'f1' ? 'Sans Two' : 'Serif One', 2, id === 'f2' ? 700 : 400);
      return attempt(doc, [
        { type: 'setAsset', id, asset: d.chance(0.3) ? null : (value as never) },
      ]);
    }
    case 12:
      return layer
        ? attempt(doc, [
            {
              type: 'setLocks',
              id: layer.id,
              locks: d.chance(0.5) ? { content: true } : ({} as never),
            },
          ])
        : doc;
    case 13:
      return link(d, doc);
    default:
      return layer ? attempt(doc, [{ type: 'set', id: layer.id, props: { x: d.int(90) } }]) : doc;
  }
}

function packed(doc: DesignDocument, id: string, release: number): Library | undefined {
  const made = packLibrary(doc, { id, release, license: { spdx: 'MIT' } });
  if (!made.ok) return undefined;
  const read = parseLibrary(JSON.stringify(made.file));
  return read.ok ? read.library : undefined;
}

interface Step {
  from: Library;
  to: Library;
}

interface Scene {
  doc: DesignDocument;
  /** Updates to take in turn, and to take back in the reverse order. */
  steps: Step[];
  options: PlanOptions;
}

/** Releases of one library, each a few changes after the one before. */
function releases(d: Dice, id: string, count: number): Library[] | undefined {
  let serial = 100;
  const fresh = () => {
    serial += 1;
    return String(serial);
  };
  let source = sourceDesign(d);
  const out: Library[] = [];
  for (let release = 1; release <= count; release += 1) {
    if (release > 1) for (let i = 0; i < 1 + d.int(6); i += 1) source = mutate(d, source, fresh);
    const made = packed(source, id, release);
    if (!made) return undefined;
    out.push(made);
  }
  return out;
}

/** A design that uses one or two libraries, with its own layers, overrides and edits. */
export function scene(seed: number): Scene | undefined {
  const d = dice(seed);
  const ui = releases(d, 'ui', d.chance(0.4) ? 3 : 2);
  if (!ui) return undefined;
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'page',
      children: ['board'],
      nodes: { board: { id: 'board', type: 'artboard', ...box(0, 0, 800, 600), children: [] } },
      ...(d.chance(0.3)
        ? { tokens: { own: { type: 'color', value: '#ffffff', modes: { dark: '#000000' } } } }
        : {}),
    }),
  );
  if (!parsed.ok) throw new Error('no page');
  let doc = parsed.document;
  const acme = d.chance(0.35) ? releases(d, 'acme', 2) : undefined;
  const takeTokens = d.chance(0.2);
  for (const library of d.chance(0.5) ? [acme?.[0], ui[0]] : [ui[0], acme?.[0]]) {
    if (!library) continue;
    const plan = planLibrary(doc, library, {
      keepFonts: true,
      ...(takeTokens && d.chance(0.5) ? { takeTokens: true } : {}),
    });
    if (plan.document) doc = plan.document;
  }
  const steps: Step[] = [{ from: ui[0] as Library, to: ui[1] as Library }];
  if (acme) steps.splice(d.int(2), 0, { from: acme[0] as Library, to: acme[1] as Library });
  if (ui[2]) steps.push({ from: ui[1] as Library, to: ui[2] });
  const shown = components(doc);
  for (let i = 0; i < 1 + d.int(4) && shown.length > 0; i += 1) {
    const component = d.pick(shown).id;
    const id = `i${i}`;
    doc = attempt(doc, [
      {
        type: 'insert',
        parent: 'board',
        nodes: [{ id, type: 'instance', ...box(i * 90, 0), component } as DesignNode],
      },
    ]);
    const paths: Array<[string, DesignNode]> = [];
    const expanded = expandNode(doc, id);
    if (!expanded.ok) continue;
    const walk = (at: typeof expanded.root, path: string[]) => {
      for (const child of at.children) {
        const inner = [...path, child.node.id];
        paths.push([inner.join('/'), child.node]);
        walk(child, at.node.type === 'instance' || child.node.type === 'instance' ? inner : path);
      }
    };
    walk(expanded.root, []);
    for (let k = 0; k < d.int(3) && paths.length > 0; k += 1) {
      const [path, node] = d.pick(paths);
      const override = node.type === 'text' ? { text: `o${k}` } : { opacity: 0.5 };
      const held = doc.nodes[id] as InstanceNode;
      const props = path.includes('/')
        ? { nested: [...(held.nested ?? []).filter((e) => e.at !== path), { at: path, override }] }
        : { overrides: { ...held.overrides, [path]: override } };
      doc = attempt(doc, [{ type: 'set', id, props }]);
    }
  }
  // Layers of the design's own, which may name what a library brought.
  for (let i = 0; i < d.int(3); i += 1) {
    const layer = newLayer(d, doc, `own${i}`);
    if (layer.type !== 'group')
      doc = attempt(doc, [{ type: 'insert', parent: 'board', nodes: [layer] }]);
  }
  const taken = layers(doc).filter((n) => /^(?:ui|acme):/.test(n.id));
  if (d.chance(0.15) && taken.length > 0)
    doc = attempt(doc, [{ type: 'set', id: d.pick(taken).id, props: { x: 7 } }]);
  if (d.chance(0.1) && taken.length > 0)
    doc = attempt(doc, [{ type: 'setLocks', id: d.pick(taken).id, locks: { geometry: true } }]);
  const tokens = Object.keys(doc.tokens ?? {});
  if (d.chance(0.1) && tokens.includes('brand'))
    doc = attempt(doc, [
      { type: 'setToken', name: 'brand', token: { type: 'color', value: '#123456' } },
    ]);
  if (d.chance(0.4)) doc = attempt(doc, [{ type: 'setMode', mode: 'dark' }]);
  return {
    doc,
    steps,
    options: {
      ...(d.chance(0.4) ? { discardLocalEdits: true } : {}),
      ...(takeTokens ? { takeTokens: true } : {}),
      ...(d.chance(0.4) ? { keepFonts: true } : {}),
    },
  };
}

/** The design apart from what going back is documented not to restore. */
function lasting(doc: DesignDocument): string {
  const byPath = (list: Array<{ at: string }> | undefined) =>
    list && [...list].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const out = Object.fromEntries(
    Object.entries(doc.nodes).map(([id, node]) => {
      if (node.type !== 'instance') return [id, node];
      const { nested, orphaned, ...rest } = node as InstanceNode;
      return [
        id,
        {
          ...rest,
          ...(nested ? { nested: byPath(nested) } : {}),
          ...(orphaned ? { orphaned: byPath(orphaned) } : {}),
        },
      ];
    }),
  );
  return serializeDesign({
    ...doc,
    nodes: out,
    libraries: doc.libraries?.map(({ previous: _previous, ...use }) => use),
  } as unknown as DesignDocument);
}

/** Font families that layers on a design name, through tokens and modes too. */
function families(doc: DesignDocument): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>();
  const token = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const held = doc.tokens?.[name];
    for (const value of [held?.value, ...Object.values(held?.modes ?? {})])
      if (typeof value === 'string') out.add(value);
      else if (value && typeof value === 'object') token((value as { token: string }).token);
  };
  for (const node of Object.values(doc.nodes)) {
    const family = (node as { textStyle?: { fontFamily?: unknown } }).textStyle?.fontFamily;
    if (typeof family === 'string') out.add(family);
    else if (family) token((family as { token: string }).token);
  }
  return out;
}

const errors = (doc: DesignDocument) => validateDesign(doc).filter((d) => d.severity === 'error');

function check(before: DesignDocument, plan: Plan, seed: number, what: string): DesignDocument {
  const fail = (why: string): never => {
    throw new Error(`seed ${seed}, ${what}: ${why}`);
  };
  const after = plan.document as DesignDocument;
  if (errors(after).length > 0) fail(JSON.stringify(errors(after).slice(0, 3)));
  const applied = applyCommands(before, plan.commands);
  if (!applied.ok) return fail(applied.message);
  if (serializeDesign(applied.document) !== serializeDesign(after)) fail('preview differs');
  const session = createDesignSession(before);
  const start = serializeDesign(session.document);
  if (plan.commands.length > 0) {
    if (!session.apply(plan.commands).ok) fail('the session refused');
    session.undo();
    if (serializeDesign(session.document) !== start) fail('undo is not exact');
  }
  const { preview } = plan;
  for (const { kind, id } of preview.changed.removed) {
    if (kind === 'token' && after.tokens?.[id]) fail(`token ${id} listed as removed is there`);
    if (kind === 'asset' && after.assets?.[id]) fail(`asset ${id} listed as removed is there`);
  }
  if ((preview.modeCleared === true) !== (before.mode !== undefined && after.mode === undefined))
    fail('the mode changed unannounced');
  for (const { instance, at } of preview.overrides.orphaned)
    if (!(after.nodes[instance] as InstanceNode).orphaned?.some((e) => e.at === at))
      fail(`${instance} ${at} is not kept aside`);
  // Nothing in use loses its font.
  const had = new Set(Object.values(before.assets ?? {}).map((a) => a.family));
  const has = new Set(Object.values(after.assets ?? {}).map((a) => a.family));
  for (const family of families(after))
    if (had.has(family) && !has.has(family) && families(before).has(family))
      fail(`${family} lost its file`);
  return after;
}

export interface Tally {
  pairs: number;
  planned: number;
  returned: number;
  blocked: Record<string, number>;
  /** Rollbacks that used each documented difference. */
  excused: Record<string, number>;
}

export const emptyTally = (): Tally => ({
  pairs: 0,
  planned: 0,
  returned: 0,
  blocked: {},
  excused: {},
});

const count = (tally: Tally, kind: string) => {
  tally.excused[kind] = (tally.excused[kind] ?? 0) + 1;
};

/** Why a valid release may be refused: each names something the person can do. */
const ASKS = new Set(['LOCAL_EDITS', 'LOCKED', 'FONT_CONFLICT', 'ID_TAKEN']);

interface Taken {
  step: Step;
  before: DesignDocument;
  up: Plan;
}

/** Whether going back may leave a difference, and says why where it does. */
type Path = string[];

/** A list whose entries are known by name is compared by name, and for order. */
const nameOf = (entry: unknown): string | undefined => {
  if (!entry || typeof entry !== 'object') return undefined;
  const { id, name, at } = entry as { id?: unknown; name?: unknown; at?: unknown };
  const key = id ?? at ?? name;
  return typeof key === 'string' ? key : undefined;
};
const named = (value: unknown): Map<string, unknown> | undefined => {
  if (!Array.isArray(value) || value.some((entry) => nameOf(entry) === undefined)) return undefined;
  return new Map(value.map((entry) => [nameOf(entry) as string, entry]));
};

interface Difference {
  path: Path;
  was: string | undefined;
  is: string | undefined;
}

/** Every place where two designs differ. */
function differences(was: unknown, is: unknown, path: Path, out: Difference[]): Difference[] {
  if (JSON.stringify(was) === JSON.stringify(is)) return out;
  const [x, y] = [named(was), named(is)];
  if ((x || was === undefined) && (y || is === undefined)) {
    const left = x ?? new Map<string, unknown>();
    const right = y ?? new Map<string, unknown>();
    for (const key of new Set([...left.keys(), ...right.keys()]))
      differences(left.get(key), right.get(key), [...path, key], out);
    const shared = (from: Map<string, unknown>, other: Map<string, unknown>) =>
      [...from.keys()].filter((key) => other.has(key)).join();
    if (shared(left, right) !== shared(right, left))
      out.push({ path: [...path, '#order'], was: shared(left, right), is: shared(right, left) });
    return out;
  }
  const plain = (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (plain(was) && plain(is)) {
    const left = was as Record<string, unknown>;
    const right = is as Record<string, unknown>;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)]))
      differences(left[key], right[key], [...path, key], out);
    return out;
  }
  out.push({ path, was: JSON.stringify(was), is: JSON.stringify(is) });
  return out;
}

/** One difference that is documented, by the exact place it is allowed at. */
interface Excuse {
  kind: string;
  path: Path;
  /** What the design may hold there instead; anything, when absent. */
  allows?: (found: Difference) => boolean;
}

/** What the release itself has at a place in a design that took it. */
function inLibrary(library: Library, [of, id = '', ...rest]: Path): string | undefined {
  const lists = library as unknown as Record<string, Record<string, unknown> | undefined>;
  const own = id.startsWith(`${library.id}:`) ? id.slice(library.id.length + 1) : id;
  let value: unknown = lists[of as string]?.[of === 'nodes' ? own : id];
  for (const part of rest) value = (value as Record<string, unknown> | undefined)?.[part];
  return JSON.stringify(value);
}

const covers = (excuse: Path, path: Path) =>
  excuse.length <= path.length && excuse.every((part, i) => part === '*' || part === path[i]);

/** An entry of the design, and what each library's record says of it. */
const entry = (kind: string, of: 'tokens' | 'assets', id: string): Excuse[] => [
  { kind, path: [of, id] },
  { kind, path: ['libraries', '*', of, id] },
];

function notGivenBack(given: Map<string, string | undefined>, { path, was, is }: Difference) {
  const [of, id] = path[0] === 'libraries' ? path.slice(2) : path;
  if ((of !== 'tokens' && of !== 'assets') || id === undefined) return false;
  // A file left out of a library's record, or a token or share that stays.
  if (of === 'assets' ? is !== undefined : was !== undefined) return false;
  return [...given.keys()].some((key) => covers([of, id], JSON.parse(key) as Path));
}

function excuses({ step, before, up }: Taken, down: Plan, from: DesignDocument): Excuse[] {
  const out: Excuse[] = [];
  const asReleased = (found: Difference) => found.is === inLibrary(step.from, found.path);
  const given = (kind: string, of: 'tokens' | 'assets', id: string): Excuse[] => {
    const [at, recorded] = entry(kind, of, id) as [Excuse, Excuse];
    return [{ ...at, allows: asReleased }, recorded];
  };
  const after = down.document as DesignDocument;
  // What was deliberately given up does not come back.
  for (const { kind, id } of up.preview.localEdits)
    if (kind === 'token') out.push(...given('discarded-edit', 'tokens', id));
    else if (kind === 'asset') out.push(...given('discarded-edit', 'assets', id));
    else
      for (const node of new Set(
        [before, after].flatMap((doc) => (doc.nodes[id] ? subtreeIds(doc, id) : [])),
      ))
        out.push({ kind: 'discarded-edit', path: ['nodes', node], allows: asReleased });
  // A value of the design's own that was overwritten is not recorded, and is named.
  for (const name of down.preview.unreturned)
    out.push({
      kind: 'unreturned-token',
      path: ['tokens', name],
      // It stays exactly as it was when the rollback was asked for.
      allows: (found) =>
        found.is === inLibrary({ ...step.from, tokens: from.tokens } as Library, found.path),
    });
  // A font file the update brought stays when the design asks for what it gives
  // and had no file for that, and it is listed.
  const face = (a: { family?: unknown; weight?: unknown }) => `${a.family} ${a.weight}`;
  const had = new Set(Object.values(before.assets ?? {}).map(face));
  const assets = after.assets ?? {};
  for (const { kind, id } of down.preview.missing)
    if (kind === 'asset' && !before.assets?.[id] && assets[id] && !had.has(face(assets[id])))
      out.push(...entry('face-stays', 'assets', id));
  // A token the older release defines and the design did not have before the
  // update: it arrives, and is listed.
  for (const { kind, id } of [...down.preview.changed.added, ...down.preview.changed.modified])
    if (kind === 'token' && !before.tokens?.[id]) out.push(...given('token-arrives', 'tokens', id));
  // A file the older release cannot give back is listed, and one can come back
  // under the other library's id for it.
  const content = (a: unknown) => JSON.stringify(a);
  const listed = new Set(
    down.preview.missing.flatMap(({ kind, id }) => (kind === 'asset' ? [id] : [])),
  );
  for (const [id, asset] of Object.entries(before.assets ?? {})) {
    if (content(asset) === content(assets[id])) continue;
    if (listed.has(id)) out.push(...entry('file-lost', 'assets', id));
    const other = Object.keys(assets).find(
      (held) => !before.assets?.[held] && content(assets[held]) === content(asset),
    );
    if (other)
      out.push(...entry('file-renamed', 'assets', id), ...entry('file-renamed', 'assets', other));
  }
  // Once a layer has moved, two places may show it, and going back cannot tell
  // which one an override came from: it is kept aside and listed. The same when
  // one of those places is a component defined inside the definition: the
  // override stays on the layer where the path still finds it.
  const moved = up.preview.overrides.kept.filter(({ instance, at }) => {
    const node = before.nodes[instance] as InstanceNode | undefined;
    return !node?.overrides?.[at] && !node?.nested?.some((e) => e.at === at);
  });
  if (moved.length === 0) return out;
  const inner = new Set(
    components(after)
      .filter((n) =>
        nodes(after).some((p) => (p as { children?: string[] }).children?.includes(n.id)),
      )
      .flatMap((n) => subtreeIds(after, n.id).slice(1)),
  );
  for (const { instance } of [
    ...down.preview.overrides.orphaned,
    ...down.preview.overrides.kept.filter((e) => inner.has(e.at)),
  ])
    for (const where of ['overrides', 'nested', 'orphaned'])
      out.push({ kind: 'moved-override', path: ['nodes', instance, where] });
  return out;
}

export function runPair(seed: number, tally: Tally): void {
  const made = scene(seed);
  if (!made) return;
  tally.pairs += 1;
  const { options, steps } = made;
  let doc = made.doc;
  const done: Taken[] = [];
  for (const [n, step] of steps.entries()) {
    const what = `update ${n + 1}`;
    const up = planLibrary(doc, step.to, options);
    if (up.blocked) {
      const code = up.blocked.code;
      tally.blocked[code] = (tally.blocked[code] ?? 0) + 1;
      if (!ASKS.has(code)) throw new Error(`seed ${seed}: ${what} ${code} ${up.blocked.message}`);
      break;
    }
    done.push({ step, before: doc, up });
    doc = check(doc, up, seed, what);
  }
  if (done.length === 0) return;
  tally.planned += 1;
  let exact = true;
  // What an earlier rollback was excused is still so under the ones before it.
  const given = new Map<string, string | undefined>();
  for (let n = done.length - 1; n >= 0; n -= 1) {
    const taken = done[n] as Taken;
    const what = `rollback ${n + 1}`;
    // Only the last update of a library is recorded, so only that one is
    // promised to be taken back exactly.
    const held = doc.libraries?.find((use) => use.id === taken.step.from.id);
    const recorded = held?.previous?.release === taken.step.from.release;
    // Going back is not the time to take more of the design's own tokens.
    const { takeTokens: _taking, ...rest } = options;
    const down = planLibrary(doc, taken.step.from, { ...rest, rollback: true });
    if (down.blocked) {
      if (!ASKS.has(down.blocked.code))
        throw new Error(`seed ${seed}: ${what} ${down.blocked.code} ${down.blocked.message}`);
      return;
    }
    const older = held !== undefined && held.release !== taken.step.from.release && !recorded;
    if (down.preview.inexact.includes('older-than-record') !== older)
      throw new Error(`seed ${seed}: ${what} is wrong about being older than the record`);
    const asked = doc;
    doc = check(doc, down, seed, what);
    // Past one that was not exact, only that the plans hold together is checked.
    // What lies further back is not recorded, so nothing is promised of it.
    if (!recorded) {
      count(tally, 'older-than-record');
      break;
    }
    const allowed = excuses(taken, down, asked);
    const used = new Set<string>();
    const left: Difference[] = [];
    for (const found of differences(
      JSON.parse(lasting(taken.before)),
      JSON.parse(lasting(doc)),
      [],
      [],
    )) {
      const where = JSON.stringify(found.path);
      const excuse = allowed.find(
        (held) => covers(held.path, found.path) && (held.allows?.(found) ?? true),
      );
      if (excuse) used.add(excuse.kind);
      else if (given.has(where) && given.get(where) === found.is) used.add('carried');
      // What was not given back stays a library's to account for: its share of a
      // file, or of a value another library overwrote.
      else if (notGivenBack(given, found)) used.add('carried-share');
      else left.push(found);
      given.set(where, found.is);
    }
    for (const kind of used) count(tally, kind);
    exact &&= used.size === 0;
    const first = left[0];
    if (first)
      throw new Error(
        `seed ${seed}: ${what} does not restore $.${first.path.join('.')}: ${first.was} became ${first.is} (excused: ${[...used].join()})`,
      );
  }
  if (exact) tally.returned += 1;
}
