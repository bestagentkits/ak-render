/**
 * The editing session every surface shares: revision guard, undo and redo,
 * gesture coalescing and restore. It holds no view state and does no I/O.
 */

import { jsonEqual } from '../../spec/json-patch.js';
import { normalise } from '../parse.js';
import { designHash } from '../serialize.js';
import { nodeOf } from '../tree.js';
import type { DesignDocument, LockAspect } from '../types.js';
import { validateDesign } from '../validate.js';
import {
  applyChanges,
  changesBetween,
  lockedError,
  NO_LOCK_CHANGES,
  runCommands,
} from './apply.js';
import { lockChanges, lockViolations, ownLocks } from './locks.js';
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
  /**
   * The gesture of the step before the open one. When both steps are there to
   * join, they and this batch become one step under `gesture`.
   */
  joins?: string;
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
  /** Without the right to change locks, a step that would touch a lock is refused. */
  undo(options?: { allowLockChanges?: boolean }): SessionResult | undefined;
  redo(options?: { allowLockChanges?: boolean }): SessionResult | undefined;
  /** Bring back an earlier version as a new, undoable edit. History is not rewritten. */
  restore(
    version: DesignDocument,
    options?: { overrideLocks?: boolean; allowLockChanges?: boolean; baseHash?: string },
  ): SessionResult;
  reset(
    id: string,
    aspect: LockAspect,
    baseline: DesignDocument,
    options?: ApplyOptions,
  ): SessionResult;
}

/**
 * Freeze what the session shares with its callers: the history holds the same
 * objects, so a write to any output would rewrite it. A value found frozen was
 * frozen here, all the way down.
 */
function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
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
  // What ends where it began is not an edit.
  return [...byKey.values()].filter((c) =>
    c.before === undefined || c.after === undefined
      ? c.before !== c.after
      : !jsonEqual(c.before, c.after),
  );
}

