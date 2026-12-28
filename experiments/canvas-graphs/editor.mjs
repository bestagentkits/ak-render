import { colors, fresh, session, types } from './graph.mjs';
import { editable, published } from './handoff.mjs';
import { stage, vacancy } from './stage.mjs';

const $ = (id) => document.getElementById(id);
const s = session(JSON.parse($('source').textContent));
const mind = s.doc.type === 'mind-map';
const architecture = s.doc.type === 'architecture';
let selection = s.doc.nodes[0].id;
let board = s.doc.type === 'general';
let linking = false,
  draft = false,
  busy = false;
let saved = JSON.stringify(s.doc);

$('studio').innerHTML = `
<header>
  <strong class="brand"><svg viewBox="0 0 30 30" width="30" height="30" aria-hidden="true"><rect width="30" height="30" rx="9" fill="currentColor"/><path d="M8 20L15 9 22 20Z" stroke="#fff" stroke-width="2" fill="none"/><g fill="#fff"><circle cx="8" cy="20" r="3"/><circle cx="15" cy="9" r="3"/><circle cx="22" cy="20" r="3"/></g></svg>Canvas Studio</strong>
  <nav aria-label="Workspace"><button id="white">Whiteboard</button><button id="diagram">Diagram</button></nav>
  <div class="actions"><button id="undo">Undo</button><button id="redo">Redo</button><button id="publish" title="Static reader HTML without project source">Publish</button><button id="copy" class="primary" title="Editable private HTML">Save copy</button></div>
</header>
<div class="title"><div><span id="kind" class="eyebrow"></span><h1 id="name"></h1></div><div id="status" role="status"></div></div>
<div class="work">
  <section class="canvas">
    <div class="bar">
      <button id="add" class="primary"></button>
      <button id="connect">Connect</button>
      <div class="grow"></div>
      <select id="direction" aria-label="Layout direction"><option value="LR">Left to right</option><option value="TB">Top to bottom</option></select>
      <button id="arrange">Re-layout</button>
    </div>
    <div id="surface" aria-label="Drawing area"></div>
    <div class="bar foot">
      <span id="counts"></span><div class="grow"></div>
      <button id="out" aria-label="Zoom out">−</button><output id="zoom"></output><button id="in" aria-label="Zoom in">+</button><button id="fit">Fit</button>
    </div>
  </section>
  <aside>
    <div class="row"><span class="eyebrow">Inspector</span><small id="identity"></small></div>
    <label>Selection<select id="choose"></select></label>
    <form id="properties">
      <div id="ends">
        <label>From<select id="from"></select></label>
        <label>To<select id="to"></select></label>
      </div>
      <label>Label<input id="label" autocomplete="off"></label>
      <label id="proto">Protocol<input id="protocol" autocomplete="off"></label>
      <div id="appearance">
        <label>Card style<select id="shape"></select></label>
        <fieldset><legend>Color</legend><div id="swatches"></div></fieldset>
      </div>
      <div class="row"><button class="primary" id="apply">Apply</button><button type="button" id="cancel">Reset</button><button type="button" id="remove">Remove</button></div>
    </form>
    <hr>
    <label class="check"><input id="dag" type="checkbox"> Require a DAG</label>
    <p id="rule"></p>
    <button id="json">Download JSON</button>
  </aside>
</div>
<details><summary>Keyboard and offline files</summary>
<p>Tab to the selected item. Page Up and Page Down cycle through nodes and links. Enter edits its label. Arrow keys move a card, Shift moves 32 px. Escape cancels a drag or draft. Ctrl or ⌘ + Z undoes a change, Shift redoes it.</p>
<p>Drag the background to pan. Whiteboard places sticky notes freely. Diagram adds cards and snaps drags to an 8 px grid. Connect from the selected card, then pick a destination. Re-layout changes positions only.</p>
<p>Save copy downloads private editable HTML. Publish downloads a static page with every visible note and connection. Download JSON saves the source. No file is overwritten by the editor.</p></details>`;
$('name').textContent = s.doc.title;
$('kind').textContent =
  `${{ architecture: 'Architecture', 'mind-map': 'Mind map', general: 'General graph' }[s.doc.type]}   /   Offline`;
for (const name of types) $('shape').add(new Option(name, name));
for (const name of colors) {
  const label = document.createElement('label');
  const radio = document.createElement('input');
  radio.type = 'radio';
  radio.name = 'color';
  radio.value = name;
  radio.setAttribute('aria-label', name);
  label.title = name;
  label.append(radio);
  $('swatches').append(label);
}

