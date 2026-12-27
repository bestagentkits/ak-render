// Each write has a fixed native destination and an existing source span.
// There is no caller-provided object path, selector or source expression.
import { effectiveLocks } from '../../dist/design/index.js';
import { check } from '../canvas-import/markup.mjs';

const properties = new Map([
  ['text', ['text']],
  ['color', ['textStyle', 'color']],
  ['font-size', ['textStyle', 'fontSize']],
  ['font-weight', ['textStyle', 'fontWeight']],
  ['background-color', ['fills', 0, 'color']],
  ['gap', ['layout', 'gap']],
  ['padding', ['layout', 'padding']],
  ['border-radius', ['radius']],
]);
export function literal(field, value) {
  if (field === 'text') {
    check(
      typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 200 &&
        /^[\p{L}\p{M}\p{N} .,!?…:()\-–—/]+$/u.test(value) &&
        value === value.trim() &&
        !value.includes('  '),
      'Use one plain, short text literal',
    );
    return value;
  }
  if (field === 'color' || field === 'background-color') {
    check(
      typeof value === 'string' && /^#[0-9a-f]{6}$/iu.test(value),
      'Expected a six-digit color',
    );
    return value;
  }
  check(Number.isInteger(value), 'Expected an integer design value');
  if (field === 'font-weight') {
    check(value >= 100 && value <= 900 && value % 100 === 0, 'Choose weight 100–900');
    return String(value);
  }
  check(value >= (field === 'font-size' ? 8 : 0) && value <= 128, 'Unsupported length');
  return `${value}px`;
}

export function binding(document, layer, field) {
  const path = properties.get(field);
  check(path, 'Unsupported field');
  const span = field === 'text' ? layer.fields.text : layer.styles[field];
  check(span, 'No exact writable range for this field');
  const [owner, part] = layer.id.split('/');
  const root = document.nodes[owner];
  const definition = root.type === 'instance' ? root.component : undefined;
  const target = part ?? definition ?? owner;
  const override = part && field === 'text';
  const id = override ? owner : target;
  const destination = override ? ['overrides', part, ...path] : path;
  const value = (doc) => destination.reduce((current, key) => current?.[key], doc.nodes[id]);
  check(value(document) !== undefined, 'No native value at the mapped location');
  return {
    span,
    id,
    part,
    owner,
    definition,
    value,
    write(doc, next) {
      const node = destination.slice(0, -1).reduce((current, key) => current[key], doc.nodes[id]);
      node[destination.at(-1)] = next;
    },
  };
}

export function unlocked(doc, link) {
  for (const id of [link.owner, link.part, link.definition]) {
    if (id) check(effectiveLocks(doc, id).length === 0, 'A mapped layer or ancestor is locked');
  }
}
