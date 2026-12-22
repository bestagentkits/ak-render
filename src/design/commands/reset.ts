/** Scoped reset: put one aspect of a subtree back as it was in a baseline, leaving the rest. */
import { jsonEqual } from '../../spec/json-patch.js';
import { joinRuns, linkSpans, styleRuns } from '../run-links.js';
import { nodeOf, subtreeIds } from '../tree.js';
import type { DesignDocument, LockAspect, TextRun } from '../types.js';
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
      if (field !== 'runs' && !jsonEqual(now[field], then[field]))
        props[field] = then[field] ?? null;
    if (now.type === 'text') resetRuns(props, now, then, aspect);
    if (Object.keys(props).length > 0) commands.push({ type: 'set', id: at, props });
  }
  return commands;
}

/**
 * Runs hold styling and links, so a reset of one keeps the other: style takes
 * the baseline's styling, content the baseline's links (and its text).
 */
function resetRuns(
  props: Record<string, unknown>,
  now: Record<string, unknown>,
  then: Record<string, unknown>,
  aspect: LockAspect,
): void {
  if (aspect !== 'style' && aspect !== 'content') return;
  const [mine, theirs] = [now.runs, then.runs] as Array<TextRun[] | undefined>;
  const same =
    aspect === 'style'
      ? jsonEqual(styleRuns(mine) ?? [], styleRuns(theirs) ?? [])
      : jsonEqual(linkSpans(mine), linkSpans(theirs)) && !('text' in props);
  if (same) return;
  const text = (aspect === 'content' ? then.text : now.text) as string;
  const runs =
    aspect === 'style'
      ? joinRuns(styleRuns(theirs), linkSpans(mine), text.length)
      : joinRuns(styleRuns(mine), linkSpans(theirs), text.length);
  if (!jsonEqual(runs, mine ?? [])) props.runs = runs.length > 0 ? runs : null;
}
