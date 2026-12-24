/** Small DOM helpers of the deck editor. */

let ids = 0;
/** How each typed field hands over a value it has not reported yet. */
const unsent = new WeakMap();

/** Report what is being typed in the focused field, before anything reads the deck. */
export function flushField() {
  unsent.get(document.activeElement)?.();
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

export function input(type, value, onChange) {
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
      // A half-typed figure such as "1e" reads as empty; it erases nothing.
      if (control.value === sent || control.validity.badInput) return;
      sent = control.value;
      onChange(control.value);
    };
    control.addEventListener('change', send);
    unsent.set(control, send);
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

/** Replace the content of `root`, keeping focus on the control with the same key. */
export function redraw(root, nodes) {
  const active = document.activeElement;
  const key = root.contains(active) ? active.dataset.key : undefined;
  root.replaceChildren(...nodes);
  if (key === undefined) return;
  root.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
