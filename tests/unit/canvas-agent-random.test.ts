/**
 * Random batches under random grants, shared definitions and restricted classes
 * included. Whatever is accepted is checked here against the files themselves,
 * without the service's own judgement. The seed is fixed, so a failure repeats.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { resolveScene } from '../../src/canvas/render/resolved.js';
import { createFontRegistry, documentFonts } from '../../src/canvas/text/fonts.js';
import { nodeDecompressors } from '../../src/canvas/text/node-fonts.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import { ASPECT_FIELDS } from '../../src/design/commands/aspects.js';
import type { Command } from '../../src/design/commands/types.js';
import { parentIndex, subtreeIds } from '../../src/design/tree.js';
import type { DesignDocument, DesignNode, InstanceNode } from '../../src/design/types.js';
import { canonicalStringify, type JsonValue } from '../../src/json.js';
import { cardDesign, type Workspace, workspace } from './canvas-agent-fixture.js';

const FILE = 'cards.akdesign';
const CLASSES = ['content', 'style', 'geometry'] as const;

let open: Workspace | undefined;
afterEach(() => open?.close());

/** mulberry32. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const some = <T>(list: readonly T[]) => list.filter(() => next() < 0.5);
  return { next, pick, some };
}
type Random = ReturnType<typeof random>;

const LAYERS = [
  'card',
  'title',
  'body',
  'note',
  'heading',
  'caption',
  'stack',
  'badge',
  'chip-label',
];

function op({ pick, next }: Random, document: DesignDocument): Command {
  const id = pick(LAYERS);
  const node = document.nodes[id] as DesignNode;
  const props = pick<Record<string, unknown>>([
    { x: pick([0, 16, 40, 300]) },
    { height: pick([24, 40, 120]) },
    { width: pick([60, 240, 420]) },
    { opacity: pick([0.5, 1]) },
    { hidden: true },
    { name: 'Renamed' },
    { shadows: [{ x: pick([-40, 40]), y: 0, blur: 0, spread: pick([0, 8]), color: '#000000' }] },
    { fills: [], strokes: [{ paint: { kind: 'solid', color: '#000000' }, width: 4 }] },
    ...(node.type === 'text' ? [{ text: pick(['A', 'A much longer line of words']) }] : []),
  ]);
  if (next() < 0.2) return carried({ pick, next }, document, id);
  const roll = next();
  if (roll < 0.55) return { type: 'set', id, props };
  if (roll < 0.65) return { type: 'duplicate', id };
  if (roll < 0.69)
    return { type: 'move', id, parent: parentIndex(document).get(id) ?? null, index: 0 };
  if (roll < 0.76)
    return {
      type: 'setToken',
      name: pick(['brand', 'surface', 'ink']),
      token: { type: 'color', value: '#336699' },
    };
  const parent = parentIndex(document).get(id) ?? null;
  return { type: 'delete', id, parent } as unknown as Command;
}

const ENTRY = [
  { text: 'Hot' },
  { fills: [{ kind: 'solid' as const, color: '#ff0000' }] },
  { x: 30 },
  { opacity: 0.5 },
];

/**
 * What one command can bring along with it: the entries an instance holds for
 * layers of other definitions, or a copy of a layer under a new id.
 */
function carried(
  { pick, next }: Pick<Random, 'pick' | 'next'>,
  document: DesignDocument,
  id: string,
): Command {
  const override = pick(ENTRY);
  const at = [{ at: pick(['inner/chip-label', 'inner']), override }];
  const parent = pick(['card', 'note', 'stack', 'board']);
  const holder = parent === 'note' ? 'board' : parent;
  const roll = next();
  if (roll < 0.3) {
    const entries = next() < 0.5 ? { nested: at } : { orphaned: at };
    const box = { x: pick([0, 140]), y: pick([150, 190]), width: 140, height: 40 };
    const node = { id: 'made', type: 'instance', component: 'tile', ...box, ...entries };
    return { type: 'insert', parent: holder, nodes: [node as DesignNode] };
  }
  if (roll < 0.55)
    return { type: 'set', id: 'badge', props: { overrides: { 'chip-label': override } } };
  const source = document.nodes[id] as DesignNode;
  if ('children' in source) return { type: 'duplicate', id };
  const node = { ...source, id: 'copy', ...pick([{}, { x: 3 }, { locks: {} }]) };
  return { type: 'insert', parent: holder, nodes: [node as DesignNode] };
}

