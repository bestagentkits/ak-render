/** Native Canvas source only. The Worker never loads a Studio renderer or opens linked files. */
import { lockViolations, ownLocks } from '../../../src/design/commands/locks.js';
import { parseDesign } from '../../../src/design/parse.js';
import { DESIGN_FORMAT, type DesignDocument } from '../../../src/design/types.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../../../src/json.js';
import { checkNodes } from './config.js';
import { type DocRefusal, DOCUMENT_LIMITS, docRefusal } from './document-contract.js';

export const isCanvas = (spec: unknown): spec is DesignDocument =>
  isPlainObject(spec) && spec.format === DESIGN_FORMAT;

export function canvasSpec(input: unknown): { spec: JsonValue } | DocRefusal {
  if (!isCanvas(input) || 'kind' in input || 'blocks' in input || 'slides' in input)
    return docRefusal('DOC_REJECTED', 'send a native .akdesign document');
  const parsed = parseDesign(JSON.stringify(input));
  if (!parsed.ok) return docRefusal('DOC_REJECTED', 'the design does not validate');
  const doc = parsed.document;
  if (checkNodes(Object.keys(doc.nodes).length)) return docRefusal('DOC_QUOTA', 'the design exceeds the layer budget');
  if (Object.values(doc.assets ?? {}).some((asset) => !asset.data))
    return docRefusal('DOC_REJECTED', 'embed all design assets before uploading');
  return { spec: doc as unknown as JsonValue };
}

/** Never restore through a lock. Unlocking is a separate, explicitly named operation. */
export function guardCanvas(before: DesignDocument, after: DesignDocument, unlocked: unknown): DocRefusal | undefined {
  if (before.id !== after.id) return docRefusal('DOC_REJECTED', 'a save keeps the design identity');
  const explicit = new Set(Array.isArray(unlocked) ? unlocked : []);
  for (const [id, node] of Object.entries(before.nodes)) {
    const next = after.nodes[id];
    if (!explicit.has(id) && ownLocks(node).some((aspect) => !next || !ownLocks(next).includes(aspect)))
      return docRefusal('DOC_REJECTED', 'a save or restore cannot silently remove a lock');
  }
  if (lockViolations(before, after).length)
    return docRefusal('DOC_REJECTED', 'the change affects a locked layer. Unlock and save separately first');
  return;
}

function same(a: unknown, b: unknown) {
  if (a === undefined || b === undefined) return a === b;
  return canonicalStringify(a as JsonValue) === canonicalStringify(b as JsonValue);
}

/** Stable layer IDs for review, with document-wide paint/order changes reported separately. */
export function canvasChanges(before: DesignDocument | undefined, after: DesignDocument) {
  const { nodes, ...frame } = after;
  const { nodes: previous = {}, ...oldFrame } = before ?? {};
  const keys = new Set([...Object.keys(previous), ...Object.keys(nodes)]);
  const changedBlocks = [...keys].filter((id) => !same(previous[id], nodes[id]));
  return {
    changedBlocks: changedBlocks.slice(0, DOCUMENT_LIMITS.conflictBlocks),
    changedFrame: changedBlocks.length > DOCUMENT_LIMITS.conflictBlocks || !same(oldFrame, frame),
  };
}
