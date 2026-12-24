/**
 * Input bounds.
 *
 * Bounds are checked before schema validation so an absurd document fails fast
 * and cheaply. Every limit is application-level and deliberately far below any
 * platform limit, because the same code runs in a CLI, in a library caller, and
 * inside a worker with a bounded memory budget and a request-size ceiling.
 */

import { DATA_LIMITS } from '../data/dataset-types.js';
import { type DiagnosticBag, pathIndex, pathKey } from '../diagnostics.js';
import { isPlainObject } from '../json.js';

/** Paths of the scalar columns that may use `maxColumnValues`: a block's `data.<column>`. */
const COLUMN_PATH = /\]\.data\.(?:x|y|z|size|value|intensity|group|id)$/u;
/** Paths of a block's `heights` grid and its rows, which may use `maxGridSide`. */
const GRID_PATH = /\]\.heights(?:\[\d+\])?$/u;

export const LIMITS = {
  /** Nesting depth of the raw document, root included. */
  maxDepth: 24,
  /** Entries in any `blocks` array, and total authored blocks. */
  maxBlocks: 200,
  /** Objects in the document, anywhere (props objects and list items included). */
  maxNodes: 20_000,
  /** Serialized size of the whole document. */
  maxSerializedBytes: 1_000_000,
  /** Items in any single list. */
  maxListItems: 200,
  /**
   * Items in a block's scalar data column (`data.x`, `data.y`, ...): a list of
   * only numbers and strings, such as a `scatter-3d` column. Each block's schema
   * still sets its own maximum; every other list keeps `maxListItems`.
   */
  maxColumnValues: 20_000,
  /**
   * Rows in a block's `heights` grid, and numbers in each row: a `terrain-3d`
   * heightmap up to 256 x 256. The block's schema still sets its own maximum.
   */
  maxGridSide: 256,
  /** Keys in an open-keyed map such as `state`. */
  maxMapKeys: 200,
  /** Length of a single-line string. */
  maxStringLength: 2_000,
  /** Length of multiline text. */
  maxTextLength: 50_000,
  /** Named datasets; enforced with the dataset's path by `validateDatasets`. */
  maxDatasets: DATA_LIMITS.maxDatasets,
  /** Rows in one dataset or inline `data` list. */
  maxDatasetRows: DATA_LIMITS.maxRows,
  /** Distinct fields across one dataset's rows. */
  maxDatasetFields: DATA_LIMITS.maxFields,
} as const;

export interface BoundsReport {
  blocks: number;
  nodes: number;
  depth: number;
  bytes: number;
  longestString: number;
  largestList: number;
}

interface WalkState extends BoundsReport {
  bag: DiagnosticBag;
  overflowed: { depth: boolean; blocks: boolean; nodes: boolean };
}

function walk(value: unknown, path: string, depth: number, state: WalkState): void {
  if (depth > state.depth) state.depth = depth;
  if (depth > LIMITS.maxDepth) {
    if (!state.overflowed.depth) {
      state.overflowed.depth = true;
      state.bag.add({
        code: 'SPEC_BOUNDS_ERROR',
        path,
        message: `document nests ${depth} levels deep, limit is ${LIMITS.maxDepth}`,
      });
    }
    return;
  }

  if (typeof value === 'string') {
    if (value.length > state.longestString) state.longestString = value.length;
    return;
  }
  if (value === null || typeof value !== 'object') return;

  if (Array.isArray(value)) {
    if (value.length > state.largestList) state.largestList = value.length;
    const column =
      value.length > LIMITS.maxListItems &&
      COLUMN_PATH.test(path) &&
      value.every((item) => typeof item === 'number' || typeof item === 'string');
    const grid =
      !column &&
      value.length > LIMITS.maxListItems &&
      GRID_PATH.test(path) &&
      value.every((item) => typeof item === 'number' || Array.isArray(item));
    const limit = column ? LIMITS.maxColumnValues : grid ? LIMITS.maxGridSide : LIMITS.maxListItems;
    if (value.length > limit) {
      state.bag.add({
        code: 'SPEC_BOUNDS_ERROR',
        path,
        message: `list has ${value.length} items, limit is ${limit}`,
      });
    }
    for (let index = 0; index < value.length; index += 1) {
      walk(value[index], pathIndex(path, index), depth + 1, state);
    }
    return;
  }

  if (!isPlainObject(value)) return;
  state.nodes += 1;
  if (state.nodes > LIMITS.maxNodes) {
    if (!state.overflowed.nodes) {
      state.overflowed.nodes = true;
      state.bag.add({
        code: 'SPEC_BOUNDS_ERROR',
        path,
        message: `document has more than ${LIMITS.maxNodes} objects`,
      });
    }
    return;
  }

  for (const [key, child] of Object.entries(value)) {
    const childPath = pathKey(path, key);
    if (key === 'blocks' && Array.isArray(child)) {
      state.blocks += child.length;
      if (state.blocks > LIMITS.maxBlocks && !state.overflowed.blocks) {
        state.overflowed.blocks = true;
        state.bag.add({
          code: 'SPEC_BOUNDS_ERROR',
          path: childPath,
          message: `document declares more than ${LIMITS.maxBlocks} blocks`,
        });
      }
      if (child.length > LIMITS.maxBlocks) {
        state.bag.add({
          code: 'SPEC_BOUNDS_ERROR',
          path: childPath,
          message: `blocks array has ${child.length} entries, limit is ${LIMITS.maxBlocks}`,
        });
      }
    }
    walk(child, childPath, depth + 1, state);
  }
}

/**
 * Measure a raw document and report every exceeded bound.
 *
 * The walk is bounded even when the input is not: exceeding a limit stops
 * descending at that branch instead of continuing to allocate diagnostics.
 */
export function checkBounds(value: unknown, bag: DiagnosticBag): BoundsReport {
  const state: WalkState = {
    blocks: 0,
    nodes: 0,
    depth: 0,
    bytes: 0,
    longestString: 0,
    largestList: 0,
    bag,
    overflowed: { depth: false, blocks: false, nodes: false },
  };

  // Embedded files have their own bounds (`EMBEDDED_ASSET_LIMITS`), checked
  // with their paths when the `assets` map is parsed.
  const measured =
    isPlainObject(value) && value.assets !== undefined ? { ...value, assets: undefined } : value;
  let serialized = '';
  try {
    serialized = JSON.stringify(measured) ?? '';
  } catch {
    bag.add({
      code: 'SPEC_BOUNDS_ERROR',
      path: '$',
      message: 'document is not JSON-serializable',
    });
  }
  state.bytes = serialized.length;
  if (state.bytes > LIMITS.maxSerializedBytes) {
    bag.add({
      code: 'SPEC_BOUNDS_ERROR',
      path: '$',
      message: `document is ${state.bytes} bytes serialized, limit is ${LIMITS.maxSerializedBytes}`,
    });
  }

  walk(measured, '$', 1, state);

  return {
    blocks: state.blocks,
    nodes: state.nodes,
    depth: state.depth,
    bytes: state.bytes,
    longestString: state.longestString,
    largestList: state.largestList,
  };
}
