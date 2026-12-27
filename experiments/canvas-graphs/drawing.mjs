import { escapeAttribute as attr, escapeText as text } from '../../dist/render/escape.js';
import { graphemes, graphOf, HEIGHT, WIDTH } from './graph.mjs';

const palettes = {
  mint: ['#d9f1df', '#166553'],
  sand: ['#ffebaf', '#885311'],
  iris: ['#e9e2fd', '#594195'],
  coral: ['#ffddd0', '#9a4225'],
  sky: ['#daebff', '#285794'],
};
const marks = {
  service: 'M0 1h14v5H0z M0 9h14v5H0z M3 4h1 M3 12h1',
  store: 'M0 3C0-1 14-1 14 3V12C14 16 0 16 0 12Z M0 3C0 7 14 7 14 3 M0 8C0 12 14 12 14 8',
  gateway: 'M7 0L14 7 7 14 0 7Z M4 7h6 M8 5l2 2-2 2',
  topic: 'M0 7L7 7M7 7L11 2M7 7L11 12M11 0h3v3h-3z M11 11h3v3h-3z M0 5h3v4H0z',
  note: 'M0 0H14V10L10 14H0Z M10 14V10H14 M4 4H10 M4 7H8',
};
const round = (n) => Math.round(n * 10) / 10;
export function lines(label) {
  const chars = graphemes(label);
  const result = [];
  while (chars.length > 17) {
    const space = chars.lastIndexOf(' ', 17);
    const split =
      space >= 1 && chars.length - space - 1 <= 17 * (2 - result.length) ? space + 1 : 17;
    result.push(chars.splice(0, split).join('').trim());
  }
  result.push(chars.join('').trim());
  return result;
}
// Static SVG must also fit without a browser. Estimate semibold system-ui
// advances in ems by base letter, counting accents with their grapheme.
// SVG textLength can stretch a short line, so account for thin glyphs too.
function advance(grapheme) {
  const c = grapheme[0];
  if (/[ ijl]/u.test(c)) return 0.32;
  if (/[IJfrt.,:;']/u.test(c)) return 0.48;
  if (/[csz]/u.test(c)) return 0.55;
  if (/[MWm]/u.test(c)) return 1;
  if (c === 'w' || grapheme.includes('\u031b')) return 0.9;
  if (/[DGHNOQU]/u.test(c)) return 0.82;
  if (/[A-Z]/u.test(c)) return 0.73;
  if (/[a-z0-9]/u.test(c)) return 0.67;
  return 1;
}
function fit(label, max, size = 16) {
  const estimated = graphemes(label.normalize('NFD')).reduce((sum, c) => sum + advance(c), 0);
  return estimated * size > max ? ` textLength="${max}" lengthAdjust="spacingAndGlyphs"` : '';
}

export function nodeSvg(node, group, edit) {
  const [paper, ink] = palettes[node.color];
  const note = node.shape === 'note';
  const fill = note ? paper : '#fffefa';
  const corner = note ? `<path d="M166 100V82H184Z" fill="${ink}" opacity=".25"/>` : '';
  const rows = lines(node.label);
  const body = rows
    .map(
      (row, i) =>
        `<text x="16" y="${65 + (i - (rows.length - 1) / 2) * 18}" font-size="16" font-weight="650" fill="#172b38"${fit(row, 152)}>${text(row)}</text>`,
    )
    .join('');
  const controls = edit ? ` role="button" tabindex="0" aria-label="${attr(node.label)}"` : '';
  const tag = (group ?? node.shape).toUpperCase();
  return (
    '<g data-node-id="' +
    node.id +
    '" transform="translate(' +
    node.x +
    ' ' +
    node.y +
    ')"' +
    controls +
    '>' +
    '<rect class="tile" x="0" y="0" width="184" height="100" rx="' +
    (note ? 4 : 14) +
    '" fill="' +
    fill +
    '" stroke="' +
    ink +
    '" stroke-opacity=".42" stroke-width="1.25"/>' +
    corner +
    '<rect x="12" y="9" width="24" height="24" rx="7" fill="' +
    (note ? '#ffffff' : paper) +
    '" fill-opacity="' +
    (note ? '.55' : '1') +
    '"/>' +
    '<path transform="translate(17 14)" d="' +
    marks[node.shape] +
    '" fill="none" stroke="' +
    ink +
    '" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<text x="43" y="25" font-weight="700" letter-spacing=".7" font-size="11" fill="' +
    ink +
    '"' +
    fit(tag, 128, 13) +
    '>' +
    text(tag) +
    '</text>' +
    body +
    '</g>'
  );
}

// Each pair gets separate lanes for reciprocal and parallel edges. No
// reordering of the semantic list, even when both endpoints coincide.
export function links(doc) {
  const graph = graphOf(doc);
  const byID = new Map(doc.nodes.map((n) => [n.id, n]));
  const pair = (e) => [e.from, e.to].sort().join('|');
  const counts = new Map();
  const seen = new Map();
  for (const e of graph.edges) counts.set(pair(e), (counts.get(pair(e)) ?? 0) + 1);
  return graph.edges.map((edge, i) => {
    const key = pair(edge);
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    const from = byID.get(edge.from),
      to = byID.get(edge.to);
    let lane = edge.from === edge.to ? index : index - (counts.get(key) - 1) / 2;
    // Keep a long, single connector's caption off an intervening card.
    // A bend is display geometry only. Never reorder or redirect an edge.
    if (lane === 0 && from !== to) {
      const midX = (from.x + to.x + WIDTH) / 2,
        midY = (from.y + to.y + HEIGHT) / 2;
      const horizontal = Math.abs(to.x - from.x) * HEIGHT >= Math.abs(to.y - from.y) * WIDTH;
      for (const n of doc.nodes) {
        if (
          n === from ||
          n === to ||
          midX < n.x - 24 ||
          midX > n.x + WIDTH + 24 ||
          midY < n.y - 24 ||
          midY > n.y + HEIGHT + 24
        )
          continue;
        const before = horizontal ? n.y - midY : n.x - midX;
        const after = before + (horizontal ? HEIGHT : WIDTH);
        lane = (Math.abs(before) < Math.abs(after) ? before - 54 : after + 54) / 36;
        break;
      }
    }
    return { id: doc.edges[i].id, label: edge.label, from, to, lane };
  });
}

function curve(a, b, lane) {
  const x = a.x + WIDTH / 2,
    y = a.y + HEIGHT / 2,
    tx = b.x + WIDTH / 2,
    ty = b.y + HEIGHT / 2;
  if (a.id === b.id || (x === tx && y === ty)) {
    const rise = 72 + Math.abs(lane) * 38;
    return {
      d: `M${x + 40} ${a.y}c60 ${-rise} -140 ${-rise} -80 -3`,
      x,
      y: round(a.y - rise * 0.75),
    };
  }
  const horizontal = Math.abs(tx - x) * HEIGHT >= Math.abs(ty - y) * WIDTH;
  const dx = horizontal ? (Math.sign(tx - x) * WIDTH) / 2 : 0;
  const dy = horizontal ? 0 : (Math.sign(ty - y) * HEIGHT) / 2;
  const bend = lane * 48;
  const mx = (x + tx) / 2,
    my = (y + ty) / 2;
  const p = horizontal ? [mx, y + bend, mx, ty + bend] : [x + bend, my, tx + bend, my];
  return {
    d: `M${x + dx} ${y + dy}C${p.join(' ')} ${tx - dx - 3 * Math.sign(dx)} ${ty - dy - 3 * Math.sign(dy)}`,
    x: mx + (horizontal ? 0 : bend * 0.75),
    y: my + (horizontal ? bend * 0.75 : 0),
  };
}
export function connector({ from, to, label, lane }, edit, drag) {
  const { d, x, y } = curve(
    drag?.id === from.id ? drag : from,
    drag?.id === to.id ? drag : to,
    lane,
  );
  const width = Math.min(210, Math.max(44, Array.from(label).length * 7.2 + 24));
  const chip = label
    ? `<g transform="translate(${x} ${y})"><rect x="${-width / 2}" y="-12" width="${width}" height="24" rx="12" stroke="#ccd6d2" fill="#fffefa"/><text y="4" text-anchor="middle" font-size="12" fill="#34534c" font-weight="600"${fit(label, width - 12, 12)}>${text(label)}</text></g>`
    : '';
  return (
    (edit
      ? `<path d="${d}" fill="none" stroke="transparent" stroke-width="20" pointer-events="stroke"/>`
      : '') +
    '<path class="wire" d="' +
    d +
    '" fill="none" stroke="#728e87" stroke-width="2" marker-end="url(#tip)"/>' +
    chip
  );
}

export function extent(doc, wires) {
  let padding = 28;
  for (const e of wires) {
    const { x, y } = curve(e.from, e.to, e.lane);
    const half = e.label ? Math.min(105, Array.from(e.label).length * 3.6 + 12) : 0;
    padding = Math.max(padding, half - x + 10, 24 - y);
    if (e.lane !== 0 || e.from === e.to) padding = Math.max(padding, Math.abs(e.lane) * 36 + 32);
  }
  return {
    padding,
    width: Math.max(...doc.nodes.map((n) => n.x)) + WIDTH + padding * 2,
    height: Math.max(...doc.nodes.map((n) => n.y)) + HEIGHT + padding * 2,
  };
}

export function drawing(doc, edit = false) {
  const wires = links(doc);
  const { width, height, padding } = extent(doc, wires);
  const groups = new Map(doc.groups.map((g) => [g.id, g.label]));
  const nodes = doc.nodes.map((n) => nodeSvg(n, groups.get(n.group), edit));
  const edges = wires.map((e) => {
    const { id, from, to, label } = e;
    const attrs = edit
      ? ` role="button" tabindex="0" aria-label="${attr(`${from.label} → ${to.label}${label ? ` · ${label}` : ''}`)}"`
      : '';
    return `<g data-edge-id="${id}" data-from="${from.id}" data-to="${to.id}"${attrs}>${connector(e, edit)}</g>`;
  });
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" font-family="system-ui,sans-serif" viewBox="' +
    [-padding, -padding, width, height].join(' ') +
    '" aria-label="' +
    attr(doc.title) +
    '" role="' +
    (edit ? 'group' : 'img') +
    '">' +
    '<defs><marker id="tip" markerWidth="7" markerHeight="7" orient="auto" refX="6" refY="3.5"><path fill="#728e87" d="M0 0L7 3.5 0 7 2 3.5Z"/></marker></defs>' +
    edges.join('') +
    nodes.join('') +
    '</svg>'
  );
}
