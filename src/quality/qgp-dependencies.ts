/**
 * Dependency digests for incremental re-audit.
 *
 * A block's digest covers its own type, props, bindings, condition and motion
 * and, Merkle-style, the digests of every block nested in it, so a change deep
 * in a section invalidates the section too. The global digest covers what
 * every block depends on: the compiler, the resolved theme, page meta, state,
 * datasets and the network policy. When the global digest changes, nothing is
 * reused: the whole page is checked again.
 *
 * These are cache keys, not claims about stored bytes, so they use the
 * platform-neutral `stableHash`; the receipt binds the bytes with SHA-256.
 */

import { stableHash } from '../hash.js';
import type { IrDocument, IrNode } from '../ir.js';
import { canonicalJson } from '../mcp/capability-manifest.js';
import type { ResolvedTheme } from '../theme/load-theme.js';
import type { QgpIncremental } from './qgp-contract.js';

export interface QgpDependencies {
  global: string;
  blocks: Record<string, string>;
}

/** Digests for a compiled spec; HTML input has no IR, so only its bytes key it. */
export function qgpDependencies(
  ir: IrDocument | undefined,
  theme: ResolvedTheme | undefined,
  html: string,
): QgpDependencies {
  if (ir === undefined) return { global: stableHash(html), blocks: {} };
  const global = stableHash(
    canonicalJson({
      compiler: ir.compilerVersion,
      theme:
        theme === undefined
          ? ir.theme
          : { name: theme.name, light: theme.light, dark: theme.dark, recipes: theme.recipes },
      meta: ir.meta,
      state: ir.state,
      datasets: ir.datasets,
      policy: ir.policy,
    }),
  );
  const nodes = new Map(ir.nodes.map((node) => [node.id, node]));
  const blocks: Record<string, string> = {};
  const digest = (node: IrNode): string => {
    const known = blocks[node.id];
    if (known !== undefined) return known;
    const nested = [...node.children, ...Object.values(node.slots ?? {}).flat()].map((id) => {
      const child = nodes.get(id);
      return child === undefined ? id : digest(child);
    });
    const value = stableHash(
      canonicalJson({
        type: node.type,
        version: node.typeVersion,
        path: node.path,
        props: node.props,
        bindings: node.bindings,
        when: node.when ?? null,
        motion: node.motion ?? null,
        nested,
      }),
    );
    blocks[node.id] = value;
    return value;
  };
  // Pre-order lists parents first; digest() recurses, so order does not matter.
  for (const node of ir.nodes) digest(node);
  return {
    global,
    blocks: Object.fromEntries(Object.entries(blocks).sort(([a], [b]) => (a < b ? -1 : 1))),
  };
}

/**
 * Compare with a previous receipt's dependencies. `reusable` lists the blocks
 * whose evidence still holds; it is empty whenever anything global changed.
 */
export function planQgpIncremental(
  previous: QgpDependencies | undefined,
  current: QgpDependencies,
): QgpIncremental & { reusable: Set<string> } {
  if (previous === undefined) {
    return {
      basis: 'none',
      globalChanged: false,
      changedBlocks: [],
      reason: 'no previous receipt',
      reusable: new Set(),
    };
  }
  if (previous.global !== current.global) {
    return {
      basis: 'full',
      globalChanged: true,
      changedBlocks: Object.keys(current.blocks),
      reason:
        'a global dependency changed (compiler, theme, fonts, meta, state, data or policy); every block is checked again',
      reusable: new Set(),
    };
  }
  const changed: string[] = [];
  const reusable = new Set<string>();
  for (const [id, digest] of Object.entries(current.blocks)) {
    if (previous.blocks[id] === digest) reusable.add(id);
    else changed.push(id);
  }
  return {
    basis: changed.length === 0 ? 'reused' : 'partial',
    globalChanged: false,
    changedBlocks: changed,
    reason:
      changed.length === 0
        ? 'no dependency changed'
        : `${changed.length} block(s) changed; their states are sampled again`,
    reusable,
  };
}
