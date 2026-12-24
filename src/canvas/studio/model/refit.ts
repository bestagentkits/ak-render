/**
 * A group is exactly as large as the visible layers in it. When a batch moves,
 * sizes, hides, adds or removes something inside one, the same batch gets the
 * commands that fit every group around it again, innermost first, with nothing
 * moving on the canvas.
 */
import { applyCommands } from '../../../design/commands/apply.js';
import type { Command } from '../../../design/commands/types.js';
import { apply, type Bounds } from '../../../design/geometry.js';
import { childIds, nodeOf, parentIndex } from '../../../design/tree.js';
import type { DesignDocument } from '../../../design/types.js';
import { boxMatrix, tidy } from '../../geometry/affine.js';
import { boundsOf, union } from '../../geometry/bounds.js';
import { resolveLayout } from '../../layout/resolve.js';
import type { MeasureText, ResolvedLayout, ResolvedNode } from '../../layout/types.js';
import { boxOf } from './arrange.js';

/** Fields that change where a layer is, how large it is, or whether it shows. */
const SHAPING = ['x', 'y', 'width', 'height', 'rotation', 'flipX', 'flipY', 'hidden'];
/** Fields that can change the size a text takes. */
const SETTING = ['text', 'runs', 'textStyle'];

export interface Refit {
  commands: Command[];
  /** A group kept its old box, because fitting it would change a locked layer. */
  held: boolean;
}

/** The layers whose surroundings a command can change, before or after it. */
function touched(command: Command, parents: Map<string, string | null>): Array<string | null> {
  if (command.type === 'insert') return [command.parent ?? null];
  if (command.type === 'move') return [parents.get(command.id) ?? null, command.parent ?? null];
  if (command.type === 'delete' || command.type === 'duplicate')
    return [parents.get(command.id) ?? null];
  if (command.type !== 'set') return [];
  const fields = Object.keys(command.props);
  if (!fields.some((f) => SHAPING.includes(f) || SETTING.includes(f))) return [];
  return [parents.get(command.id) ?? null];
}

/** The groups around those layers, innermost first. */
function groupsAround(doc: DesignDocument, commands: readonly Command[]): string[] {
  const parents = parentIndex(doc);
  const depth = new Map<string, number>();
  for (const command of commands)
    for (const from of touched(command, parents)) {
      const chain: string[] = [];
      for (let at = from; at !== null; at = parents.get(at) ?? null) chain.push(at);
      for (const [index, id] of chain.entries())
        if (nodeOf(doc, id)?.type === 'group') depth.set(id, chain.length - index);
    }
  return [...depth].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** The box of the visible layers of a group, in the group's own space. */
function contents(doc: DesignDocument, layout: ResolvedLayout, id: string): Bounds | undefined {
  const node = nodeOf(doc, id);
  if (!node) return undefined;
  return union(
    childIds(node).flatMap((child) => {
      const shown = layout.nodes.get(child);
      if (!shown || shown.node.hidden) return [];
      return [boundsOf(boxMatrix(boxOf(shown)), shown.width, shown.height)];
    }),
  );
}

function fitted(doc: DesignDocument, layout: ResolvedLayout, id: string): Command[] {
  const group = layout.nodes.get(id);
  const box = contents(doc, layout, id);
  if (!group || !box) return [];
  const off = [box.x, box.y, box.width - group.width, box.height - group.height];
  if (off.every((v) => Math.abs(v) < 0.01)) return [];
  const centre = apply(boxMatrix(boxOf(group)), {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  });
  const commands: Command[] = [
    {
      type: 'set',
      id,
      props: {
        x: tidy(centre.x - box.width / 2, 6),
        y: tidy(centre.y - box.height / 2, 6),
        width: tidy(box.width, 6),
        height: tidy(box.height, 6),
      },
    },
  ];
  for (const child of childIds(nodeOf(doc, id) as NonNullable<ReturnType<typeof nodeOf>>)) {
    const shown = layout.nodes.get(child) as ResolvedNode;
    const props: Record<string, unknown> = {
      x: tidy(shown.x - box.x, 6),
      y: tidy(shown.y - box.y, 6),
    };
    // Anchors to a box that only follows its layers would move them.
    if (shown.node.constraints) props.constraints = null;
    commands.push({ type: 'set', id: child, props });
  }
  return commands;
}

/** Whether every layer but the group itself is shown where and as large as before. */
function still(before: ResolvedLayout, after: ResolvedLayout, group: string): boolean {
  for (const [key, was] of before.nodes) {
    const is = after.nodes.get(key);
    if (key === group || !is) continue;
    const then = [...was.matrix, was.width, was.height];
    const now = [...is.matrix, is.width, is.height];
    if (then.some((v, i) => Math.abs(v - (now[i] as number)) > 0.02)) return false;
  }
  return true;
}

export function refitGroups(
  doc: DesignDocument,
  commands: readonly Command[],
  measure: MeasureText,
): Refit {
  const out: Refit = { commands: [...commands], held: false };
  const groups = groupsAround(doc, commands);
  if (!groups.length) return out;
  const applied = applyCommands(doc, commands);
  if (!applied.ok) return out;
  let current = applied.document;
  let layout = resolveLayout(current, measure);
  for (const id of groups) {
    const more = fitted(current, layout, id);
    if (!more.length) continue;
    // Judged against the document before the edit, as the whole batch will be.
    const whole = applyCommands(doc, [...out.commands, ...more]);
    const after = whole.ok ? resolveLayout(whole.document, measure) : undefined;
    if (!whole.ok || !after || !still(layout, after, id)) {
      out.held = true;
      continue;
    }
    out.commands.push(...more);
    current = whole.document;
    layout = after;
  }
  return out;
}
