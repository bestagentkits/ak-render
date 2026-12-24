/** Reading a design in small pieces: an outline, a filtered list, named layers. */
import { parentIndex } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { badRequest, clip, refuse } from './answers.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';

export interface OutlineEntry {
  id: string;
  type: string;
  name?: string;
  parent: string | null;
  /** x, y, width and height as stored. */
  box: [number, number, number, number];
  locks?: string[];
}

/** Ids in canvas order, a parent before its children, under `from` when given. */
export function layerIds(document: DesignDocument, from?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const stack = (from === undefined ? [...document.children] : [from]).reverse();
  while (stack.length > 0) {
    const id = stack.pop() as string;
    const node = document.nodes[id];
    if (node === undefined || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    const children = (node as { children?: string[] }).children ?? [];
    for (let at = children.length - 1; at >= 0; at -= 1) stack.push(children[at] as string);
  }
  return out;
}

export function nodeNamed(document: DesignDocument, id: unknown): DesignNode {
  if (typeof id !== 'string') badRequest('give a layer id');
  const name = id as string;
  return Object.hasOwn(document.nodes, name)
    ? (document.nodes[name] as DesignNode)
    : refuse('DOC_NOT_FOUND', `the design has no layer ${clip(name)}`);
}

export interface Filter {
  under?: unknown;
  type?: unknown;
  name?: unknown;
  text?: unknown;
  token?: unknown;
}

export function outline(document: DesignDocument, filter: Filter = {}): OutlineEntry[] {
  for (const [key, value] of Object.entries(filter))
    if (value !== undefined && typeof value !== 'string') badRequest(`${key} is text`);
  const { under, type, name, text, token } = filter as Record<string, string | undefined>;
  if (under !== undefined) nodeNamed(document, under);
  const parents = parentIndex(document);
  const has = (value: unknown, part: string) =>
    typeof value === 'string' && value.toLowerCase().includes(part.toLowerCase());
  const reference = token === undefined ? undefined : `{"token":${JSON.stringify(token)}}`;
  return layerIds(document, under).flatMap((id) => {
    const node = document.nodes[id] as DesignNode;
    if (type !== undefined && node.type !== type) return [];
    if (name !== undefined && !has(node.name, name)) return [];
    if (text !== undefined && !has((node as { text?: unknown }).text, text)) return [];
    if (reference !== undefined && !JSON.stringify(node).includes(reference)) return [];
    const locks = Object.keys(node.locks ?? {});
    return [
      {
        id,
        type: clip(node.type),
        ...(node.name === undefined ? {} : { name: clip(node.name) }),
        parent: parents.get(id) ?? null,
        box: [node.x, node.y, node.width, node.height] as [number, number, number, number],
        ...(locks.length > 0 ? { locks } : {}),
      },
    ];
  });
}

/** Whole layers, only the ones named, and only while they fit in a reply. */
export function fullNodes(document: DesignDocument, ids: unknown): DesignNode[] {
  if (!Array.isArray(ids) || ids.length === 0) badRequest('ids is a list of layer ids');
  const wanted = ids as unknown[];
  if (wanted.length > CANVAS_AGENT_LIMITS.fullNodes)
    badRequest(`ask for at most ${CANVAS_AGENT_LIMITS.fullNodes} layers at once`);
  const nodes = wanted.map((id) => nodeNamed(document, id));
  if (Buffer.byteLength(JSON.stringify(nodes)) > CANVAS_AGENT_LIMITS.replyBytes - 4096)
    badRequest('these layers are too large for one reply; ask for fewer');
  return nodes;
}
