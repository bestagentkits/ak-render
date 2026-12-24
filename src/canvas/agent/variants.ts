/**
 * Variants of one layer as ordinary commands: copy it, put each copy where
 * nothing is, then edit it. Edits name the layers of the source; the ids of the
 * copies are worked out here, so a caller never has to guess them.
 */
import { cloneSubtree } from '../../design/clone.js';
import type { Command } from '../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { badRequest, clip, refuse } from './answers.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { nodeNamed } from './query.js';

/** Space left between a layer and its copies where nothing else places them. */
const GAP = 40;
/** Edges tried along each way when no place a step away is free. */
const NEAR = 64;

/** What the service knows about commands it wrote for variants. */
export interface VariantMarks {
  /** Positions of the commands that only put a copy in its place. */
  placing: number[];
  /** For each command, the number of its variant, from 1. */
  numbers: number[];
  /** The number of the variant that each new layer belongs to. */
  made: Record<string, number>;
}

export interface VariantPlan {
  commands: Command[];
  marks: VariantMarks;
  /** The id of each variant's copy. */
  copies: string[];
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The upright box around a layer as stored. */
function boxOf(node: DesignNode): Box {
  const turn = ((node.rotation ?? 0) * Math.PI) / 180;
  const width = Math.abs(node.width * Math.cos(turn)) + Math.abs(node.height * Math.sin(turn));
  const height = Math.abs(node.width * Math.sin(turn)) + Math.abs(node.height * Math.cos(turn));
  return {
    x: node.x + (node.width - width) / 2,
    y: node.y + (node.height - height) / 2,
    width,
    height,
  };
}

const meets = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const holds = (outer: Box, inner: Box) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

/**
 * A free place for a copy of `source` inside every one of `rooms`: in its row,
 * to the right and then to the left, then in the rows below and then above. If
 * no place a step away is free, any place beside what is there will do.
 */
function freePlace(source: DesignNode, taken: Box[], rooms: Box[]): Box | undefined {
  const { width, height } = source;
  const across = width + GAP;
  const down = height + GAP;
  // Nothing bounds the canvas itself, but copies stay at or after its origin.
  const left = rooms.length > 0 ? Math.max(...rooms.map((room) => room.x)) : 0;
  const top = rooms.length > 0 ? Math.max(...rooms.map((room) => room.y)) : 0;
  const right = Math.min(...rooms.map((room) => room.x + room.width), Infinity);
  const bottom = Math.min(...rooms.map((room) => room.y + room.height), Infinity);
  // Enough places to pass every layer beside it.
  const reach = taken.length + CANVAS_AGENT_LIMITS.variants + 1;
  const free = (x: number, y: number) => {
    const box = { x, y, width, height };
    const inside = x >= left && y >= top && x + width <= right && y + height <= bottom;
    return inside && !taken.some((other) => meets(box, other)) ? box : undefined;
  };
  const before = Math.min(reach, Math.max(0, Math.floor((source.x - left) / across)));
  const above = Math.min(reach, Math.max(0, Math.floor((source.y - top) / down)));
  const rows = [
    ...Array.from({ length: reach + 1 }, (_, at) => at),
    ...Array.from({ length: above }, (_, at) => -1 - at),
  ];
  const columns = Array.from({ length: before + reach + 1 }, (_, at) => at - before);
  for (const row of rows) {
    const inRow =
      row === 0
        ? [...columns.filter((at) => at > 0), ...columns.filter((at) => at < 0).reverse()]
        : columns;
    for (const column of inRow) {
      const place = free(source.x + column * across, source.y + row * down);
      if (place) return place;
    }
  }
  // A place that is free has its left and top against the room or a layer.
  const near = (values: number[], to: number) =>
    [...new Set(values)].sort((a, b) => Math.abs(a - to) - Math.abs(b - to)).slice(0, NEAR);
  const xs = near(
    [left, right - width, ...taken.flatMap((b) => [b.x + b.width + GAP, b.x - width - GAP])],
    source.x,
  );
  const ys = near(
    [top, bottom - height, ...taken.flatMap((b) => [b.y + b.height + GAP, b.y - height - GAP])],
    source.y,
  );
  for (const y of ys)
    for (const x of xs) {
      const place = Number.isFinite(x) && Number.isFinite(y) ? free(x, y) : undefined;
      if (place) return place;
    }
  // Closer than the usual gap is better than no place at all.
  const tight = (values: number[]) => values.filter(Number.isFinite);
  for (const y of tight([top, bottom - height, source.y]))
    for (const x of tight([left, right - width, source.x])) {
      const place = free(x, y);
      if (place) return place;
    }
  return undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const only = (value: unknown, keys: string[]) =>
  isObject(value) && Object.keys(value).every((key) => keys.includes(key));

const SHAPE = 'a variant is {"edits": [{"id": "<layer of the source>", "props": {...}}]}';

export function variantCommands(
  document: DesignDocument,
  objectId: unknown,
  variants: unknown,
): VariantPlan {
  const source = nodeNamed(document, objectId);
  if (!Array.isArray(variants) || variants.length === 0)
    badRequest(`variants is a list, one entry for each variant; ${SHAPE}`);
  const wanted = variants as unknown[];
  if (wanted.length > CANVAS_AGENT_LIMITS.variants)
    badRequest(`ask for at most ${CANVAS_AGENT_LIMITS.variants} variants at once`);
  const parent = parentIndex(document).get(source.id) ?? null;
  const holder = parent === null ? undefined : document.nodes[parent];
  const flows = Boolean((holder as { layout?: unknown } | undefined)?.layout);
  const siblings =
    parent === null ? document.children : (holder as unknown as { children: string[] }).children;
  const at = siblings.indexOf(source.id);
  const inSource = new Set(subtreeIds(document, source.id));
  // A layer the source lies on is where its copies go, not something in their way.
  const under = siblings.slice(0, Math.max(0, at)).filter((id) => {
    const node = document.nodes[id] as DesignNode;
    return node.type !== 'text' && !node.hidden && holds(boxOf(node), boxOf(source));
  });
  const rooms = under.map((id) => boxOf(document.nodes[id] as DesignNode));
  if (holder) rooms.push({ x: 0, y: 0, width: holder.width, height: holder.height });
  const taken = siblings
    .filter((id) => !under.includes(id))
    .map((id) => boxOf(document.nodes[id] as DesignNode));
  if (Object.keys(document.nodes).length + inSource.size * wanted.length > DESIGN_LIMITS.nodes)
    refuse('DOC_REJECTED', `a design holds at most ${DESIGN_LIMITS.nodes} layers; ask for fewer`);
  const nodes = { ...document.nodes };
  const lowest = new Map<string, number>();
  const commands: Command[] = [];
  const marks: VariantMarks = { placing: [], numbers: [], made: {} };
  const copies: string[] = [];
  for (const [index, variant] of wanted.entries()) {
    const number = index + 1;
    const edits = only(variant, ['edits']) ? (variant as { edits?: unknown }).edits : undefined;
    if (!Array.isArray(edits)) badRequest(SHAPE);
    const copy = cloneSubtree({ ...document, nodes }, source.id, lowest);
    for (const node of copy.nodes) {
      nodes[node.id] = node;
      marks.made[node.id] = number;
    }
    const add = (command: Command) => {
      commands.push(command);
      marks.numbers.push(number);
    };
    add({ type: 'duplicate', id: source.id, index: at + number });
    // Auto layout places its own; elsewhere the copy goes where nothing is.
    if (!flows) {
      const place = freePlace(source, taken, rooms);
      if (!place) {
        const around = [...under, ...(holder ? [holder.id] : [])]
          .map((id) => clip(id))
          .join(' and ');
        refuse(
          'DOC_REJECTED',
          index > 0
            ? `there is room for at most ${index} variant${index === 1 ? '' : 's'} beside ${clip(source.id)}; ask for at most ${index}`
            : `there is no room for a variant beside ${clip(source.id)}; ask the person to enlarge ${around} or clear space beside it`,
        );
      }
      taken.push(place as Box);
      marks.placing.push(commands.length);
      add({ type: 'set', id: copy.rootId, props: { x: (place as Box).x, y: (place as Box).y } });
    }
    for (const edit of edits as unknown[]) {
      if (!only(edit, ['id', 'props']) || !isObject((edit as { props?: unknown }).props))
        badRequest(SHAPE);
      const { id, props } = edit as { id?: unknown; props: Record<string, unknown> };
      if (typeof id !== 'string' || !inSource.has(id))
        badRequest(`an edit names a layer of ${clip(source.id)}, not ${clip(String(id))}`);
      add({ type: 'set', id: copy.ids.get(id as string) as string, props });
    }
    copies.push(copy.rootId);
  }
  return { commands, marks, copies };
}