function status(message, error = false) {
  $('status').textContent = message;
  $('status').dataset.error = String(error);
}
function ready() {
  if (busy || art.isDragging()) return false;
  if (draft) {
    status('Apply your changes or reset the inspector first.', true);
    return false;
  }
  return true;
}
const art = stage($('surface'), {
  doc: () => s.doc,
  revision: () => s.revision,
  selection: () => selection,
  pick,
  ready,
  commit,
  snap: () => (board ? 1 : 8),
  zoom: (value) => {
    $('zoom').textContent = `${value}%`;
  },
  edit: () => {
    $('label').focus();
    $('label').select();
  },
});
const node = (id) => s.doc.nodes.find((n) => n.id === id);
const edge = (id) => s.doc.edges.find((e) => e.id === id);
const selectedNode = () => node(selection) ?? node(edge(selection).from);

function historyButtons() {
  $('undo').disabled = !s.canUndo;
  $('redo').disabled = !s.canRedo;
}
function toolbar() {
  historyButtons();
  $('counts').textContent = `${s.doc.nodes.length} nodes · ${s.doc.edges.length} links`;
  $('dag').checked = s.doc.dag;
  $('dag').disabled = mind;
  $('rule').textContent = mind
    ? 'One root, one parent per topic. Add a child to the selected topic.'
    : s.doc.dag
      ? 'Cycles are blocked. Links point from source to destination.'
      : 'Return paths and cycles are allowed.';
  $('white').setAttribute('aria-pressed', String(board));
  $('diagram').setAttribute('aria-pressed', String(!board));
  $('add').textContent = board ? '+ Sticky note' : mind ? '+ Child topic' : '+ Add node';
  $('connect').hidden = mind;
}
function inspect() {
  draft = false;
  const n = node(selection);
  const current = n ?? edge(selection);
  const part = !!n && !linking;
  const from = linking ? selectedNode().id : current.from;
  const to = linking ? (s.doc.nodes.find((item) => item.id !== from)?.id ?? from) : current.to;
  const locked = !linking && (current.locked || (!part && (node(from).locked || node(to).locked)));
  $('identity').textContent = linking ? 'New link' : (locked ? 'Locked · ' : '') + selection;
  $('choose').value = selection;
  $('ends').hidden = part;
  $('appearance').hidden = !part;
  $('proto').hidden = part || !architecture;
  $('label').value = linking ? '' : current.label;
  $('label').required = part;
  $('protocol').value = linking ? '' : (current.protocol ?? '');
  if (part) {
    $('shape').value = n.shape;
    $('properties').elements.color.value = n.color;
  } else {
    $('from').value = from;
    $('to').value = to;
  }
  for (const el of $('properties').elements) el.disabled = !!locked;
  $('to').disabled = !!locked || mind;
  $('apply').textContent = linking ? 'Create link' : 'Apply';
  $('apply').disabled = !linking;
  $('cancel').textContent = linking ? 'Cancel' : 'Reset';
  $('remove').hidden = linking || (mind && !part);
  $('remove').textContent = mind ? 'Remove leaf + link' : 'Remove';
}
function draw(refit = false) {
  if (!node(selection) && !edge(selection)) selection = s.doc.nodes[0].id;
  linking = false;
  const names = new Map(s.doc.nodes.map((n) => [n.id, n.label]));
  const nodes = s.doc.nodes.map((n) => new Option(`${n.label} · ${n.id}`, n.id));
  const edges = s.doc.edges.map(
    (e) => new Option(`${names.get(e.from)} → ${names.get(e.to)} · ${e.id}`, e.id),
  );
  $('choose').replaceChildren(...nodes, ...edges);
  for (const end of ['from', 'to'])
    $(end).replaceChildren(...nodes.map((item) => item.cloneNode(true)));
  toolbar();
  inspect();
  art.draw(refit);
}
function refresh(refit = false) {
  if (!s.moved) return draw(refit);
  art.place(s.moved);
  historyButtons();
}
function pick(id) {
  if (linking && node(id)) {
    $('to').value = id;
    status('Choose Create link to connect the selected nodes.');
    return false;
  }
  if (!ready()) return false;
  selection = id;
  linking = false;
  inspect();
  art.highlight();
  status(`Selection · ${selection}`);
  return true;
}
function commit(cmd, base = s.revision, nextId = selection) {
  try {
    if (!s.commit(cmd, base)) {
      inspect();
      status('No changes.');
      return true;
    }
    selection = nextId;
    refresh(cmd.action === 'arrange');
    status('Updated · Save a copy to keep your changes.');
    return true;
  } catch (error) {
    status(error.message, true);
    return false;
  }
}
function add() {
  if (!ready()) return;
  const parent = selectedNode();
  const id = fresh(s.doc, 'node');
  const shape = board ? 'note' : mind ? 'topic' : 'service';
  if (
    commit(
      {
        action: 'add',
        id,
        shape,
        color: board ? 'sand' : 'mint',
        label: `New ${shape}`,
        ...vacancy(s.doc.nodes, parent),
        ...(mind ? { parent: parent.id, link: fresh(s.doc, 'link') } : {}),
      },
      s.revision,
      id,
    )
  ) {
    art.reveal();
    $('label').focus();
    $('label').select();
  }
}
function cancel() {
  if (art.isDragging()) {
    art.cancel();
    return;
  }
  linking = false;
  inspect();
  status('Inspector reset.');
}
function travel(redo) {
  if (!ready()) return;
  if (redo ? s.redo() : s.undo()) {
    refresh();
    art.reveal();
    status(redo ? 'Change restored.' : 'Change undone.');
  }
}
$('choose').onchange = () => {
  if (pick($('choose').value)) art.reveal();
  else $('choose').value = selection;
};
$('connect').onclick = () => {
  if (!ready()) return;
  linking = true;
  inspect();
  draft = true;
  status('Pick a destination on the board or in the inspector.');
  $('to').focus();
};
$('properties').oninput = () => {
  draft = true;
  $('apply').disabled = false;
  status('Unsaved inspector changes');
};
$('properties').onsubmit = (e) => {
  e.preventDefault();
  const label = $('label').value.trim();
  if (!linking && node(selection)) {
    commit({
      action: 'edit',
      id: selection,
      label,
      shape: $('shape').value,
      color: $('properties').elements.color.value,
    });
  } else {
    const id = linking ? fresh(s.doc, 'link') : selection;
    const protocol = $('protocol').value.trim();
    commit(
      {
        action: linking ? 'connect' : 'reconnect',
        id,
        from: $('from').value,
        to: $('to').value,
        label,
        ...(architecture && protocol ? { protocol } : {}),
      },
      s.revision,
      id,
    );
  }
};
$('cancel').onclick = cancel;
$('remove').onclick = () => {
  if (!ready()) return;
  const link = s.doc.edges.find((e) => e.to === selection);
  commit(
    { action: 'remove', id: selection, ...(mind ? { link: link?.id } : {}) },
    s.revision,
    link?.from ?? s.doc.nodes[0].id,
  );
};
$('dag').onchange = () => {
  if (!ready() || !commit({ action: 'dag', enabled: $('dag').checked }))
    $('dag').checked = s.doc.dag;
};
$('white').onclick = () => {
  if (ready()) {
    board = true;
    toolbar();
    status('Sticky notes · Free placement');
  }
};
$('diagram').onclick = () => {
  if (ready()) {
    board = false;
    toolbar();
    status('Diagram · 8 px grid');
  }
};
$('add').onclick = add;
$('undo').onclick = () => travel(false);
$('redo').onclick = () => travel(true);
$('fit').onclick = art.fit;
$('in').onclick = () => art.by(1.2);
$('out').onclick = () => art.by(1 / 1.2);
window.addEventListener('keydown', (e) => {
  if (e.isComposing || busy) return;
  if (e.key === 'Escape') {
    cancel();
    return;
  }
  if (e.target.closest('input,textarea,select')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    travel(e.shiftKey);
  }
});
window.addEventListener('beforeunload', (e) => {
  if (draft || saved !== JSON.stringify(s.doc)) {
    e.preventDefault();
    e.returnValue = true;
  }
});

