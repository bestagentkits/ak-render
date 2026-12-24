/**
 * The editor manifest: what an editable page tells its block editor about
 * the registry. The insert menu and the inspector's property controls are
 * generated from it, and it is generated from the registry (authoring
 * metadata and each block's existing prop schema), so a block's controls
 * follow its schema instead of a second hand-written form.
 *
 * Only the direct and inspector types are listed; every other type is an
 * opaque unit the editor keeps as written. A prop whose schema has no control
 * here (icons, actions, bound data, nested objects inside list items) is left
 * out, and the editor keeps its value untouched.
 */

import type { JsonValue } from '../json.js';
import { authoringCatalog } from '../registry/authoring.js';
import type { AuthoringCategory, BlockRegistry, EditingMode } from '../registry/block-module.js';
import type { PropSchema } from '../registry/prop-schema.js';

export type ControlKind =
  | 'string'
  | 'text'
  | 'enum'
  | 'number'
  | 'boolean'
  | 'url'
  | 'strings'
  | 'numbers'
  | 'rows'
  | 'group';

export interface ControlSpec {
  name: string;
  control: ControlKind;
  required?: true;
  /** Longest text, or most list items. */
  max?: number;
  min?: number;
  /** Numeric bounds. */
  low?: number;
  high?: number;
  integer?: true;
  options?: readonly string[];
  default?: JsonValue;
  /** For `url`: the kind of file it may embed (`images`, `media`), if any. */
  asset?: string;
  /** For `rows` (one object per item) and `group` (one object). */
  fields?: ControlSpec[];
}

export interface ManifestEntry {
  type: string;
  editing: Exclude<EditingMode, 'opaque'>;
  category: AuthoringCategory;
  insertable: boolean;
  /** Search words for the insert menu: tags and use cases. */
  keys: string;
  defaults?: Record<string, JsonValue>;
  /** Inspector controls, generated from the prop schema. */
  controls?: ControlSpec[];
}

export interface EditorManifest {
  version: 1;
  blocks: ManifestEntry[];
}

/** Props an inspector never shows: identity, actions and bindings. */
const HIDDEN_PROPS = new Set(['id', 'on', 'bind']);

function scalar(name: string, schema: PropSchema): ControlSpec | undefined {
  const base = (control: ControlKind): ControlSpec => {
    const spec: ControlSpec = { name, control };
    if (schema.required === true) spec.required = true;
    return spec;
  };
  switch (schema.kind) {
    case 'string': {
      const spec = base(schema.enum === undefined ? 'string' : 'enum');
      if (schema.enum !== undefined) spec.options = schema.enum;
      if (schema.maxLength !== undefined) spec.max = schema.maxLength;
      if (schema.default !== undefined) spec.default = schema.default;
      return spec;
    }
    case 'text': {
      const spec = base('text');
      if (schema.maxLength !== undefined) spec.max = schema.maxLength;
      return spec;
    }
    case 'number': {
      const spec = base('number');
      if (schema.min !== undefined) spec.low = schema.min;
      if (schema.max !== undefined) spec.high = schema.max;
      if (schema.integer === true) spec.integer = true;
      if (schema.default !== undefined) spec.default = schema.default;
      return spec;
    }
    case 'boolean': {
      const spec = base('boolean');
      if (schema.default !== undefined) spec.default = schema.default;
      return spec;
    }
    case 'url': {
      const spec = base('url');
      if (schema.asset !== undefined) spec.asset = schema.asset;
      else if (schema.embedded === true) spec.asset = 'file';
      return spec;
    }
    default:
      return undefined;
  }
}

/** A control for one prop, or undefined when the inspector keeps it as written. */
export function controlFor(name: string, schema: PropSchema, depth = 0): ControlSpec | undefined {
  if (HIDDEN_PROPS.has(name) || (schema.kind === 'string' && schema.id === true)) return undefined;
  const plain = scalar(name, schema);
  if (plain !== undefined) return plain;
  switch (schema.kind) {
    case 'list': {
      const item = schema.of;
      let spec: ControlSpec | undefined;
      if (item.kind === 'string' && item.enum === undefined) spec = { name, control: 'strings' };
      else if (item.kind === 'number') spec = { name, control: 'numbers' };
      else if (item.kind === 'object' && depth === 0) {
        const fields = Object.entries(item.fields)
          .map(([key, field]) => controlFor(key, field, depth + 1))
          .filter((field): field is ControlSpec => field !== undefined);
        if (fields.length > 0) spec = { name, control: 'rows', fields };
      }
      if (spec === undefined) return undefined;
      if (schema.required === true) spec.required = true;
      if (schema.maxItems !== undefined) spec.max = schema.maxItems;
      if (schema.minItems !== undefined) spec.min = schema.minItems;
      return spec;
    }
    case 'object': {
      if (depth > 0) return undefined;
      const fields = Object.entries(schema.fields)
        .map(([key, field]) => scalar(key, field))
        .filter((field): field is ControlSpec => field !== undefined);
      if (fields.length === 0) return undefined;
      const spec: ControlSpec = { name, control: 'group', fields };
      if (schema.required === true) spec.required = true;
      return spec;
    }
    case 'oneOf': {
      // The first option with a control; a value in another form (a series
      // bound to a dataset field) is shown as kept, never overwritten.
      for (const option of schema.options) {
        const spec = controlFor(name, option, depth);
        if (spec === undefined) continue;
        // Each option may require its own parts; the prop is required only
        // when the union says so.
        if (schema.required === true) spec.required = true;
        else delete spec.required;
        return spec;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/** The manifest an editable page embeds for its editor. */
export function editorManifest(registry: BlockRegistry): EditorManifest {
  const blocks: ManifestEntry[] = [];
  for (const authoring of authoringCatalog(registry)) {
    if (authoring.editing === 'opaque') continue;
    const definition = registry.byType.get(authoring.type);
    if (definition === undefined) continue;
    const entry: ManifestEntry = {
      type: authoring.type,
      editing: authoring.editing,
      category: authoring.category,
      insertable: authoring.insertable,
      keys: [...definition.tags, ...definition.useCases].join(' '),
    };
    if (authoring.defaults !== undefined) entry.defaults = authoring.defaults;
    if (authoring.editing === 'inspector') {
      const names = authoring.inspect ?? Object.keys(definition.props);
      entry.controls = names
        .map((name) => {
          const schema = definition.props[name];
          return schema === undefined ? undefined : controlFor(name, schema);
        })
        .filter((control): control is ControlSpec => control !== undefined);
    }
    blocks.push(entry);
  }
  return { version: 1, blocks };
}
