// This adapter belongs to the opt-in editor. It supplies geometry only.
import { Graph, layout } from '@dagrejs/dagre';
import { check, graphOf, HEIGHT, WIDTH } from './graph.mjs';

export function arrange(doc, direction = 'LR') {
  check(['LR', 'TB'].includes(direction), 'Choose a layout direction.');
  const data = graphOf(doc);
  const graph = new Graph({ multigraph: true });
  graph.setGraph({
    rankdir: direction,
    marginx: 72,
    marginy: 100,
    nodesep: 74,
    ranksep: 140,
    edgesep: 36,
    ranker: 'longest-path',
  });
  // The adapter uses generated keys. Original IDs never become layout keys
  // and the resulting order of edges is irrelevant to the document.
  const keys = new Map(data.nodes.map((n, i) => [n.id, `n${i}`]));
  for (const name of keys.values()) graph.setNode(name, { width: WIDTH, height: HEIGHT });
  for (const [i, e] of data.edges.entries())
    graph.setEdge(keys.get(e.from), keys.get(e.to), {}, `e${i}`);
  layout(graph);
  return data.nodes.map(({ id }) => {
    const pos = graph.node(keys.get(id));
    return { id, x: Math.round(pos.x - WIDTH / 2), y: Math.round(pos.y - HEIGHT / 2) };
  });
}