function download(name, type, make) {
  if (!ready()) return;
  try {
    const url = URL.createObjectURL(new Blob([make()], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    if (name !== 'published.html') saved = JSON.stringify(s.doc);
    status(`Download requested · ${name}`);
  } catch (error) {
    status(error.message, true);
  }
}
$('json').onclick = () => download('board.json', 'application/json', () => JSON.stringify(s.doc));
$('copy').onclick = () =>
  download('board.editable.html', 'text/html', () =>
    editable(s.doc, {
      css: $('skin').textContent,
      code: $('editor').textContent,
      worker: $('layout').textContent,
    }),
  );
$('publish').onclick = () => download('published.html', 'text/html', () => published(s.doc));

$('arrange').onclick = () => {
  if (!ready()) return;
  const base = s.revision;
  busy = true;
  $('studio').inert = true;
  status('Arranging the graph…');
  let worker, url, timer;
  function finish(message) {
    clearTimeout(timer);
    worker?.terminate();
    if (url) URL.revokeObjectURL(url);
    busy = false;
    $('studio').inert = false;
    if (message) status(message, true);
  }
  try {
    url = URL.createObjectURL(new Blob([$('layout').textContent], { type: 'text/javascript' }));
    worker = new Worker(url);
    timer = setTimeout(() => finish('Layout timed out. The previous positions are intact.'), 8000);
    worker.onerror = () => finish('Layout unavailable. The graph is unchanged.');
    worker.onmessage = (event) => {
      finish(event.data.error);
      if (event.data.positions)
        commit({ action: 'arrange', positions: event.data.positions }, base);
    };
    worker.postMessage({ doc: s.doc, direction: $('direction').value });
  } catch (error) {
    finish(error.message);
  }
};
draw(true);
status('Local file · Experimental');
