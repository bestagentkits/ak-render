/** Scoped reset: put one aspect of a subtree back as it was in a baseline, leaving the rest. */
import { jsonEqual } from '../../spec/json-patch.js';
import { nodeOf, subtreeIds } from '../tree.js';
import type { DesignDocument, LockAspect } from '../types.js';
import { ASPECT_FIELDS } from './aspects.js';
import type { Command } from './types.js';

export function resetCommands(
  doc: DesignDocument,
  baseline: DesignDocument,
  id: string,
  aspect: LockAspect,
): Command[] {
  const commands: Command[] = [];
  for (const at of subtreeIds(doc, id)) {
    const now = nodeOf(doc, at) as unknown as Record<string, unknown>;
    const then = nodeOf(baseline, at) as unknown as Record<string, unknown> | undefined;
    if (!then || then.type !== now.type) continue;
    const props: Record<string, unknown> = {};
    const fields =
      aspect === 'content' ? [...ASPECT_FIELDS.content, 'overrides'] : ASPECT_FIELDS[aspect];
    for (const field of fields)
      if (!jsonEqual(now[field], then[field])) props[field] = then[field] ?? null;
    if (Object.keys(props).length > 0) commands.push({ type: 'set', id: at, props });
  }
  return commands;
}
