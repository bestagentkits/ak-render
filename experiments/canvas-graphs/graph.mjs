// One canonical local document. The graph understood by diagram-panel is
// a projection, never a second editable copy.
import { checkDiagramGraph, readDiagramGraph } from '../../dist/diagram/semantic-graph.js';

export const WIDTH = 184,
  HEIGHT = 100;
export const types = ['note', 'topic', 'service', 'store', 'gateway'];
export const colors = ['mint', 'sand', 'iris', 'coral', 'sky'];
export const limit = 512 * 1024;
export function check(value, message) {
  if (!value) throw new Error(message);
}
function record(obj, allowed) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj), 'Expected an object.');
  for (const k of Object.keys(obj)) check(allowed.includes(k), `Unsupported field ${k}.`);
}
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
export const graphemes = (text) => Array.from(segmenter.segment(text), (part) => part.segment);
function label(text, max, optional = false) {
  check(
    typeof text === 'string' &&
      text.trim() === text &&
      (optional || text.length) &&
      text.length <= max * 12 &&
      graphemes(text).length <= max &&
      !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text),
    `Use a single line of up to ${max} characters without extra spaces.`,
  );
}
function id(key) {
  check(
    typeof key === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(key),
    'Expected a stable ID.',
  );
}
function position(pos) {
  for (const value of [pos.x, pos.y])
    check(
      Number.isInteger(value) && value >= 0 && value <= 160000,
      'Keep positions between 0 and 160,000.',
    );
}

export function specOf(doc) {
  const nodes = doc.nodes.map(({ id, label }) => ({ id, label }));
  const edges = doc.edges.map(({ id, from, to, label, protocol }) => ({
    id,
    from,
    to,
    label,
    ...(protocol ? { protocol } : {}),
  }));
  if (doc.type !== 'architecture') return { nodes, edges };
  return {
    diagram_type: 'architecture',
    components: nodes,
    connections: edges,
    boundaries: doc.groups.map(({ id, label }) => ({
      id,
      label,
      components: doc.nodes.filter((n) => n.group === id).map((n) => n.id),
    })),
  };
}
export function graphOf(doc) {
  return readDiagramGraph(specOf(doc));
}

// Acyclicity is checked on the declared direction, before a layout adapter
// may temporarily reverse links for placement. Count parallel links separately.
function directed(graph, tree) {
  const next = new Map(graph.nodes.map((n) => [n.id, []]));
  const incoming = new Map(graph.nodes.map((n) => [n.id, 0]));
  for (const { from, to } of graph.edges) {
    next.get(from).push(to);
    incoming.set(to, incoming.get(to) + 1);
    check(!tree || incoming.get(to) === 1, 'A mind map topic can only have one parent.');
  }
  const queue = graph.nodes.filter((n) => !incoming.get(n.id)).map((n) => n.id);
  check(!tree || queue.length === 1, 'A mind map needs exactly one root.');
  for (const key of queue) {
    for (const child of next.get(key)) {
      const count = incoming.get(child) - 1;
      incoming.set(child, count);
      if (!count) queue.push(child);
    }
  }
  check(
    queue.length === graph.nodes.length,
    'Cycle found. Remove a return link or use a general graph.',
  );
}

export function validate(doc) {
  record(doc, ['version', 'title', 'type', 'dag', 'nodes', 'edges', 'groups']);
  check(
    doc.version === 1 && ['general', 'architecture', 'mind-map'].includes(doc.type),
    'Expected a version 1 graph.',
  );
  check(
    typeof doc.dag === 'boolean' && (doc.type !== 'mind-map' || doc.dag),
    'A mind map requires DAG mode.',
  );
  label(doc.title, 72);
  check(
    Array.isArray(doc.nodes) && doc.nodes.length > 0 && doc.nodes.length <= 400,
    'Use 1 to 400 nodes.',
  );
  check(Array.isArray(doc.edges) && doc.edges.length <= 1200, 'Use at most 1,200 connectors.');
  check(
    Array.isArray(doc.groups) &&
      doc.groups.length <= 100 &&
      (!doc.groups.length || doc.type === 'architecture'),
    'Only architecture diagrams can declare up to 100 boundaries.',
  );
  const seen = new Set();
  function register(item) {
    id(item.id);
    check(!seen.has(item.id), `Duplicate ID ${item.id}.`);
    seen.add(item.id);
    check(item.locked === undefined || item.locked === true, 'Only true is a valid lock.');
  }
  const groups = new Set();
  for (const g of doc.groups) {
    record(g, ['id', 'label']);
    register(g);
    label(g.label, 16);
    groups.add(g.id);
  }
  for (const n of doc.nodes) {
    record(n, ['id', 'label', 'shape', 'color', 'x', 'y', 'group', 'locked']);
    register(n);
    position(n);
    label(n.label, 42);
    check(
      types.includes(n.shape) && colors.includes(n.color),
      'Choose a supported shape and color.',
    );
    check(n.group === undefined || groups.has(n.group), 'Unknown architecture boundary.');
  }
  for (const edge of doc.edges) {
    record(edge, ['id', 'from', 'to', 'label', 'protocol', 'locked']);
    register(edge);
    id(edge.from);
    id(edge.to);
    label(edge.label, 20, true);
    if (edge.protocol !== undefined) {
      check(doc.type === 'architecture', 'Only architecture connectors have protocols.');
      label(edge.protocol, 10);
    }
  }
  const spec = specOf(doc);
  const issues = checkDiagramGraph(spec);
  check(!issues.length, issues[0]?.message);
  if (doc.dag) directed(readDiagramGraph(spec), doc.type === 'mind-map');
  check(new TextEncoder().encode(JSON.stringify(doc)).length <= limit, 'Graph exceeds 512 KiB.');
  return doc;
}

