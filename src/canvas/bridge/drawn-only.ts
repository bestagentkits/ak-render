/**
 * A page that shows a frame is handed to other people, so its pinned copy holds
 * only what the frame draws. Hidden layers and what is under them are left out;
 * a fully transparent layer, which still takes its place in a layout, stays as
 * an empty box. Names, links, motion, unknown keys, orphaned overrides, which
 * document a widget came from, and words or pictures no layer shows are not
 * carried. Browser-safe.
 */

import { type ExpandedNode, expandNode, resolveTokens } from '../../design/resolve.js';
import { nodeOf } from '../../design/tree.js';
import { type DesignDocument, type DesignNode, OVERRIDE_FIELDS } from '../../design/types.js';
import { knownNode } from './known-fields.js';

type Record_ = Record<string, unknown>;

/** Values a layer can hold that are shown only when the layer is. */
const CONTENT = ['text', 'asset', 'alt', 'runs'] as const;

interface Drawn {
  /** Layers drawn somewhere, and the definitions of drawn instances. */
  kept: Set<string>;
  /** Transparent layers by id, with the first place they are laid out at. */
  clear: Map<string, string>;
  /** The content each drawn layer shows, in any of its places. */
  shown: Map<string, Set<string>>;
  /** Places that take room, each also under every tail of its path. */
  places: Set<string>;
}

const said = (field: string, value: unknown) => `${field}:${JSON.stringify(value)}`;
const last = (path: string) => path.split('/').at(-1) as string;

function look(source: DesignDocument, root: ExpandedNode): Drawn {
  const drawn: Drawn = { kept: new Set(), clear: new Map(), shown: new Map(), places: new Set() };
  const visit = ({ key, node, children }: ExpandedNode) => {
    if (node.hidden === true) return;
    const path = key.split('/');
    for (let from = 0; from < path.length; from += 1)
      drawn.places.add(path.slice(from).join('/'));
    const id = last(key);
    if (node.opacity === 0) {
      if (!drawn.clear.has(id)) drawn.clear.set(id, key);
      return;
    }
    drawn.kept.add(id);
    if (node.type === 'instance') drawn.kept.add(node.component as string);
    const values = drawn.shown.get(id) ?? new Set();
    for (const field of CONTENT) {
      const value = (node as unknown as Record_)[field];
      if (value !== undefined) values.add(said(field, resolveTokens(source, value)));
    }
    drawn.shown.set(id, values);
    children.forEach(visit);
  };
  visit(root);
  return drawn;
}

const only = (value: Record_, keys: readonly string[]): Record_ =>
  Object.fromEntries(Object.entries(value).filter(([key]) => keys.includes(key)));

/**
 * What is left of one instance's override of the layer at `place`, if anything
 * is. Where that layer is hidden, only what decides whether it shows is kept.
 */
function override(patch: Record_, place: string, drawn: Drawn): Record_ | undefined {
  const target = last(place);
  if (!drawn.kept.has(target)) return undefined;
  const out = only(patch, drawn.places.has(place) ? OVERRIDE_FIELDS : ['hidden', 'opacity']);
  for (const field of CONTENT)
    if (field in out && !drawn.shown.get(target)?.has(said(field, out[field]))) {
      delete out[field];
      if (field === 'text') delete out.runs;
    }
  return Object.keys(out).length ? out : undefined;
}

function cleaned(node: Record_, drawn: Drawn): Record_ {
  const id = node.id as string;
  const out = { ...node };
  if (Array.isArray(out.children))
    out.children = out.children.filter(
      (child: string) => drawn.kept.has(child) || drawn.clear.has(child),
    );
  const shown = drawn.shown.get(id);
  if ('text' in out && !shown?.has(said('text', out.text))) {
    out.text = '';
    delete out.runs;
  }
  if ('runs' in out && !shown?.has(said('runs', out.runs))) delete out.runs;
  if ('asset' in out && !shown?.has(said('asset', out.asset))) {
    const other = [...(shown ?? [])].find((value) => value.startsWith('asset:'));
    if (other) out.asset = JSON.parse(other.slice('asset:'.length));
  }
  if ('alt' in out && !shown?.has(said('alt', out.alt))) delete out.alt;
  if (out.overrides) {
    const entries = Object.entries(out.overrides as Record<string, Record_>).flatMap(
      ([target, patch]) => {
        const left = override(patch, `${id}/${target}`, drawn);
        return left ? [[target, left] as const] : [];
      },
    );
    if (entries.length) out.overrides = Object.fromEntries(entries);
    else delete out.overrides;
  }
  if (out.nested) {
    const entries = (out.nested as Array<{ at: string; override: Record_ }>).flatMap((entry) => {
      const through = entry.at.split('/').every((step) => drawn.kept.has(step));
      const left = through ? override(entry.override, `${id}/${entry.at}`, drawn) : undefined;
      return left ? [{ at: entry.at, override: left }] : [];
    });
    if (entries.length) out.nested = entries;
    else delete out.nested;
  }
  // Which document the block came from is the author's to know.
  if (out.ref) out.ref = { ...only(out.ref as Record_, ['kind', 'block']), document: 'page' };
  return out;
}

/** An empty box of the same size, which holds a transparent layer's place. */
function box(node: Record_, size: { width: number; height: number }): Record_ {
  const layoutItem = node.layoutItem as Record_ | undefined;
  return {
    ...only(node, ['id', 'x', 'y', 'rotation', 'flipX', 'flipY', 'constraints']),
    type: 'shape',
    shape: 'rectangle',
    opacity: 0,
    width: size.width,
    height: size.height,
    ...(layoutItem
      ? {
          layoutItem: Object.fromEntries(
            Object.entries(layoutItem).map(([key, value]) => [
              key,
              value === 'hug' ? 'fixed' : value,
            ]),
          ),
        }
      : {}),
  };
}

/**
 * The layers among `ids` that the frame draws, ready to be carried: tokens
 * resolved to their values, and nothing kept that only the author sees.
 * `sizeOf` gives the size a place is laid out at. Undefined when the frame
 * does not expand.
 */
export function drawnNodes(
  source: DesignDocument,
  frameId: string,
  ids: ReadonlySet<string>,
  sizeOf: (key: string) => { width: number; height: number } | undefined,
): DesignDocument['nodes'] | undefined {
  // Read from here on as the format knows it, so that no other key travels.
  source = {
    ...source,
    nodes: Object.fromEntries(
      Object.entries(source.nodes).map(([id, node]) => [
        id,
        knownNode(node as unknown as Record_) as unknown as DesignNode,
      ]),
    ),
  };
  const expanded = expandNode(source, frameId);
  if (!expanded.ok) return undefined;
  const drawn = look(source, expanded.root);
  const nodes: Record<string, DesignNode> = {};
  for (const id of [...ids].sort()) {
    const node = resolveTokens(source, nodeOf(source, id)) as unknown as Record_;
    const clear = drawn.clear.get(id);
    if (drawn.kept.has(id)) nodes[id] = cleaned(node, drawn) as unknown as DesignNode;
    else if (clear !== undefined) {
      const size = sizeOf(clear) ?? (node as unknown as { width: number; height: number });
      nodes[id] = box(node, size) as unknown as DesignNode;
    }
  }
  return nodes;
}
