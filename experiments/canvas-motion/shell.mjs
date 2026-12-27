const $ = (id) => document.getElementById(id);
const status = (text, error = false) => {
  $('status').textContent = text;
  $('status').dataset.error = String(error);
};
const root = $('workspace');
const session = location.pathname.split('/').at(-2);
let mode,
  reply,
  view,
  original,
  busy = false;
const past = [],
  future = [];
const dirty = () => reply && JSON.stringify(reply.state) !== JSON.stringify(original);
function controls() {
  $('save').disabled = busy || !dirty();
  $('reset').disabled = busy || !dirty();
  $('undo').disabled = busy || !past.length;
  $('redo').disabled = busy || !future.length;
  root.inert = busy;
  for (const key of ['motion', 'scene']) $(key).setAttribute('aria-pressed', String(mode === key));
}

function element(tag, content, cls) {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (content !== undefined) item.textContent = content;
  return item;
}
function button(label, action, disabled = false) {
  const b = element('button', label);
  b.disabled = disabled;
  b.onclick = action;
  return b;
}
function field(label, control) {
  const group = element('label', label);
  group.append(control);
  return group;
}
function number(label, value, apply, disabled = false, step = 'any') {
  const input = element('input');
  input.type = 'number';
  input.step = step;
  input.value = value;
  input.disabled = disabled;
  input.onchange = () => {
    const next = input.valueAsNumber;
    if (Number.isFinite(next) && apply(next)) value = next;
    input.value = value;
  };
  return field(label, input);
}
function select(label, options, value, update, disabled = false) {
  const list = element('select');
  list.disabled = disabled;
  for (const entry of options) {
    const [key, name] = Array.isArray(entry) ? entry : [entry, entry];
    list.add(new Option(name, key));
  }
  list.value = String(value);
  list.id = 'choice-' + label.replaceAll(' ', '-');
  list.onchange = () => {
    const focused = document.activeElement === list;
    update(list.value);
    // Choosing a layer, object or vertex rebuilds its dependent controls.
    if (focused && !list.isConnected) $(list.id)?.focus({ preventScroll: true });
  };
  return field(label, list);
}
// A number input's change event runs while the browser is moving focus on
// Tab. Keep the form in place for scalar edits and roll back just that value
// on validation failure, so forward and backward traversal stay native.
function assign(owner, key, value, atMs) {
  const previous = owner[key];
  return change(
    () => {
      owner[key] = value;
    },
    {
      atMs,
      rollback() {
        if (previous === undefined) delete owner[key];
        else owner[key] = previous;
      },
    },
  );
}
function change(fn, edit) {
  if (busy) return;
  const prior = structuredClone(reply.state);
  try {
    fn();
    view.validate?.();
    if (edit) view.refresh?.(edit.atMs);
    else view.render();
  } catch (error) {
    if (edit) edit.rollback();
    else {
      reply.state = prior;
      view.render();
    }
    status(error.message, true);
    return false;
  }
  past.push(prior);
  if (past.length > 40) past.shift();
  future.length = 0;
  controls();
  status(mode === 'motion' ? 'Unsaved changes' : 'Unsaved changes · Preview to update the scene');
  return true;
}
function restore(from, to) {
  if (busy || !from.length) return;
  to.push(reply.state);
  reply.state = from.pop();
  view.render();
  controls();
  status(mode === 'motion' ? 'Timeline updated' : 'Preview to update the scene');
}
async function request(target, action = 'open') {
  if (busy) return;
  const open = action === 'open';
  if (open && target === mode) return;
  if (open && dirty()) {
    status('Save or reset your changes before switching workspaces.', true);
    return;
  }
  busy = true;
  controls();
  view?.stop?.();
  status('Preparing the workspace…');
  try {
    const payload = { mode: target };
    if (!open) {
      payload.hash = reply.hash;
      payload.changes = target === 'motion' ? reply.state.tracks : reply.state.scene;
    }
    const result = await fetch(action === 'save' ? 'api/accept' : 'api/state', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ak-studio': session },
      body: JSON.stringify(payload),
    });
    const data = await result.json();
    if (!result.ok) throw new Error(data.error ?? 'The project could not be opened.');
    if (open) {
      const workspace =
        target === 'motion' ? await import('./motion.js') : await import('./scene.js');
      view?.dispose?.();
      mode = target;
      root.replaceChildren();
      root.hidden = false;
      $('cover').hidden = true;
      view = workspace.mount({
        root,
        current: () => reply,
        element,
        field,
        button,
        number,
        select,
        assign,
        change,
        status,
        preview: () => request(target, 'preview'),
      });
    }
    reply = data;
    if (action !== 'preview') {
      original = structuredClone(data.state);
      past.length = 0;
      future.length = 0;
    }
    view.render();
    if (view.poster) $('poster').src = view.poster();
    status(
      action === 'save'
        ? 'Saved to the local project.'
        : action === 'preview'
          ? 'Scene preview updated.'
          : 'Local project · Experimental',
    );
  } catch (error) {
    status(error.message, true);
  } finally {
    busy = false;
    controls();
  }
}
$('motion').onclick = () => request('motion');
$('scene').onclick = () => request('scene');
$('save').onclick = () => request(mode, 'save');
$('undo').onclick = () => restore(past, future);
$('redo').onclick = () => restore(future, past);
$('reset').onclick = () => {
  past.push(reply.state);
  if (past.length > 40) past.shift();
  reply.state = structuredClone(original);
  future.length = 0;
  view.render();
  controls();
  status(mode === 'motion' ? 'Changes reset.' : 'Changes reset. Preview to update the scene.');
};
window.addEventListener('beforeunload', (event) => {
  if (dirty()) {
    event.preventDefault();
    event.returnValue = true;
  }
});