export function parse(source) {
  check(
    typeof source === 'string' && new TextEncoder().encode(source).length <= limit,
    'Graph exceeds 512 KiB.',
  );
  return validate(JSON.parse(source));
}

function writable(item) {
  check(item, 'Unknown graph element.');
  check(!item.locked, `Locked · ${item.id}`);
  return item;
}
export function fresh(doc, prefix) {
  const used = new Set([...doc.nodes, ...doc.edges, ...doc.groups].map((n) => n.id));
  let n = 1;
  while (used.has(prefix + n)) n++;
  return prefix + n;
}

// Commands run on a copy and are validated together with the entire graph.
// Locks come only from the input file. No command changes an ID or a lock.
export function apply(doc, cmd) {
  const next = structuredClone(doc);
  const { nodes, edges } = next;
  const tree = doc.type === 'mind-map';
  const findNode = (key) => writable(nodes.find((n) => n.id === key));
  const findEdge = (key) => writable(edges.find((e) => e.id === key));
  const endpoints = (e) => {
    findNode(e.from);
    findNode(e.to);
  };
  switch (cmd.action) {
    case 'add': {
      record(cmd, [
        'action',
        'id',
        'label',
        'shape',
        'color',
        'x',
        'y',
        ...(tree ? ['parent', 'link'] : []),
      ]);
      const { id, label, shape, color, x, y } = cmd;
      if (tree) {
        findNode(cmd.parent);
        edges.push({ id: cmd.link, from: cmd.parent, to: id, label: '' });
      }
      nodes.push({ id, label, shape, color, x, y });
      break;
    }
    case 'edit': {
      record(cmd, ['action', 'id', 'label', 'shape', 'color']);
      const { label, shape, color } = cmd;
      Object.assign(findNode(cmd.id), { label, shape, color });
      break;
    }
    case 'move': {
      record(cmd, ['action', 'id', 'x', 'y']);
      Object.assign(findNode(cmd.id), { x: cmd.x, y: cmd.y });
      break;
    }
    case 'connect':
    case 'reconnect': {
      record(cmd, ['action', 'id', 'from', 'to', 'label', 'protocol']);
      const { id, from, to, label, protocol } = cmd;
      const link = { id, from, to, label, ...(protocol === undefined ? {} : { protocol }) };
      endpoints(link);
      if (cmd.action === 'connect') edges.push(link);
      else {
        const before = findEdge(cmd.id);
        endpoints(before);
        edges[edges.indexOf(before)] = link;
      }
      break;
    }
    case 'remove': {
      record(cmd, ['action', 'id', ...(tree ? ['link'] : [])]);
      const node = nodes.find((n) => n.id === cmd.id);
      if (node) {
        writable(node);
        const incident = edges.filter((e) => e.from === node.id || e.to === node.id);
        if (tree) {
          check(
            incident.length === 1 && incident[0].to === node.id && incident[0].id === cmd.link,
            'Only a leaf and its named link can be removed.',
          );
          endpoints(writable(incident[0]));
          edges.splice(edges.indexOf(incident[0]), 1);
        } else check(!incident.length, 'Remove the attached connectors first.');
        nodes.splice(nodes.indexOf(node), 1);
      } else {
        const e = findEdge(cmd.id);
        endpoints(e);
        edges.splice(edges.indexOf(e), 1);
      }
      break;
    }
    case 'arrange': {
      record(cmd, ['action', 'positions']);
      const p = cmd.positions;
      check(Array.isArray(p) && p.length === nodes.length, 'Incomplete layout.');
      nodes.forEach((n, i) => {
        record(p[i], ['id', 'x', 'y']);
        check(p[i].id === n.id, 'Layout changed node identity.');
        if (p[i].x !== n.x || p[i].y !== n.y) Object.assign(writable(n), { x: p[i].x, y: p[i].y });
      });
      break;
    }
    case 'dag':
      record(cmd, ['action', 'enabled']);
      next.dag = cmd.enabled;
      break;
    default:
      throw new Error('Unknown graph command.');
  }
  return validate(next);
}

function seal(doc) {
  for (const list of [doc.nodes, doc.edges, doc.groups]) {
    list.forEach(Object.freeze);
    Object.freeze(list);
  }
  return Object.freeze(doc);
}
export function session(doc) {
  let current = seal(validate(structuredClone(doc))),
    revision = 0,
    moved;
  const past = [],
    future = [];
  function commit(cmd, base) {
    check(base === revision, 'The graph changed. Retry against the current revision.');
    const next = apply(current, cmd);
    if (JSON.stringify(next) === JSON.stringify(current)) return false;
    // Keep this edit hint in history only. Undo and redo of a move touch
    // the same card, even if the user has since selected a different one.
    moved = cmd.action === 'move' ? cmd.id : undefined;
    past.push({ doc: current, moved });
    if (past.length > 30) past.shift();
    current = seal(next);
    future.length = 0;
    revision++;
    return true;
  }
  function step(from, to) {
    if (!from.length) return false;
    const entry = from.pop();
    moved = entry.moved;
    to.push({ doc: current, moved });
    current = entry.doc;
    revision++;
    return true;
  }
  return {
    get doc() {
      return current;
    },
    get moved() {
      return moved;
    },
    get revision() {
      return revision;
    },
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
    commit,
    undo: () => step(past, future),
    redo: () => step(future, past),
  };
}
