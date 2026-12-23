import { describe, expect, it } from 'vitest';
import { resolveLayout } from '../../src/canvas/layout/resolve.js';
import { refitGroups } from '../../src/canvas/studio/model/refit.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument } from '../../src/design/types.js';
import { design } from './canvas-layout-support.js';

const measure = () => ({ width: 0, height: 0 }) as never;

const nested = (turn: Record<string, unknown> = {}, locked = false) =>
  design({
    id: 'outer',
    type: 'group',
    x: 100,
    y: 50,
    width: 200,
    height: 100,
    ...turn,
    kids: [
      { id: 'plate', width: 20, height: 100, ...(locked ? { locks: { geometry: true } } : {}) },
      {
        id: 'inner',
        type: 'group',
        x: 100,
        width: 100,
        height: 40,
        rotation: 0,
        kids: [
          { id: 'a', width: 40, height: 40 },
          { id: 'b', x: 60, width: 40, height: 40 },
        ],
      },
    ],
  } as never);

const run = (doc: DesignDocument, commands: Command[]) => {
  const made = refitGroups(doc, commands, measure);
  const result = applyCommands(doc, made.commands);
  if (!result.ok) throw new Error(result.message);
  return { doc: result.document, held: made.held };
};

const world = (doc: DesignDocument, id: string) => {
  const node = resolveLayout(doc, measure).nodes.get(id);
  return [...(node?.matrix ?? []), node?.width, node?.height].map(
    (v) => Math.round((v as number) * 100) / 100,
  );
};

/** What is left of a group's box outside its layers, in the group's own space. */
const slack = (doc: DesignDocument, group: string) => {
  const layout = resolveLayout(doc, measure);
  const node = layout.nodes.get(group);
  const boxes = (node?.children ?? []).flatMap((key) => {
    const child = layout.nodes.get(key);
    return child && !child.node.hidden ? [child] : [];
  });
  return [
    Math.min(...boxes.map((c) => c.x)),
    Math.min(...boxes.map((c) => c.y)),
    (node?.width ?? 0) - Math.max(...boxes.map((c) => c.x + c.width)),
    (node?.height ?? 0) - Math.max(...boxes.map((c) => c.y + c.height)),
  ].map((v) => Math.round(v * 100) / 100);
};

describe('groups follow their layers', () => {
  const turns = [{}, { rotation: 30 }, { flipX: true }, { flipY: true, rotation: 110 }];

  it.each(turns)('fits every group around a moved layer, moving nothing else (%o)', (turn) => {
    const doc = nested(turn);
    const move: Command = { type: 'set', id: 'b', props: { x: 180, y: -30 } };
    const plain = applyCommands(doc, [move]);
    if (!plain.ok) throw new Error(plain.message);
    const after = run(doc, [move]).doc;
    for (const id of ['plate', 'a', 'b'])
      expect(world(after, id)).toEqual(world(plain.document, id));
    expect(slack(after, 'inner')).toEqual([0, 0, 0, 0]);
    expect(slack(after, 'outer')).toEqual([0, 0, 0, 0]);
  });

  it.each([
    ['removing', { type: 'delete', id: 'b' }],
    ['hiding', { type: 'set', id: 'b', props: { hidden: true } }],
    ['resizing', { type: 'set', id: 'b', props: { width: 90, height: 70 } }],
  ])('fits after %s a layer', (_name, command) => {
    const after = run(nested({ rotation: 30 }), [command as Command]).doc;
    expect(slack(after, 'inner')).toEqual([0, 0, 0, 0]);
    expect(slack(after, 'outer')).toEqual([0, 0, 0, 0]);
  });

  it('keeps a box that holds a locked layer, and still makes the edit', () => {
    const doc = nested({}, true);
    const made = run(doc, [{ type: 'set', id: 'a', props: { x: -150 } }]);
    expect(made.held).toBe(true);
    expect(world(made.doc, 'plate')).toEqual(world(doc, 'plate'));
    expect(world(made.doc, 'a')).not.toEqual(world(doc, 'a'));
    expect(slack(made.doc, 'inner')).toEqual([0, 0, 0, 0]);
  });

  it('leaves a batch that shapes nothing in a group as it was', () => {
    const commands: Command[] = [{ type: 'set', id: 'a', props: { opacity: 0.5 } }];
    expect(refitGroups(nested(), commands, measure).commands).toEqual(commands);
  });
});
