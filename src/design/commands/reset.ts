/** Scoped reset: put one aspect of a subtree back as it was in a baseline, leaving the rest. */
import { jsonEqual } from '../../spec/json-patch.js';
import { carryStyles } from '../carry-styles.js';
import { overridden } from '../resolve.js';
import { joinRuns, type LinkSpan, linkSpans, styleRuns } from '../run-links.js';
import { nodeOf, subtreeIds } from '../tree.js';
import {
  type DesignDocument,
  type DesignNode,
  type LockAspect,
  OVERRIDE_FIELDS,
  type TextRun,
} from '../types.js';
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
      aspect === 'content'
        ? [...ASPECT_FIELDS.content, 'overrides', 'nested']
        : ASPECT_FIELDS[aspect];
    for (const field of fields)
      if (field !== 'runs' && !jsonEqual(now[field], then[field]))
        props[field] = then[field] ?? null;
    if (now.type === 'text') resetRuns(props, now, then, aspect, locked.has(at));
    if ('overrides' in props && locked.has(at))
      resetOverrides(props, doc, now.overrides, then.overrides);
    if (Object.keys(props).length > 0) commands.push({ type: 'set', id: at, props });
  }
  return commands;
}

type Patches = Record<string, Record<string, unknown>>;

/** The override fields a content reset puts back; the others are styling. */
const OVERRIDDEN_CONTENT = OVERRIDE_FIELDS.filter((field) => ASPECT_FIELDS.content.includes(field));

/**
 * The content of a locked instance's overrides, as the baseline had it, under
 * the styling the instance has now. Text that comes back is styled the way it
 * is on a locked text layer.
 */
function resetOverrides(
  props: Record<string, unknown>,
  doc: DesignDocument,
  now: unknown,
  then: unknown,
): void {
  const mine = (now ?? {}) as Patches;
  const theirs = (then ?? {}) as Patches;
  const out: Patches = {};
  for (const id of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const [held, wanted] = [mine, theirs].map((patches) =>
      Object.hasOwn(patches, id) ? (patches[id] as Record<string, unknown>) : {},
    ) as [Record<string, unknown>, Record<string, unknown>];
    const patch = { ...held };
    for (const field of OVERRIDDEN_CONTENT)
      if (Object.hasOwn(wanted, field)) patch[field] = wanted[field];
      else delete patch[field];
    const source = nodeOf(doc, id);
    if (source?.type === 'text') resetPatchRuns(patch, source, held, wanted);
    if (Object.keys(patch).length > 0) out[id] = patch;
  }
  if (jsonEqual(out, mine)) delete props.overrides;
  else props.overrides = Object.keys(out).length > 0 ? out : null;
}

/** Sets the runs of `patch` so the layer shows the baseline's links and the styling kept. */
function resetPatchRuns(
  patch: Record<string, unknown>,
  source: DesignNode,
  held: object,
  wanted: object,
): void {
  const shown = (of: object) => overridden(source, of) as unknown as Record<string, unknown>;
  const [now, then] = [shown(held), shown(wanted)];
  const props: Record<string, unknown> = {};
  if (now.text !== then.text) props.text = then.text;
  resetRuns(props, now, then, 'content', true);
  const runs = 'runs' in props ? (props.runs ?? []) : (now.runs ?? []);
  delete patch.runs;
  // Without runs of its own a patch shows the definition's, or none under new text.
  if (!jsonEqual(shown(patch).runs ?? [], runs)) patch.runs = runs;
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
