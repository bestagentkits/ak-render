/**
 * The reconcile payload a viewer's shell fetches for each revision (#104).
 *
 * It is the live frame of the current revision (`LiveSession.livePage`) cut
 * into the parts an open frame can take in place (`render/live-frame.ts`):
 * the block order, each block's hash and lifecycle, the markup of every block
 * the viewer does not already hold, the page title, the icon sprite, the
 * outline, and the asset manifest. All of it is compiler output of a validated spec; nothing in
 * it comes from the agent unchecked, and it never carries the spec itself.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import type { LiveFrameParts, LiveLifecycle } from '../render/live-frame.js';

export const LIVE_PATCH_SCHEMA = 'ak-render.live-patch/v1';

/** Hashes a viewer may name as already held; past this the payload carries every block. */
export const LIVE_HAVE_LIMIT = 256;

export interface LivePatchBlock {
  hash: string;
  life: LiveLifecycle;
  /** Present unless the viewer said it holds a block with this hash. */
  html?: string;
}

export interface LivePatchPayload {
  schema: typeof LIVE_PATCH_SCHEMA;
  revision: number;
  manifest: string;
  order: string[];
  blocks: Record<string, LivePatchBlock>;
  sprite: string;
  outline: string;
  title: string;
}

/** The `have` query: block hashes the viewer's frame already shows. */
export function haveHashes(value: string | null): Set<string> {
  const hashes = new Set<string>();
  if (value === null || value === '') return hashes;
  for (const raw of value.split(',')) {
    if (!/^[a-z0-9]{1,32}$/u.test(raw)) continue;
    hashes.add(raw);
    if (hashes.size >= LIVE_HAVE_LIMIT) break;
  }
  return hashes;
}

export function livePatchPayload(
  parts: LiveFrameParts,
  revision: number,
  have: ReadonlySet<string>,
): LivePatchPayload {
  const blocks: Record<string, LivePatchBlock> = {};
  for (const block of parts.blocks) {
    blocks[block.key] = have.has(block.hash)
      ? { hash: block.hash, life: block.life }
      : { hash: block.hash, life: block.life, html: block.html };
  }
  return {
    schema: LIVE_PATCH_SCHEMA,
    revision,
    manifest: parts.manifest,
    order: parts.blocks.map((block) => block.key),
    blocks,
    sprite: parts.sprite,
    outline: parts.outline,
    title: parts.title,
  };
}
