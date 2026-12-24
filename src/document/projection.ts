/**
 * The editor projection of a Page Spec.
 *
 * An editor never owns the document: it edits a projection, and writing back
 * starts from the original spec. Each block the editor understands becomes a
 * `ProjectedBlock` holding only the fields the editor may change; every other
 * field of the block is kept as written. A block the editor does not
 * understand (a chart, tabs, a widget with bindings) becomes a `locked` entry
 * that names its whole subtree by id, and writing back copies that subtree
 * from the original spec byte for byte. The projection is library-neutral:
 * the HTML editor, a local studio and a cloud editor share it
 * (`projection-core.ts` holds the part the in-page editor bundles).
 *
 * Structural edits need ids that do not move, so `projectSpec` writes every
 * derived id into the spec first (`materializeIds`), and the projection is
 * of that materialized spec. Writing back refuses, never drops: an unknown
 * locked id, a duplicated id or an invalid result comes back as diagnostics
 * with paths, and the caller keeps the spec it had.
 */

import type { Diagnostic } from '../diagnostics.js';
import type { JsonValue } from '../json.js';
import { authoringCatalog } from '../registry/authoring.js';
import type { BlockRegistry } from '../registry/block-module.js';
import { DEFAULT_REGISTRY } from '../registry/registry.js';
import { brokenReferences, materializeIds } from '../spec/block-identity.js';
import { specHash } from '../spec/patch.js';
import { validate } from '../spec/validate.js';
import {
  mergeProjection,
  type ProjectedBlock,
  type ProjectionOptions,
  projectBlocks,
} from './projection-core.js';

/** The types a registry configures through the inspector; pass as `{ inspector }`. */
export function inspectorTypes(registry: BlockRegistry = DEFAULT_REGISTRY): Set<string> {
  return new Set(
    authoringCatalog(registry)
      .filter((entry) => entry.editing === 'inspector')
      .map((entry) => entry.type),
  );
}

export interface ProjectionResult {
  ok: boolean;
  /** The spec with every block id materialized; the projection is of this spec. */
  spec: JsonValue;
  /** Hash of `spec`, the base for the next save. */
  hash: string;
  blocks: ProjectedBlock[];
  diagnostics: Diagnostic[];
}

/**
 * Project a spec for an editor. The spec must validate. With
 * `{ inspector: inspectorTypes() }`, inspector blocks project as widgets.
 */
export function projectSpec(input: unknown, options: ProjectionOptions = {}): ProjectionResult {
  const materialized = materializeIds(input);
  if (!materialized.ok) {
    return {
      ok: false,
      spec: materialized.spec,
      hash: '',
      blocks: [],
      diagnostics: materialized.diagnostics,
    };
  }
  const spec = materialized.spec;
  const diagnostics = validate(spec).diagnostics.filter((entry) => entry.severity === 'error');
  if (diagnostics.length > 0) return { ok: false, spec, hash: '', blocks: [], diagnostics };
  return {
    ok: true,
    spec,
    hash: materialized.hash,
    blocks: projectBlocks(spec, options),
    diagnostics: [],
  };
}

export interface ApplyProjectionResult {
  /** The result validates with no error. When false, `spec` is the base spec. */
  ok: boolean;
  spec: JsonValue;
  hash: string;
  diagnostics: Diagnostic[];
}

/**
 * `mergeProjection`, then validation: the merged spec must validate and
 * leave no action target naming nothing. A block whose fields all read the
 * same as before comes back as the original, byte for byte.
 */
export function applyProjection(
  base: JsonValue,
  blocks: readonly ProjectedBlock[],
): ApplyProjectionResult {
  const merged = mergeProjection(base, blocks);
  const baseSpec = structuredClone(base);
  if (merged.spec === undefined) {
    return { ok: false, spec: baseSpec, hash: specHash(baseSpec), diagnostics: merged.diagnostics };
  }
  const spec = merged.spec;
  const all = [...validate(spec).diagnostics, ...brokenReferences(spec)];
  if (all.some((entry) => entry.severity === 'error')) {
    return { ok: false, spec: baseSpec, hash: specHash(baseSpec), diagnostics: all };
  }
  return { ok: true, spec, hash: specHash(spec), diagnostics: all };
}