/** A batch; a delete is followed by the same layer, changed, under its old id. */
function batch(rand: Random, document: DesignDocument): Command[] {
  const out: Command[] = [];
  const size = 1 + Math.floor(rand.next() * 3);
  for (let i = 0; i < size; i += 1) {
    const next = op(rand, document);
    if (next.type !== 'delete') {
      out.push(next);
      continue;
    }
    const node = document.nodes[next.id] as DesignNode;
    const parent = (next as unknown as { parent: string }).parent;
    if ('children' in node || node.type === 'instance') continue;
    const held = (document.nodes[parent] as unknown as { children: string[] }).children;
    const changed = rand.pick<object>([{}, { opacity: 0.5 }, { name: 'Again' }, { x: 3 }]);
    out.push(
      { type: 'delete', id: next.id },
      { type: 'insert', parent, nodes: [{ ...node, ...changed }], index: held.indexOf(next.id) },
    );
  }
  return out;
}

/** JSON with sorted keys: a saved file may order them another way. */
const stable = (value: unknown) =>
  canonicalStringify(JSON.parse(JSON.stringify(value ?? null)) as JsonValue);

function looks(document: DesignDocument): Map<string, string> {
  const fonts = createFontRegistry(documentFonts(document, nodeDecompressors).faces);
  const scene = resolveScene(document, fonts);
  return new Map(
    [...scene.items].map(([key, item]) => {
      const { x, y, width, height, matrix } = item.shown;
      const { children: _, ...node } = item.node as unknown as Record<string, unknown>;
      return [key, stable([x, y, width, height, matrix, node])];
    }),
  );
}

const classOf = (field: string) =>
  CLASSES.find((name) => (ASPECT_FIELDS[name] as readonly string[]).includes(field));

/** The overrides an instance holds, as pairs of a path and what it sets. */
function entries(node: DesignNode | undefined): Array<[string, object]> {
  if (node?.type !== 'instance') return [];
  const { overrides, nested, orphaned } = node as InstanceNode;
  return [
    ...Object.entries(overrides ?? {}),
    ...[...(nested ?? []), ...(orphaned ?? [])].map((entry): [string, object] => [
      entry.at,
      entry.override,
    ]),
  ];
}

/** The card design with a component that holds a chip, and a locked label. */
function design(): DesignDocument {
  const document = cardDesign();
  document.children.push('tile');
  Object.assign(document.nodes, {
    tile: {
      id: 'tile',
      type: 'component',
      x: 1900,
      y: 0,
      width: 140,
      height: 50,
      children: ['inner'],
    },
    inner: { id: 'inner', type: 'instance', component: 'chip', x: 0, y: 0, width: 120, height: 32 },
  });
  (document.nodes['chip-label'] as DesignNode).locks = { content: true };
  return document;
}

