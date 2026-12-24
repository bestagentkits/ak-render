/** A change list small enough to read: what was added, removed and which fields moved. */
import type { Change } from '../../design/commands/types.js';
import { brief, clip } from './answers.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';

export interface DiffEntry {
  /** A layer id, `token:<name>`, `asset:<id>` or `design.<field>`. */
  id: string;
  change: 'added' | 'removed' | 'changed';
  fields?: Record<string, { from: unknown; to: unknown }>;
}

export interface Diff {
  entries: DiffEntry[];
  total: number;
}

const PREFIX = { nodes: '', tokens: 'token:', assets: 'asset:', root: 'design.' } as const;

function entryOf(change: Change): DiffEntry {
  const id = clip(`${PREFIX[change.section]}${change.key}`);
  if (change.before === undefined)
    return {
      id,
      change: 'added',
      // What a person needs to judge before applying: all the new entry holds.
      fields:
        change.section === 'nodes'
          ? Object.fromEntries(
              Object.entries(change.after as Record<string, unknown>)
                .filter(([key]) => key !== 'id')
                .map(([key, value]) => [clip(key), { from: null, to: brief(value) }]),
            )
          : { value: { from: null, to: brief(change.after) } },
    };
  if (change.after === undefined) return { id, change: 'removed' };
  if (change.section !== 'nodes')
    return {
      id,
      change: 'changed',
      fields: { value: { from: brief(change.before), to: brief(change.after) } },
    };
  const from = change.before as Record<string, unknown>;
  const to = change.after as Record<string, unknown>;
  const fields: NonNullable<DiffEntry['fields']> = {};
  for (const key of [...new Set([...Object.keys(from), ...Object.keys(to)])].sort())
    if (JSON.stringify(from[key]) !== JSON.stringify(to[key]))
      fields[clip(key)] = { from: brief(from[key]), to: brief(to[key]) };
  return { id, change: 'changed', fields };
}

export function summarize(changes: readonly Change[]): Diff {
  const entries = changes.slice(0, CANVAS_AGENT_LIMITS.diffEntries).map(entryOf);
  // Room is left for the rest of the reply.
  while (
    entries.length > 1 &&
    Buffer.byteLength(JSON.stringify(entries)) > CANVAS_AGENT_LIMITS.replyBytes / 2
  )
    entries.length = Math.ceil(entries.length / 2);
  return { entries, total: changes.length };
}
