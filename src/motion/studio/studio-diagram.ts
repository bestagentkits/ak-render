/**
 * Motion Studio's view of one `diagram-panel`: what the spec declares, what the
 * compiled drawing holds, and which diagram motion presets it can take.
 *
 * Everything is read, never written: the graph comes from the block's spec
 * through the same semantic reader the fallback uses, the drawing counts come
 * from the compiled page, and the presets come from the motion registry.
 */

import {
  type DiagramEdge,
  type DiagramGroup,
  type DiagramNode,
  readDiagramGraph,
} from '../../diagram/semantic-graph.js';
import { isPlainObject, type JsonValue } from '../../json.js';
import { DIAGRAM_MOTION_RECIPES } from '../diagram-motion.js';
import { describeMotion } from '../motion-catalog.js';

/** At most this many nodes, relationships or groups are listed; counts stay exact. */
export const STUDIO_DIAGRAM_LIST_LIMIT = 60;

export interface StudioDiagramPreset {
  id: string;
  purpose: string;
  triggers: readonly string[];
  reduced: string;
  /** What this preset animates on this panel, in the order it plays. */
  plays: string;
}

export interface StudioDiagramLayout {
  /** False when no contract 2 adapter drew the panel; diagram presets then do nothing. */
  drawn: boolean;
  /** Drawn element counts, from the compiled page. */
  nodes: number;
  relationships: number;
  groups: number;
  capabilities: string[];
  /** The declared `diagram_type` when it is a known archetype. */
  archetype: string | null;
  /** The graph the spec declares, in declaration order. */
  declared: {
    nodes: DiagramNode[];
    relationships: DiagramEdge[];
    groups: DiagramGroup[];
    counts: { nodes: number; relationships: number; groups: number };
    /** True when the relationship order is the meaning (a sequence). */
    ordered: boolean;
  };
  /** Diagram motion presets this panel can take. */
  presets: StudioDiagramPreset[];
}

function plays(id: string, nodes: number, relationships: number): string {
  const capped = (count: number, noun: string) =>
    `${count} ${noun}${count === 1 ? '' : 's'}${count > 40 ? ' (a run stops at 40)' : ''}`;
  switch (id) {
    case 'node-activation':
      return `${capped(nodes, 'node')} light up in drawing order`;
    case 'sequence-playback':
      return `${capped(relationships, 'relationship')}, one per step in spec order`;
    case 'edge-flow':
      return `${capped(relationships, 'relationship')} flow while in view`;
    default:
      return `${capped(relationships, 'relationship')} in spec order`;
  }
}

/** Counts what the compiled drawing of one diagram panel holds. */
function drawing(html: string, id: string) {
  const at = html.indexOf(`data-ak-id="${id}"`);
  const end = html.indexOf('</figure>', at);
  const figure = at === -1 ? '' : html.slice(at, end === -1 ? undefined : end);
  if (!figure.includes('data-ak-diagram-contract="2"')) {
    return { drawn: false, nodes: 0, relationships: 0, groups: 0, capabilities: [] };
  }
  const count = (pattern: RegExp) => (figure.match(pattern) ?? []).length;
  const capabilities = /data-ak-diagram-capabilities="([^"]*)"/u.exec(figure)?.[1] ?? '';
  return {
    drawn: true,
    nodes: count(/ data-ak-node="/gu),
    relationships: count(/ data-ak-edge="/gu),
    groups: count(/ data-ak-group="/gu),
    capabilities: capabilities.split(' ').filter((item) => item !== ''),
  };
}

/** The studio's layout view of the diagram panel `id`, whose spec is `spec`. */
export function diagramLayout(
  html: string,
  id: string,
  spec: JsonValue | undefined,
  compatible: readonly string[],
): StudioDiagramLayout {
  const drawn = drawing(html, id);
  const graph = readDiagramGraph(isPlainObject(spec) ? (spec as Record<string, JsonValue>) : {});
  const nodes = drawn.drawn ? drawn.nodes : graph.nodes.length;
  const relationships = drawn.drawn ? drawn.relationships : graph.edges.length;
  const limit = STUDIO_DIAGRAM_LIST_LIMIT;
  return {
    ...drawn,
    archetype: graph.type ?? null,
    declared: {
      nodes: graph.nodes.slice(0, limit),
      relationships: graph.edges.slice(0, limit),
      groups: graph.groups.slice(0, limit),
      counts: {
        nodes: graph.nodes.length,
        relationships: graph.edges.length,
        groups: graph.groups.length,
      },
      ordered: graph.ordered,
    },
    presets: DIAGRAM_MOTION_RECIPES.filter((recipe) => compatible.includes(recipe)).map(
      (recipe) => {
        const description = describeMotion(recipe, { compact: true });
        return {
          id: recipe,
          purpose: description.purpose,
          triggers: [...description.triggers],
          reduced: description.reduced,
          plays: plays(recipe, nodes, relationships),
        };
      },
    ),
  };
}