/** Every way `after` breaks what the grant promised. */
function broken(
  before: DesignDocument,
  after: DesignDocument,
  ops: Command[],
  grant: { objectIds: string[]; classes: string[]; shared: string[] },
): string[] {
  const out: string[] = [];
  const ids = new Set(grant.objectIds.flatMap((id) => subtreeIds(before, id)));
  const sharedNodes = new Set(
    grant.shared.filter((s) => !s.startsWith('token:')).flatMap((s) => subtreeIds(before, s)),
  );
  // Layers of a definition that is not granted stay out, whatever was named.
  for (const id of subtreeIds(before, 'chip')) if (!sharedNodes.has(id)) ids.delete(id);
  for (const id of sharedNodes) ids.add(id);
  // Entries for layers of other definitions, new or changed: each field needs
  // its class, and the content lock of the label holds through them.
  for (const [id, node] of Object.entries(after.nodes)) {
    const earlier = new Set(entries(before.nodes[id]).map(stable));
    for (const [at, override] of entries(node)) {
      if (earlier.has(stable([at, override]))) continue;
      for (const field of Object.keys(override)) {
        const name = classOf(field);
        if (!name || !grant.classes.includes(name)) out.push(`${id} ${at} ${field} class`);
        if (name === 'content' && at.endsWith('chip-label')) out.push(`${id} ${at} locked`);
      }
    }
  }
  for (const [id, node] of Object.entries(before.nodes)) {
    const is = after.nodes[id] as unknown as Record<string, unknown> | undefined;
    const was = node as unknown as Record<string, unknown>;
    if (stable(is?.locks) !== stable(was.locks) && was.locks) out.push(`${id} lock`);
    for (const field of new Set([...Object.keys(was), ...Object.keys(is ?? {})])) {
      if (field === 'children' || stable(was[field]) === stable(is?.[field])) continue;
      // Judged entry by entry above.
      if (is && ids.has(id) && ['overrides', 'nested', 'orphaned'].includes(field)) continue;
      if (!ids.has(id)) out.push(`${id} stored ${field} outside the grant`);
      else if (is) {
        const name = classOf(field);
        if (!name || !grant.classes.includes(name)) out.push(`${id} ${field} class`);
      }
    }
  }
  for (const name of Object.keys(before.tokens ?? {}))
    if (
      stable(before.tokens?.[name]) !== stable(after.tokens?.[name]) &&
      !grant.shared.includes(`token:${name}`)
    )
      out.push(`token ${name}`);
  // Outside the grant, a layer looks as it did, or exactly as the changes to
  // the granted definitions alone make it look.
  const shared = ops.filter((command) => {
    if (command.type === 'setToken') return grant.shared.includes(`token:${command.name}`);
    if (command.type === 'insert') return sharedNodes.has(command.parent as string);
    return 'id' in command && sharedNodes.has(command.id as string);
  });
  const alone = applyCommands(before, shared, { allowLockChanges: true });
  if (!alone.ok) throw new Error(alone.message);
  const [was, is, only] = [looks(before), looks(after), looks(alone.document)];
  for (const [key, value] of was) {
    const owner = key.split('/')[0] as string;
    if (ids.has(owner)) continue;
    if (is.get(key) !== value && is.get(key) !== only.get(key)) out.push(`${key} looks`);
  }
  return out;
}

describe('random batches under random grants', () => {
  it('never change more than the grant says', async () => {
    const rand = random(259);
    const failures: string[] = [];
    let accepted = 0;
    let shared = 0;
    let restricted = 0;
    const brought = { entries: 0, copies: 0, shadows: 0, outlines: 0 };
    for (let round = 0; round < 1100; round += 1) {
      open?.close();
      open = workspace(design());
      const grant = {
        objectIds: [
          rand.pick(LAYERS.filter((id) => id !== 'chip-label')),
          ...rand.some(['card', 'heading', 'note']),
        ],
        classes: rand.next() < 0.25 ? [...CLASSES] : [rand.pick(CLASSES), ...rand.some(CLASSES)],
        shared: rand.some(['chip', 'token:brand', 'token:ink']),
      };
      grant.classes = [...new Set(grant.classes)];
      open.grant([...new Set(grant.objectIds)], {
        classes: grant.classes,
        sharedDefinitions: grant.shared,
      });
      const before = open.read();
      const ops = batch(rand, before);
      if (ops.length === 0) continue;
      const answer = (await open.run({
        action: 'preview',
        file: FILE,
        baseRevision: open.revision(),
        ops,
      })) as Record<string, any>;
      if (!answer.ok) continue;
      const applied = (await open.run({
        action: 'apply',
        file: FILE,
        proposalId: answer.proposalId,
        baseRevision: answer.baseRevision,
        confirm: true,
      })) as Record<string, any>;
      expect(applied).toMatchObject({ ok: true });
      accepted += 1;
      const sent = JSON.stringify(ops);
      if (/"(nested|orphaned|overrides)"/.test(sent)) brought.entries += 1;
      if (sent.includes('"id":"copy"')) brought.copies += 1;
      if (sent.includes('"shadows"')) brought.shadows += 1;
      if (sent.includes('"strokes"')) brought.outlines += 1;
      if (grant.shared.length > 0) shared += 1;
      if (grant.classes.length < 3) restricted += 1;
      const found = broken(before, open.read(), ops, grant);
      if (found.length > 0)
        failures.push(`round ${round}: ${JSON.stringify({ grant, ops, found })}`);
    }
    expect(failures.slice(0, 3)).toEqual([]);
    // Not vacuous: enough batches of each kind got through.
    expect(accepted).toBeGreaterThan(80);
    expect(shared).toBeGreaterThan(50);
    expect(restricted).toBeGreaterThan(30);
    expect(Math.min(...Object.values(brought))).toBeGreaterThan(0);
    // A thousand small workspaces on disk: slow on Windows, so the limit is wide.
  }, 240_000);
});
