import { serializeJsonForScript, escapeText as text } from '../../dist/render/escape.js';
import { drawing } from './drawing.mjs';
import { graphOf, validate } from './graph.mjs';

function head(doc, editable) {
  const policy = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'${editable ? "; script-src 'unsafe-inline'; worker-src blob:" : ''}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${policy}"><title>${text(doc.title)}</title>`;
}

// The only executable bytes come from the local build. Saving reuses the
// original bundle and CSS, never a serialization of the live DOM.
export function editable(doc, { css, code, worker }) {
  validate(doc);
  return (
    head(doc, true) +
    '<style id="skin">' +
    css +
    '</style></head><body>' +
    '<main id="studio"></main><noscript><h1>' +
    text(doc.title) +
    '</h1>' +
    drawing(doc) +
    '<p>Open with JavaScript enabled to edit. Use Publish for a reader copy.</p></noscript>' +
    '<script id="source" type="application/json">' +
    serializeJsonForScript(doc) +
    '</script>' +
    '<script id="layout" type="application/octet-stream">' +
    worker +
    '</script>' +
    '<script id="editor">' +
    code +
    '</script></body></html>'
  );
}

export function published(doc) {
  validate(doc);
  const graph = graphOf(doc);
  const byId = new Map(graph.nodes.map((n) => [n.id, n.label]));
  const name = (id) => `${text(byId.get(id))} <small>${id}</small>`;
  const nodes = graph.nodes.map((n) => `<li>${name(n.id)}</li>`).join('');
  const groups = graph.groups
    .map(
      (g) => `<li>${text(g.label)} <small>${g.id}</small> — ${g.members.map(name).join(', ')}</li>`,
    )
    .join('');
  const edges = graph.edges
    .map(
      (e, i) =>
        `<li data-link="${doc.edges[i].id}">${name(e.from)} → ${name(e.to)}${e.label ? ` · ${text(e.label)}` : ''}</li>`,
    )
    .join('');
  return (
    head(doc, false) +
    '<style>body{margin:auto;padding:4vw;max-width:1150px;font:16px/1.6 system-ui;color:#18362f;background:#faf9f5}h1,h2{letter-spacing:-.035em;line-height:1.1}li,h1{overflow-wrap:anywhere}small{color:#516b65}figure{margin:0;overflow:auto;border-radius:18px;background:white;border:1px solid #dce5e0}svg{width:100%;min-width:740px;display:block}li{padding:.4em}li+li{border-top:1px solid #dce5e0}@media print{svg{min-width:0;max-height:70vh}li{break-inside:avoid}}</style></head><body><h1>' +
    text(doc.title) +
    '</h1><p>' +
    graph.nodes.length +
    ' nodes · ' +
    graph.edges.length +
    ' directed links</p><figure>' +
    drawing(doc) +
    '</figure><h2>Nodes</h2><ul>' +
    nodes +
    '</ul>' +
    (groups ? `<h2>Boundaries</h2><ul>${groups}</ul>` : '') +
    '<h2>Connections</h2>' +
    (edges ? `<ol>${edges}</ol>` : '<p>No connections</p>') +
    '</body></html>'
  );
}
