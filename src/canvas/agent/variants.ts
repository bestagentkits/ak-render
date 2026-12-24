/**
 * Variants of one layer as ordinary commands: copy it beside itself, then edit
 * each copy. Edits name the layers of the source; the ids of the copies are
 * worked out here, so a caller never has to guess them.
 */
import { cloneSubtree } from '../../design/clone.js';
import type { Command } from '../../design/commands/types.js';
import { parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument } from '../../design/types.js';
import { badRequest, clip } from './answers.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { nodeNamed } from './query.js';

/** Space left between a layer and its copies where nothing else places them. */
const GAP = 40;

export interface VariantPlan {
  commands: Command[];
  /** Those of the commands that make and place the copies, and edit nothing. */
  placement: Command[];
  /** For each variant, the id of its copy and of every copied layer by source id. */
  copies: Array<{ id: string; layers: Record<string, string> }>;
}

export function variantCommands(
  document: DesignDocument,
  objectId: unknown,
  variants: unknown,
): VariantPlan {
  const source = nodeNamed(document, objectId);
  if (!Array.isArray(variants) || variants.length === 0)
    badRequest('variants is a list, one entry for each variant');
  const wanted = variants as Array<{ edits?: unknown }>;
  if (wanted.length > CANVAS_AGENT_LIMITS.variants)
    badRequest(`ask for at most ${CANVAS_AGENT_LIMITS.variants} variants at once`);
  const parent = parentIndex(document).get(source.id) ?? null;
  const holder = parent === null ? undefined : document.nodes[parent];
  const flows = Boolean((holder as { layout?: unknown } | undefined)?.layout);
  const siblings =
    parent === null ? document.children : (holder as { children: string[] }).children;
  const at = siblings.indexOf(source.id);
  const inSource = new Set(subtreeIds(document, source.id));
  const nodes = { ...document.nodes };
  const commands: Command[] = [];
  const placement: Command[] = [];
  const copies: VariantPlan['copies'] = [];
  for (const [number, variant] of wanted.entries()) {
    const copy = cloneSubtree({ ...document, nodes }, source.id);
    for (const node of copy.nodes) nodes[node.id] = node;
    const made: Command[] = [{ type: 'duplicate', id: source.id, index: at + 1 + number }];
    if (!flows)
      made.push({
        type: 'set',
        id: copy.rootId,
        props: { x: source.x + (source.width + GAP) * (number + 1) },
      });
    commands.push(...made);
    placement.push(...made);
    const edits = variant?.edits ?? [];
    if (!Array.isArray(edits)) badRequest('edits is a list of {id, props}');
    for (const edit of edits as Array<{ id?: unknown; props?: unknown }>) {
      const id = edit?.id;
      if (typeof id !== 'string' || !inSource.has(id))
        badRequest(`an edit names a layer of ${clip(source.id)}, not ${clip(String(id))}`);
      const mine = copy.ids.get(id as string) as string;
      commands.push({ type: 'set', id: mine, props: edit.props as Record<string, unknown> });
    }
    copies.push({ id: copy.rootId, layers: Object.fromEntries(copy.ids) });
  }
  return { commands, placement, copies };
}
