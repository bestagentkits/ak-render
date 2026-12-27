/** The interface of the reviewed adapters. No user-supplied module paths,
 * tag names, prop bags, callbacks or executable templates. */
import type { PreparedFrame } from '../../src/canvas/io/export-frame.js';
import { isNodeId } from '../../src/design/validate.js';

export type Binding =
  | { use: 'article' | 'section' | 'aside' | 'div' | 'p' | 'span' }
  | { use: 'Heading'; level: 1 | 2 | 3 }
  | { use: 'Panel'; variant: 'paper' | 'ink' }
  | { use: 'Label'; tone: 'accent' | 'muted' };

export interface SystemMap {
  version: 1;
  frame: string;
  lang: 'vi' | 'en';
  width: 'fluid' | 'fixed';
  layers: Record<string, Binding>;
  components: Record<string, Binding>;
}

function record(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a JSON object in the component map');
}
function only(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new Error('Unknown field in the component map');
}

function binding(value: unknown): Binding {
  record(value);
  const { use, level, variant, tone } = value;
  switch (use) {
    case 'article':
    case 'section':
    case 'aside':
    case 'div':
    case 'p':
    case 'span':
      only(value, ['use']);
      return { use };
    case 'Panel':
      only(value, ['use', 'variant']);
      if (variant === 'paper' || variant === 'ink') return { use, variant };
      break;
    case 'Label':
      only(value, ['use', 'tone']);
      if (tone === 'accent' || tone === 'muted') return { use, tone };
      break;
    case 'Heading':
      only(value, ['use', 'level']);
      if (level === 1 || level === 2 || level === 3) return { use, level };
  }
  throw new Error('Unsupported component or prop in the component map');
}

function bindings(value: unknown) {
  record(value);
  return Object.fromEntries(
    Object.entries(value).map(([name, spec]) => {
      if (!name.split('/').every(isNodeId))
        throw new Error('Invalid layer key in the component map');
      return [name, binding(spec)];
    }),
  );
}

export function readMap(source: string): SystemMap {
  if (source.length > 128 * 1024) throw new Error('Component map exceeds 128 KiB');
  const value: unknown = JSON.parse(source);
  record(value);
  only(value, ['version', 'lang', 'width', 'frame', 'layers', 'components']);
  const { version, lang, width, frame } = value;
  if (
    version !== 1 ||
    (lang !== 'vi' && lang !== 'en') ||
    (width !== 'fixed' && width !== 'fluid') ||
    !isNodeId(frame)
  )
    throw new Error('Expected version 1, lang vi/en, width fixed/fluid and a frame ID');
  return {
    version,
    frame,
    lang,
    width,
    layers: bindings(value.layers),
    components: bindings(value.components),
  };
}

/** Bind expanded instance keys independently. Reject stale references and
 * overlapping selectors even if the resulting markup would be the same. */
export function bind(frame: PreparedFrame, map: SystemMap) {
  const layers = new Map(Object.entries(map.layers));
  const definitions = new Map(Object.entries(map.components));
  const unused = new Set(definitions.keys());
  const assigned = new Map<string, Binding>();
  for (const [key, { item, left }] of frame.layers) {
    if (left) continue;
    const layer = layers.get(key);
    const definition = item.node.type === 'instance' ? (item.node.component as string) : undefined;
    const inherited = definition && definitions.get(definition);
    if (inherited && layer) throw new Error(`Ambiguous component mapping for ${key}`);
    if (definition) unused.delete(definition);
    layers.delete(key);
    const choice = layer || inherited;
    if (!choice) continue;
    const text = ['p', 'span', 'Heading', 'Label'].includes(choice.use);
    if (
      text
        ? item.node.type !== 'text'
        : !['artboard', 'frame', 'component', 'instance', 'group'].includes(item.node.type)
    )
      throw new Error(`Incompatible component mapping for ${key}`);
    assigned.set(key, choice);
  }
  if (layers.size || unused.size)
    throw new Error('Component map references an absent or unpublished layer or definition');
  return assigned;
}
