/** Small DOM builders. No markup strings: untrusted names only ever become text. */
type Attrs = Record<string, string | number | boolean | undefined | ((event: never) => void)>;
type Child = Node | string | null | undefined | false;

/**
 * Listeners given to `h`, kept beside the element so that `morph` can hand them
 * on. An element hears each type once; a type it no longer wants stays empty.
 */
const handlers = new WeakMap<Element, Map<string, EventListener | undefined>>();
/** Controls typed into since they last committed or were drawn afresh. */
const typing = new WeakSet<Element>();

/**
 * Whether a control shows something other than what is stored. Typing a value
 * back leaves nothing to commit, and half a number reads as empty but is bad
 * input. A colour input reads in small letters however the colour is stored. A
 * choice commits as it is made, so for one the note is enough.
 */
const holds = (element: Element): boolean =>
  typing.has(element) &&
  !(
    element instanceof HTMLInputElement &&
    element.value ===
      (element.type === 'color' ? element.defaultValue.toLowerCase() : element.defaultValue) &&
    !element.validity.badInput
  );

function listen(element: Element, type: string, listener: EventListener): void {
  let own = handlers.get(element);
  if (!own) {
    own = new Map();
    handlers.set(element, own);
  }
  // A control that commits on change holds uncommitted input until then.
  if (type === 'change' && !own.has(type))
    element.addEventListener('input', () => typing.add(element));
  if (!own.has(type))
    element.addEventListener(type, (event) => {
      if (type === 'change') typing.delete(element);
      handlers.get(element)?.get(type)?.(event);
    });
  own.set(type, listener);
}

function fill(element: Element, attrs: Attrs, children: Child[]) {
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function')
      listen(element, name.slice(2), value as unknown as EventListener);
    else element.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) if (child || child === '') element.append(child);
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  fill(element, attrs, children);
  return element;
}

export function s<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): SVGElementTagNameMap[K] {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  fill(element, attrs, children);
  return element;
}

export const button = (label: string, onclick: () => void, attrs: Attrs = {}): HTMLButtonElement =>
  h('button', { type: 'button', onclick, ...attrs }, label);

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const isControl = (node: Node): node is Control =>
  node instanceof HTMLInputElement ||
  node instanceof HTMLSelectElement ||
  node instanceof HTMLTextAreaElement;

/** What makes a node the same control from one render to the next. */
function identity(node: Node): string {
  if (!(node instanceof Element)) return node.nodeName;
  const named = ['data-action', 'data-field', 'aria-label', 'data-id', 'type', 'class']
    .map((name) => node.getAttribute(name) ?? '')
    .join('|');
  const title = node.tagName === 'SECTION' ? (node.firstElementChild?.textContent ?? '') : '';
  return `${node.tagName}|${named}|${title}`;
}

function update(old: Node, next: Node): void {
  if (old === next) return;
  if (!(old instanceof Element) || !(next instanceof Element)) {
    if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue;
    return;
  }
  // Asked before the new attributes change what counts as stored.
  const kept = old === document.activeElement && holds(old);
  for (const { name } of [...old.attributes])
    if (!next.hasAttribute(name)) old.removeAttribute(name);
  for (const { name, value } of next.attributes)
    if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  const own = handlers.get(old);
  for (const type of own?.keys() ?? []) own?.set(type, undefined);
  for (const [type, listener] of handlers.get(next) ?? [])
    if (listener) listen(old, type, listener);
  morph(old, [...next.childNodes]);
  if (!isControl(old) || !isControl(next) || old.type === 'file') return;
  if (kept) return;
  if (old.value !== next.value) old.value = next.value;
  typing.delete(old);
}

/**
 * Make `parent` show `next` while keeping the elements it already has, so that
 * the control a person is on, or is pressing, stays the same element.
 */
export function morph(parent: Node, next: ReadonlyArray<Node | string>): void {
  const wanted = next.map((node) =>
    typeof node === 'string' ? document.createTextNode(node) : node,
  );
  for (const [index, node] of wanted.entries()) {
    const id = identity(node);
    let at = parent.childNodes[index];
    // Drop what stands before a later match; moving the match would take focus off it.
    if (at && identity(at) !== id) {
      const rest = [...parent.childNodes].slice(index + 1);
      const found = rest.findIndex((child) => identity(child) === id);
      if (found >= 0) {
        for (let i = 0; i <= found; i += 1) parent.childNodes[index]?.remove();
        at = parent.childNodes[index];
      }
    }
    if (at && identity(at) === id) update(at, node);
    else parent.insertBefore(node, at ?? null);
  }
  while (parent.childNodes.length > wanted.length) parent.lastChild?.remove();
}

/** Whether the focused control holds what was typed and not yet committed. */
export const uncommitted = (): boolean =>
  document.activeElement !== null && holds(document.activeElement);

/** Whether a key press belongs to a field rather than to the canvas. */
export const inField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName));