export function createDesignSession(
  initial: DesignDocument,
  options: { historyLimit?: number } = {},
): DesignSession {
  const limit = options.historyLimit ?? 500;
  // A private copy: the caller keeps no handle on the history's document.
  let document = freeze(normalise(structuredClone(initial)));
  /** The redo steps each step displaced, in case it ends where it began. */
  const displaced = new WeakMap<HistoryEntry, HistoryEntry[]>();
  let hash: string | undefined;
  let open: string | undefined;
  const undoStack: HistoryEntry[] = [];
  const redoStack: HistoryEntry[] = [];
  const current = () => (hash ??= designHash(document));
  /**
   * Take `next` as the document. Everything that can throw happens before the
   * first assignment, so a failed step leaves the session as it was. Callers
   * move their history only after this returns.
   */
  const move = (next: DesignDocument) => {
    const frozen = freeze(next);
    const hashed = designHash(frozen);
    document = frozen;
    hash = hashed;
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
  /** The step a batch with this gesture continues, and the one it folds that into. */
  const continued = ({ gesture, joins }: ApplyOptions) => {
    const top = undoStack[undoStack.length - 1];
    if (gesture === undefined || gesture !== open || top?.gesture !== gesture) return {};
    const under = undoStack[undoStack.length - 2];
    return { top, below: joins !== undefined && under?.gesture === joins ? under : undefined };
  };

  const preview = (commands: readonly Command[], given: ApplyOptions = {}): ApplyResult => {
    const conflict = stale(given.baseHash);
    if (conflict) return conflict;
    const result = runCommands(document, commands, given, document);
    if (result.ok || result.code !== 'LOCKED') return result;
    // A step may take back what it did: a batch that continues one is also
    // accepted when the locks allow it from where the step began.
    const { top, below } = continued(given);
    if (!top) return result;
    let start = applyChanges(document, top.changes, 'before');
    if (below) start = applyChanges(start, below.changes, 'before');
    if (lockChanges(start, document).length > 0) return result;
    const again = runCommands(document, commands, given, start);
    return again.ok ? again : result;
  };

  const commit = (next: DesignDocument, changes: Change[], label: string, given: ApplyOptions) => {
    if (changes.length === 0) return { ok: true as const, hash: current(), changes };
    freeze(changes);
    const { gesture } = given;
    const { top, below } = continued(given);
    const earlier = below ? merge(below.changes, top.changes) : top?.changes;
    const joined = earlier && freeze(merge(earlier, changes));
    move(next);
    const into = below ?? top;
    if (into && joined) {
      if (below) undoStack.pop();
      into.changes = joined;
      into.gesture = gesture as string;
      if (joined.length === 0) {
        undoStack.pop();
        redoStack.push(...(displaced.get(into) ?? []));
        open = undefined;
        return { ok: true as const, hash: current(), changes };
      }
    } else {
      const entry = { label, changes, ...(gesture === undefined ? {} : { gesture }) };
      displaced.set(entry, redoStack.splice(0));
      undoStack.push(entry);
      if (undoStack.length > limit) undoStack.shift();
    }
    open = gesture;
    return { ok: true as const, hash: current(), changes };
  };

  const step = (
    from: HistoryEntry[],
    to: HistoryEntry[],
    side: 'before' | 'after',
    given: { allowLockChanges?: boolean },
  ): SessionResult | undefined => {
    const entry = from[from.length - 1];
    if (!entry) return undefined;
    // The exact inverse of an edit that was accepted. A person who may change
    // locks replays it as it was; anyone else is checked like a command.
    const next = applyChanges(document, entry.changes, side);
    if (given.allowLockChanges === false) {
      if (lockChanges(document, next).length > 0) return lockedError([], NO_LOCK_CHANGES);
      const locked = lockViolations(document, next);
      if (locked.length > 0) return lockedError(locked);
    }
    open = undefined;
    move(next);
    from.pop();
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
    // Copies: dropping or editing an entry must not change the history.
    get undoStack() {
      return undoStack.map((entry) => ({ ...entry }));
    },
    get redoStack() {
      return redoStack.map((entry) => ({ ...entry }));
    },
    preview,
    apply(commands, given = {}) {
      const result = preview(commands, given);
      if (!result.ok) return result;
      return commit(result.document, result.changes, given.label ?? 'Edit', given);
    },
    endGesture() {
      open = undefined;
    },
    undo: (given = {}) => step(undoStack, redoStack, 'before', given),
    redo: (given = {}) => step(redoStack, undoStack, 'after', given),
    restore(version, given = {}) {
      const conflict = stale(given.baseHash);
      if (conflict) return conflict;
      let next: DesignDocument | undefined;
      try {
        next = normalise(structuredClone(version));
      } catch {
        // Not data; reported below.
      }
      const errors = next ? validateDesign(next).filter((d) => d.severity === 'error') : [];
      if (!next || errors.length > 0 || next.id !== document.id)
        return {
          ok: false,
          code: 'INVALID_DOCUMENT',
          message: 'that is not a valid version of this design',
          diagnostics: errors,
        };
      const permitted = given.allowLockChanges !== false;
      if (!permitted && lockChanges(document, next).length > 0)
        return lockedError([], NO_LOCK_CHANGES);
      if (!permitted || !given.overrideLocks) {
        const locked = lockViolations(document, next);
        // A version may add locks, but not silently lose one.
        for (const id of lockChanges(document, next)) {
          const now = nodeOf(document, id);
          const then = nodeOf(next, id);
          if (!now || !then) continue;
          const kept = new Set(ownLocks(then));
          for (const aspect of ownLocks(now))
            if (!kept.has(aspect)) locked.push({ nodeId: id, aspect });
        }
        if (locked.length > 0)
          return lockedError(
            locked,
            'restoring would change locked layers; unlock them or override locks',
          );
      }
      open = undefined;
      return commit(next, changesBetween(document, next), 'Restore', {});
    },
    reset(id, aspect, baseline, given = {}) {
      return this.apply(resetCommands(document, baseline, id, aspect), {
        label: 'Reset',
        ...given,
      });
    },
  };
}
