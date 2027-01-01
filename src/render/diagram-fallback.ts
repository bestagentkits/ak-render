/**
 * Structured diagram fallback.
 *
 * Without an adapter a diagram still has to read as a diagram. It reads the
 * semantic graph of any ak:diagram archetype (see `semantic-graph.ts`):
 *
 * - A sequence keeps its messages in their declared, numbered order.
 * - Declared groups (boundaries, lanes, stages) list their member nodes under
 *   the group label, followed by the connections.
 * - When the connections form one simple chain (every node has at most one way
 *   in and one way out, and the chain visits every node), the nodes are drawn
 *   as a flow with labelled connectors.
 * - Any other graph is shown as its connections, the ones leaving a node
 *   gathered under it, because drawing arrows between nodes that are not
 *   connected would state something the spec does not.
 *
 * Nodes are named by their labels. An id shows only where the label cannot tell
 * the reader which node is meant: two nodes share it, or an edge names a node
 * the spec never declares.
 */

import type {
  DiagramEdge,
  DiagramGroup,
  DiagramNode,
  SemanticGraph,
} from '../diagram/semantic-graph.js';
import { type Chrome, chromeFor } from './chrome-strings.js';
import { escapeAttribute, escapeText } from './escape.js';

export type { DiagramEdge, DiagramNode } from '../diagram/semantic-graph.js';

/** A chain longer than this runs top to bottom, so no part of it scrolls out of view. */
const ROW_LIMIT = 4;

/** Order nodes along the single chain the edges describe, or return undefined when they do not form one. */
export function chainOrder(nodes: DiagramNode[], edges: DiagramEdge[]): DiagramNode[] | undefined {
  if (nodes.length < 2 || edges.length !== nodes.length - 1) return undefined;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (byId.size !== nodes.length) return undefined;
  const next = new Map<string, string>();
  const incoming = new Set<string>();
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) return undefined;
    if (next.has(edge.from) || incoming.has(edge.to)) return undefined;
    next.set(edge.from, edge.to);
    incoming.add(edge.to);
  }
  const start = nodes.find((node) => !incoming.has(node.id));
  if (start === undefined) return undefined;
  const ordered: DiagramNode[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined = start.id;
  while (cursor !== undefined && !seen.has(cursor)) {
    seen.add(cursor);
    const node = byId.get(cursor);
    if (node !== undefined) ordered.push(node);
    cursor = next.get(cursor);
  }
  return ordered.length === nodes.length ? ordered : undefined;
}

/** How the fallback names a node wherever it appears. */
interface Names {
  /** A node's name, followed by its id only when another node has the same name. */
  node(node: DiagramNode): string;
  /** The same for one end of an edge; an undeclared id is shown as the id it is. */
  end(id: string): string;
  /** The words between two names, in the page's language. */
  chrome: Chrome;
}

const labelOf = (node: DiagramNode): string => (node.label === '' ? node.id : node.label);

function names(nodes: DiagramNode[], chrome: Chrome): Names {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const owners = new Map<string, Set<string>>();
  for (const node of nodes) {
    const ids = owners.get(labelOf(node)) ?? new Set<string>();
    owners.set(labelOf(node), ids.add(node.id));
  }
  const node = (item: DiagramNode): string => {
    const shared = (owners.get(labelOf(item))?.size ?? 0) > 1;
    return `<span class="ak-flow-name">${escapeText(labelOf(item))}</span>${shared ? `<code>${escapeText(item.id)}</code>` : ''}`;
  };
  return {
    chrome,
    node,
    end: (id) => {
      const found = byId.get(id);
      return found === undefined ? `<code>${escapeText(id)}</code>` : node(found);
    },
  };
}

const nodeMarkup = (node: DiagramNode, name: Names): string =>
  `<span class="ak-flow-node">${name.node(node)}</span>`;

function flowMarkup(ordered: DiagramNode[], edges: DiagramEdge[], name: Names): string {
  const edgeFrom = new Map(edges.map((edge) => [edge.from, edge]));
  const items = ordered.map((node, index) => {
    const following = ordered[index + 1];
    const edge = following === undefined ? undefined : edgeFrom.get(node.id);
    const connector =
      edge === undefined || following === undefined
        ? ''
        : `<span class="ak-flow-edge"><span class="ak-sr">${name.chrome('then to {label}', { label: escapeText(labelOf(following)) })}</span>${
            edge.label === ''
              ? ''
              : `<span class="ak-flow-edge-label">${escapeText(edge.label)}</span>`
          }</span>`;
    return `<li>${nodeMarkup(node, name)}${connector}</li>`;
  });
  return `<ol class="ak-flow${ordered.length > ROW_LIMIT ? ' ak-flow-tall' : ''}">${items.join('')}</ol>`;
}

