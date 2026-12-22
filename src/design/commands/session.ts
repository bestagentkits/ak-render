/**
 * The editing session every surface shares: revision guard, undo and redo,
 * gesture coalescing and restore. It holds no view state and does no I/O.
 */
import { designHash } from '../serialize.js';
import type { DesignDocument, LockAspect } from '../types.js';
import { validateDesign } from '../validate.js';
import { applyChanges, applyCommands, changesBetween } from './apply.js';
import { lockViolations } from './locks.js';
import { resetCommands } from './reset.js';
import type { ApplyResult, Change, Command, CommandError } from './types.js';

export interface ApplyOptions {
  /** Hash the writer last saw. A different current hash refuses the write. */
  baseHash?: string;
  /**
   * Batches sharing a gesture id, until `endGesture`, are one undo step: every
   * pointer move of one drag.
   */
  gesture?: string;
  label?: string;
  /** False for callers that may edit but not unlock. */
  allowLockChanges?: boolean;
}

export interface HistoryEntry {
  label: string;
  gesture?: string;
  changes: Change[];
}

export type SessionResult = { ok: true; hash: string; changes: Change[] } | CommandError;

export interface DesignSession {
  readonly document: DesignDocument;
  readonly hash: string;
  readonly undoStack: readonly HistoryEntry[];
  readonly redoStack: readonly HistoryEntry[];
  apply(commands: readonly Command[], options?: ApplyOptions): SessionResult;
  /** What `apply` would do, without doing it. */
  preview(commands: readonly Command[], options?: ApplyOptions): ApplyResult;
  endGesture(): void;
  undo(): SessionResult | undefined;
  redo(): SessionResult | undefined;
  /** Bring back an earlier version as a new, undoable edit. History is not rewritten. */
  restore(
    version: DesignDocument,
    options?: { overrideLocks?: boolean; baseHash?: string },
  ): SessionResult;
  reset(
    id: string,
    aspect: LockAspect,
    baseline: DesignDocument,
    options?: ApplyOptions,
  ): SessionResult;
}

/** Changes of two consecutive batches as one: first `before`, last `after`. */
function merge(earlier: Change[], later: Change[]): Change[] {
  const byKey = new Map(earlier.map((c) => [`${c.section}/${c.key}`, c]));
  for (const change of later) {
    const key = `${change.section}/${change.key}`;
    const first = byKey.get(key);
    if (!first) byKey.set(key, change);
    else {
      const { after: _replaced, ...start } = first;
      byKey.set(key, { ...start, ...(change.after === undefined ? {} : { after: change.after }) });
    }
  }
  return [...byKey.values()].filter((c) => !(c.before === undefined && c.after === undefined));
}

export function createDesignSession(
  initial: DesignDocument,
  options: { historyLimit?: number } = {},
): DesignSession {
  const limit = options.historyLimit ?? 500;
  let document = initial;
  let hash: string | undefined;
  let open: string | undefined;
  const undoStack: HistoryEntry[] = [];
  const redoStack: HistoryEntry[] = [];
  const current = () => (hash ??= designHash(document));
  const move = (next: DesignDocument) => {
    document = next;
    hash = undefined;
  };
  const stale = (baseHash: string | undefined): CommandError | undefined =>
    baseHash === undefined || baseHash === current()
      ? undefined
      : {
          ok: false,
          code: 'REVISION_CONFLICT',
          message: 'the document changed since you read it; read it again and retry',
          head: current(),
        };
  const preview = (commands: readonly Command[], given: ApplyOptions = {}): ApplyResult =>
    stale(given.baseHash) ?? applyCommands(document, commands, given);

  const commit = (next: DesignDocument, changes: Change[], label: string, gesture?: string) => {
    if (changes.length === 0) return { ok: true as const, hash: current(), changes };
    move(next);
    redoStack.length = 0;
    const top = undoStack[undoStack.length - 1];
    if (gesture !== undefined && gesture === open && top?.gesture === gesture) {
      top.changes = merge(top.changes, changes);
    } else {
      undoStack.push({ label, changes, ...(gesture === undefined ? {} : { gesture }) });
      if (undoStack.length > limit) undoStack.shift();
    }
    open = gesture;
    return { ok: true as const, hash: current(), changes };
  };

  const step = (from: HistoryEntry[], to: HistoryEntry[], side: 'before' | 'after') => {
    const entry = from.pop();
    if (!entry) return undefined;
    open = undefined;
    // The exact inverse of an edit that was accepted, applied in order, so no lock is re-checked.
    move(applyChanges(document, entry.changes, side));
    to.push(entry);
    return { ok: true as const, hash: current(), changes: entry.changes };
  };

  return {
    get document() {
      return document;
    },
    get hash() {
      return current();
    },
    undoStack,
    redoStack,
    preview,
    apply(commands, given = {}) {
      const result = preview(commands, given);
      if (!result.ok) return result;
      return commit(result.document, result.changes, given.label ?? 'Edit', given.gesture);
    },
    endGesture() {
      open = undefined;
    },
    undo: () => step(undoStack, redoStack, 'before'),
    redo: () => step(redoStack, undoStack, 'after'),
    restore(version, given = {}) {
      const conflict = stale(given.baseHash);
      if (conflict) return conflict;
      const errors = validateDesign(version).filter((d) => d.severity === 'error');
      if (errors.length > 0 || version.id !== document.id)
        return {
          ok: false,
          code: 'INVALID_DOCUMENT',
          message: 'that is not a valid version of this design',
          diagnostics: errors,
        };
      const locked = given.overrideLocks ? [] : lockViolations(document, version);
      if (locked.length > 0)
        return {
          ok: false,
          code: 'LOCKED',
          message: 'restoring would change locked layers; unlock them or override locks',
          locked,
        };
      open = undefined;
      return commit(version, changesBetween(document, version), 'Restore');
    },
    reset(id, aspect, baseline, given = {}) {
      return this.apply(resetCommands(document, baseline, id, aspect), {
        label: 'Reset',
        ...given,
      });
    },
  };
}
