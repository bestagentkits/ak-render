/** Small DOM helpers of the deck editor. */

let ids = 0;
/** For each typed field: how to report what it holds, and how to show a new value. */
const typed = new WeakMap();

/** Report what is being typed in the focused field, before anything reads the deck. */
export function flushField() {
  typed.get(document.activeElement)?.send();
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function textButton(label, onClick, extra = '') {
  const control = el('button', `ak-ed-btn ak-ed-btn--text ${extra}`.trim(), label);
  control.type = 'button';
  control.addEventListener('click', onClick);
  return control;
}

/** A labelled form control; `key` keeps focus on it when the panel is redrawn. */
export function field(label, control, key) {
  ids += 1;
  control.id = `ak-de-f${ids}`;
  if (key !== undefined) control.dataset.key = key;
  const wrap = el('div', 'ak-de-field');
  const name = el('label', 'ak-de-label', label);
  name.htmlFor = control.id;
  wrap.append(name, control);
  return wrap;
}

export function input(type, value, onChange, onBadInput) {
  const control = el('input', 'ak-de-input');
  control.type = type;
  if (type === 'checkbox') {
    control.className = 'ak-de-check';
    control.checked = value === true;
    control.addEventListener('change', () => onChange(control.checked));
  } else {
    control.value = value ?? '';
    let sent = control.value;
    const send = () => {
      // A half-typed figure such as "1e" reads as empty: it erases nothing,
      // and it does not stay on screen as if it had been taken.
      if (control.validity.badInput || control.validity.valueMissing) {
        // Writing the value it already reports would leave the typed text.
        control.value = '0';
        control.value = sent;
        onBadInput?.();
        return;
      }
      if (control.value === sent) return;
      sent = control.value;
      onChange(control.value);
    };
    control.addEventListener('change', send);
    // No change is reported when an empty field is left holding such text.
    control.addEventListener('blur', () => {
      if (control.validity.badInput && document.activeElement !== control) send();
    });
    typed.set(control, {
      send,
      show(next) {
        const unsent = control.value !== sent || control.validity.badInput;
        if (unsent && document.activeElement === control) return;
        // Writing the same text would move the caret and drop the selection.
        if (control.value !== next) control.value = next;
        sent = control.value;
      },
    });
  }
  return control;
}

export function select(options, value, onChange) {
  const control = el('select', 'ak-de-input');
  for (const [key, label] of options) {
    const option = el('option', '', label);
    option.value = key;
    control.append(option);
  }
  control.value = value ?? '';
  control.addEventListener('change', () => onChange(control.value));
  return control;
}

export function heading(text) {
  return el('h3', 'ak-ed-panel-heading', text);
}

const sameControl = (a, b) =>
  a.nodeName === b.nodeName && a.type === b.type && a.dataset?.key === b.dataset?.key;

/** Make `old` read as `next` does, keeping the element and so its listeners. */
function update(old, next) {
  if (old.nodeType === Node.TEXT_NODE) {
    if (old.data !== next.data) old.data = next.data;
    return;
  }
  // Read before the children move: a select loses its value with its options.
  const { value, checked } = next;
  for (const { name } of [...old.attributes]) {
    if (!next.hasAttribute(name)) old.removeAttribute(name);
  }
  for (const { name, value: held } of next.attributes) {
    if (old.getAttribute(name) !== held) old.setAttribute(name, held);
  }
  updateChildren(old, [...next.childNodes]);
  if (typed.has(old)) typed.get(old).show(value);
  else if (old.type === 'checkbox') old.checked = checked;
  else if (old.nodeName === 'SELECT') old.value = value;
}

function updateChildren(parent, nodes) {
  nodes.forEach((next, i) => {
    const old = parent.childNodes[i];
    if (old === undefined) parent.append(next);
    else if (sameControl(old, next)) update(old, next);
    else parent.replaceChild(next, old);
  });
  while (parent.childNodes.length > nodes.length) parent.lastChild.remove();
}

/**
 * Show `nodes` in `root`. While `scope` names the same thing, controls are
 * updated where they are, so typing, the selection and a press that is under
 * way survive the redraw; a control's listeners must therefore read what is
 * current when they run. Focus stays on the control with the same key.
 */
export function redraw(root, nodes, scope) {
  const active = document.activeElement;
  const key = root.contains(active) ? active.dataset.key : undefined;
  if (root.dataset.scope === scope) updateChildren(root, nodes);
  else root.replaceChildren(...nodes);
  root.dataset.scope = scope;
  if (key === undefined || root.contains(document.activeElement)) return;
  root.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