function nodeList(nodes: DiagramNode[], name: Names): string {
  return nodes.length === 0
    ? ''
    : `<ul class="ak-flow-nodes">${nodes.map((node) => `<li>${nodeMarkup(node, name)}</li>`).join('')}</ul>`;
}

/** One connection: where it starts, where it ends and what the spec calls it. */
function linkRow(edge: DiagramEdge, name: Names, attributes = ''): string {
  const label =
    edge.label === '' ? '' : `<span class="ak-flow-link-label">${escapeText(edge.label)}</span>`;
  return `<li${attributes}><span class="ak-flow-from">${name.end(edge.from)}</span><span class="ak-flow-arrow" aria-hidden="true">\u2192</span><span class="ak-sr">${name.chrome('to')}</span><span class="ak-flow-to">${name.end(edge.to)}</span>${label}</li>`;
}

/** The numbered messages of a sequence, in the order the spec declares them. */
function stepList(edges: DiagramEdge[], name: Names): string {
  return edges.length === 0
    ? ''
    : `<ol class="ak-flow-links ak-flow-steps">${edges.map((edge) => linkRow(edge, name)).join('')}</ol>`;
}

/**
 * Connections gathered by the node they leave, sources in the order the spec
 * first names them. Every row keeps both ends for a screen reader; the style
 * draws the shared source once. `data-ak-cont` marks a row that continues the
 * one above and `data-ak-more` a row the next one continues.
 */
function linkMap(edges: DiagramEdge[], name: Names): string {
  if (edges.length === 0) return '';
  const bySource = new Map<string, DiagramEdge[]>();
  for (const edge of edges) {
    const list = bySource.get(edge.from);
    if (list === undefined) bySource.set(edge.from, [edge]);
    else list.push(edge);
  }
  const rows = [...bySource.values()].flatMap((list) =>
    list.map((edge, index) =>
      linkRow(
        edge,
        name,
        `${index > 0 ? ' data-ak-cont' : ''}${index < list.length - 1 ? ' data-ak-more' : ''}`,
      ),
    ),
  );
  return `<ul class="ak-flow-links ak-flow-map">${rows.join('')}</ul>`;
}

function groupedMarkup(nodes: DiagramNode[], groups: DiagramGroup[], name: Names): string {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const grouped = new Set<string>();
  const sections = groups
    .filter((group) => group.members.length > 0)
    .map((group) => {
      const members = group.members.flatMap((id) => {
        grouped.add(id);
        const node = byId.get(id);
        return node === undefined ? [] : [node];
      });
      const label = group.label === '' ? group.id : group.label;
      return label === ''
        ? `<div class="ak-flow-group">${nodeList(members, name)}</div>`
        : `<div class="ak-flow-group" role="group" aria-label="${escapeAttribute(label)}"><p class="ak-flow-group-label">${escapeText(label)}</p>${nodeList(members, name)}</div>`;
    });
  const rest = nodes.filter((node) => !grouped.has(node.id));
  return `<div class="ak-flow-groups">${sections.join('')}${nodeList(rest, name)}</div>`;
}

/** Render the fallback body for a diagram's semantic graph. */
export function renderDiagramFallback(
  graph: SemanticGraph,
  chrome: Chrome = chromeFor(undefined),
): string {
  const { nodes, edges, groups, ordered } = graph;
  const name = names(nodes, chrome);
  if (ordered) return `${nodeList(nodes, name)}${stepList(edges, name)}`;
  if (groups.some((group) => group.members.length > 0)) {
    return `${groupedMarkup(nodes, groups, name)}${linkMap(edges, name)}`;
  }
  const chain = chainOrder(nodes, edges);
  if (chain !== undefined) return flowMarkup(chain, edges, name);
  // A connected node is already on show in the map; only the loose ones need a card.
  const linked = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
  return `${linkMap(edges, name)}${nodeList(
    nodes.filter((node) => !linked.has(node.id)),
    name,
  )}`;
}
