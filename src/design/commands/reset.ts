/** Scoped reset: put one aspect of a subtree back as it was in a baseline, leaving the rest. */
import { jsonEqual } from '../../spec/json-patch.js';
import { carryStyles } from '../carry-styles.js';
import { joinRuns, type LinkSpan, linkSpans, styleRuns } from '../run-links.js';
import { nodeOf, subtreeIds } from '../tree.js';
import type { DesignDocument, LockAspect, TextRun } from '../types.js';
import { applyCommands } from './apply.js';
import { ASPECT_FIELDS } from './aspects.js';
import { styleLockedLayers } from './font-order.js';
import type { Command } from './types.js';

export function resetCommands(
  doc: DesignDocument,
  baseline: DesignDocument,
  id: string,
  aspect: LockAspect,
): Command[] {
  const commands = build(doc, baseline, id, aspect, new Set());
  // Text a content reset brings back has its old style. On a layer whose style
  // is locked and forbids that, it takes a style the lock allows.
  if (aspect !== 'content') return commands;
  const tried = applyCommands(doc, commands);
  return !tried.ok && tried.code === 'LOCKED'
    ? build(doc, baseline, id, aspect, styleLockedLayers(doc))
    : commands;
}

function build(
  doc: DesignDocument,
  baseline: DesignDocument,
  id: string,
  aspect: LockAspect,
  locked: ReadonlySet<string>,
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
    if (now.type === 'text') resetRuns(props, now, then, aspect, locked.has(at));
    if (Object.keys(props).length > 0) commands.push({ type: 'set', id: at, props });
  }
  return commands;
}

/**
 * Runs hold styling and links, so a reset of one keeps the other: style takes
 * the baseline's styling, content the baseline's text and links. Styling stays
 * with its characters as the text changes.
 */
function resetRuns(
  props: Record<string, unknown>,
  now: Record<string, unknown>,
  then: Record<string, unknown>,
  aspect: LockAspect,
  keepRules: boolean,
): void {
  if (aspect !== 'style' && aspect !== 'content') return;
  const [mine, theirs] = [now, then].map((node) => ({
    text: node.text as string,
    links: linkSpans(node.runs as TextRun[] | undefined),
    runs: styleRuns(node.runs as TextRun[] | undefined),
  })) as [Side, Side];
  const unchanged =
    aspect === 'style'
      ? jsonEqual(mine.runs ?? [], theirs.runs ?? [])
      : jsonEqual(mine.links, theirs.links) && !('text' in props);
  if (unchanged) return;
  const [styles, { links, text }] =
    aspect === 'style'
      ? // Characters the baseline never had keep their style where they may.
        [carryStyles(theirs, mine, true), mine]
      : [carryStyles(mine, theirs, keepRules), theirs];
  const runs = joinRuns(styles, links, text.length);
  const held = (now.runs ?? []) as TextRun[];
  if (!jsonEqual(runs, held)) props.runs = runs.length > 0 ? runs : null;
}

interface Side {
  text: string;
  links: LinkSpan[];
  runs: TextRun[] | undefined;
}
