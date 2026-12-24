/**
 * Resolve `asset:<id>` references against the spec's root `assets` map.
 *
 * Runs once every block is built, over the validated props, through the same
 * prop-schema walk the network policy uses. A reference in an image or media
 * prop becomes the file's `data:` URI in the IR, so every renderer emits it
 * like a local file and no request is ever made. A prop that only takes an
 * embedded file for download (`embedded`, such as an attachment's `src`)
 * keeps the reference; its renderer reads the file from `ir.assets`. A
 * reference to an unknown id, or to a file of the wrong kind, is an error at
 * the reference's own path.
 */

import { type DiagnosticBag, listItemPath, pathKey } from '../diagnostics.js';
import type { IrNode } from '../ir.js';
import { isPlainObject, type JsonValue } from '../json.js';
import type { BlockRegistry } from '../registry/block-module.js';
import { acceptsEmbedded, type PropSchema } from '../registry/prop-schema.js';
import {
  assetReferenceId,
  type EmbeddedAsset,
  embeddedDataUri,
  kindsForCapability,
} from './embedded-assets.js';

interface ResolveState {
  assets: ReadonlyMap<string, EmbeddedAsset>;
  /** Every id the spec's assets name, readable or not. */
  declared: ReadonlySet<string>;
  bag: DiagnosticBag;
  node: IrNode;
  used: Set<string>;
}

function resolveValue(
  schema: PropSchema,
  value: JsonValue | undefined,
  path: string,
  state: ResolveState,
): JsonValue | undefined {
  if (value === undefined) return value;
  switch (schema.kind) {
    case 'url': {
      const id = assetReferenceId(value);
      if (id === undefined || !acceptsEmbedded(schema)) return value;
      const asset = state.assets.get(id);
      const kinds = kindsForCapability(schema.asset);
      if (asset === undefined) {
        // A file the spec has but could not be read is reported where it is.
        if (state.declared.has(id)) return value;
        state.bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          nodeId: state.node.id,
          message:
            state.node.type === 'canvas-frame'
              ? `the pinned copy "asset:${id.slice(0, 64)}" is not in the spec's assets; run \`ak-render canvas frame status <spec>\` to see how to pin it again`
              : `"asset:${id.slice(0, 64)}" names no file in the spec's assets; add it under assets or fix the id`,
          details: { known: [...state.assets.keys()].slice(0, 50) },
        });
        return value;
      }
      if (!kinds.includes(asset.kind)) {
        state.bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          nodeId: state.node.id,
          message: `asset "${id}" is ${asset.type}; this field takes ${kinds.join(' or ')} files`,
        });
        return value;
      }
      state.used.add(id);
      // Only shown or played files become data URIs; a download keeps its reference.
      return schema.asset === undefined ? value : embeddedDataUri(asset);
    }
    case 'list':
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index += 1) {
          value[index] = resolveValue(
            schema.of,
            value[index],
            listItemPath(path, value, index),
            state,
          ) as JsonValue;
        }
      }
      return value;
    case 'object':
      if (isPlainObject(value)) {
        const record = value as Record<string, JsonValue>;
        for (const [key, field] of Object.entries(schema.fields)) {
          if (record[key] === undefined) continue;
          record[key] = resolveValue(field, record[key], pathKey(path, key), state) as JsonValue;
        }
      }
      return value;
    case 'record':
      if (isPlainObject(value)) {
        const record = value as Record<string, JsonValue>;
        for (const [key, item] of Object.entries(record)) {
          record[key] = resolveValue(schema.of, item, pathKey(path, key), state) as JsonValue;
        }
      }
      return value;
    case 'oneOf': {
      // Only a string can be a reference; the first url option decides.
      if (typeof value !== 'string') return value;
      const url = schema.options.find((option) => option.kind === 'url');
      return url === undefined ? value : resolveValue(url, value, path, state);
    }
    default:
      return value;
  }
}

/**
 * Resolve every embedded-file reference in `nodes`, in place. Returns the ids
 * that some block uses.
 */
export function resolveEmbeddedAssets(
  nodes: readonly IrNode[],
  registry: BlockRegistry,
  assets: ReadonlyMap<string, EmbeddedAsset>,
  bag: DiagnosticBag,
  declared: ReadonlySet<string> = new Set(),
): Set<string> {
  const used = new Set<string>();
  for (const node of nodes) {
    const definition = registry.byType.get(node.type);
    if (definition === undefined) continue;
    const state: ResolveState = { assets, declared, bag, node, used };
    for (const [key, schema] of Object.entries(definition.props)) {
      const value = node.props[key];
      if (value === undefined) continue;
      node.props[key] = resolveValue(schema, value, pathKey(node.path, key), state) as JsonValue;
    }
  }
  return used;
}
