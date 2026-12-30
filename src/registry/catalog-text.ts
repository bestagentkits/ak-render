/**
 * The catalog for reading: one section per category, in `BLOCK_CATEGORIES`
 * order, one `type — summary` line per block, then the action names. The CLI
 * prints it and the MCP `catalog` tool answers with it: it is well under half
 * the size of the JSON listing, and a model reads it at the start of a task.
 */

import { BLOCK_CATEGORIES } from './block-module.js';
import type { Catalog } from './registry.js';

export function catalogText(listing: Catalog): string {
  const lines = [`Page Spec v${listing.schemaVersion} — ${listing.blockCount} blocks`];
  for (const category of BLOCK_CATEGORIES) {
    const entries = listing.blocks.filter((entry) => entry.category === category);
    if (entries.length === 0) continue;
    lines.push('', `## ${category}`);
    for (const entry of entries) lines.push(`${entry.type} — ${entry.summary}`);
  }
  for (const family of listing.families) {
    lines.push('', `## ${family.name} family`, family.summary, family.types.join(', '));
  }
  lines.push('', `Actions: ${listing.actions.map((action) => action.type).join(', ')}`);
  return lines.join('\n');
}
