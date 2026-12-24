/**
 * Apply a batch of commands. All or nothing: the input document is never
 * mutated, and a command that cannot apply, an invalid result or a locked layer
 * refuses the whole batch.
 */
import { isPlainObject, type JsonValue } from '../../json.js';
import { jsonEqual } from '../../spec/json-patch.js';
import { cloneSubtree } from '../clone.js';
import { show } from '../diagnostics.js';
import { DESIGN_LIMITS } from '../limits.js';
import { childIds, isContainer, nodeOf, parentIndex, subtreeIds } from '../tree.js';
import type { DesignDocument, DesignNode } from '../types.js';
import {
  isBaseField,
  isKnownType,
  isNodeId,
  type UnknownField,
  validateDesign,
} from '../validate.js';
import { lockChanges, lockViolations, withoutLibraryLocks } from './locks.js';
import type { ApplyResult, Change, Command, CommandError, LockViolation } from './types.js';

class Refusal extends Error {}
const refuse = (message: string): never => {
  throw new Refusal(message);
};

interface Draft extends DesignDocument {
  nodes: Record<string, DesignNode>;
}

const existing = (doc: Draft, id: unknown): DesignNode =>
  (typeof id === 'string' ? nodeOf(doc, id) : undefined) ?? refuse(`no node with id "${show(id)}"`);

/** Plain JSON data within the depth a design may have; a cycle runs out of depth. */
function isData(value: unknown, depth = 0): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || depth >= DESIGN_LIMITS.jsonDepth) return false;
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return false;
  return Object.values(value).every((v) => isData(v, depth + 1));
}

/** A copy of an untrusted JSON value, so the caller keeps no handle on the document. */
function json<T>(value: T): T {
  if (!isData(value)) refuse('command values must be plain JSON, not too deeply nested');
  return structuredClone(value);
}

/** Put an own member, so a hostile key stays data. */
function put<T>(map: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(map, key, { value, writable: true, enumerable: true, configurable: true });
}

/**
 * State shared by the commands of one batch, so many of them do not each walk
 * the whole document or copy the same child list.
 */
class Batch {
  /** The ids the latest duplicate gave its copies; an id freed earlier may be one. */
  made: string[] = [];
  /** Where to look for the next free id of each copy; see `freshId`. */
  readonly lowest = new Map<string, number>();
  /** Layers in the draft, and how many the copies of this batch have added. */
  private total: number | undefined;
  private copied = 0;
  private full = false;
  private index: Map<string, string | null> | undefined;
  /** Child lists this batch has already copied and may change in place. */
  private readonly owned = new WeakSet<string[]>();
  /** Token and asset maps this batch has already copied. */
  private readonly maps = new Map<'tokens' | 'assets', Record<string, unknown>>();

  constructor(readonly doc: Draft) {
    this.owned.add(doc.children);
  }

  /** The token or asset map to write to, copied once for the whole batch. */
  section(section: 'tokens' | 'assets'): Record<string, unknown> {
    let map = this.maps.get(section);
    if (!map) {
      map = { ...this.doc[section] } as Record<string, unknown>;
      this.maps.set(section, map);
      (this.doc as unknown as Record<string, unknown>)[section] = map;
    }
    return map;
  }

  /** Leave out a map the batch wrote to and left empty. */
  prune(): void {
    for (const [section, map] of this.maps)
      if (Object.keys(map).length === 0) delete this.doc[section];
  }

  get parents(): Map<string, string | null> {
    this.index ??= parentIndex(this.doc);
    return this.index;
  }

  list(parent: string | null): readonly string[] {
    if (parent === null) return this.doc.children;
    const node = existing(this.doc, parent);
    if (!isContainer(node)) refuse(`"${show(parent)}" cannot hold layers`);
    return childIds(node);
  }

  private writable(parent: string | null): string[] {
    const list = this.list(parent) as string[];
    if (this.owned.has(list)) return list;
    const copy = [...list];
    this.owned.add(copy);
    // Only a parent's list is shared: the top level was copied with the draft.
    const id = parent as string;
    put(this.doc.nodes, id, { ...existing(this.doc, id), children: copy } as DesignNode);
    return copy;
  }

  attach(parent: string | null, id: string, index: number | undefined): void {
    const length = this.list(parent).length;
    const at = index ?? length;
    if (!Number.isInteger(at) || at < 0 || at > length)
      refuse(`index ${show(index)} is out of range`);
    // Build the index before the list changes under it.
    const parents = this.parents;
    this.writable(parent).splice(at, 0, id);
    parents.set(id, parent);
  }

  detach(id: string): string | null {
    const parent = this.parents.get(id) ?? null;
    const list = this.writable(parent);
    const at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    this.parents.delete(id);
    return parent;
  }

  private get size(): number {
    this.total ??= Object.keys(this.doc.nodes).length;
    return this.total;
  }

  /**
   * Refuse a copy before it is made. A layer copied into itself doubles with
   * each command, and deleting copies again does not take their cost back.
   */
  room(layers: () => number): void {
    // Once over, later copies are refused without being counted.
    const wanted = this.full ? 0 : layers();
    this.full ||=
      this.size + wanted > DESIGN_LIMITS.nodes || this.copied + wanted > DESIGN_LIMITS.nodes;
    if (this.full) refuse(`a design holds at most ${DESIGN_LIMITS.nodes} layers, copies included`);
    this.copied += wanted;
  }

  /** Forget a node that left the document. */
  removed(id: string): void {
    this.total = this.size - 1;
    delete this.doc.nodes[id];
    this.parents.delete(id);
    this.lowest.clear();
  }

  /** Record a node that is new to the document, with the children it brings. */
  added(node: DesignNode): void {
    this.total = this.size + 1;
    put(this.doc.nodes, node.id, node);
    for (const child of childIds(node)) this.index?.set(child, node.id);
  }

  /** Whether `target` is `id` or lies inside it. */
  within(target: string, id: string): boolean {
    const seen = new Set<string>();
    for (let at: string | null | undefined = target; at != null && !seen.has(at); ) {
      if (at === id) return true;
      seen.add(at);
      at = this.parents.get(at);
    }
    return false;
  }
}

/** Fields `set` may not touch: identity, the tree (use `move`) and locks (use `setLocks`). */
const FIXED = new Set(['id', 'type', 'children', 'locks']);

/** Runs one command; a duplicate reports which source each new id came from. */
function run(batch: Batch, command: Command, copies: Map<string, string>): void {
  const { doc } = batch;
  switch (command.type) {
    case 'insert': {
      const nodes = json(command.nodes as unknown as JsonValue) as unknown as DesignNode[];
      const root = Array.isArray(nodes) ? nodes[0] : undefined;
      if (!root) refuse('insert needs at least one node');
      for (const node of nodes) {
        if (!isPlainObject(node) || !isNodeId(node.id))
          refuse('every inserted node needs a valid id');
        if (typeof node.type !== 'string' || !isKnownType(node.type))
          refuse(`"${show(node.type)}" is not a layer type this version can create`);
        if (nodeOf(doc, node.id)) refuse(`id "${node.id}" is already used`);
        batch.added(node);
      }
      batch.attach(command.parent, (root as DesignNode).id, command.index);
      return;
    }
    case 'delete': {
      existing(doc, command.id);
      const gone = subtreeIds(doc, command.id);
      batch.detach(command.id);
      for (const id of gone) batch.removed(id);
      return;
    }
    case 'move': {
      existing(doc, command.id);
      if (command.parent !== null && batch.within(command.parent, command.id))
        refuse('a layer cannot move inside itself');
      batch.detach(command.id);
      batch.attach(command.parent, command.id, command.index);
      return;
    }
    case 'duplicate': {
      existing(doc, command.id);
      const parent = batch.parents.get(command.id) ?? null;
      batch.room(() => subtreeIds(doc, command.id).length);
      const copy = cloneSubtree(doc, command.id, batch.lowest);
      for (const node of copy.nodes) batch.added(node);
      for (const [from, to] of copy.ids) copies.set(to, copies.get(from) ?? from);
      batch.made = [...copy.ids.values()];
      const target = command.parent === undefined ? parent : command.parent;
      const beside = target === parent ? batch.list(parent).indexOf(command.id) + 1 : undefined;
      batch.attach(target, copy.rootId, command.index ?? beside);
      return;
    }
    case 'set': {
      const node = existing(doc, command.id);
      if (!isPlainObject(command.props)) refuse('set needs an object of fields');
      const next = { ...node } as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(command.props)) {
        if (FIXED.has(key)) refuse(`"${key}" cannot be set`);
        if (!isKnownType(node.type) && !isBaseField(key))
          refuse(`"${show(key)}" belongs to an unknown layer type and cannot be edited`);
        if (value === null) delete next[key];
        else put(next, key, json(value));
      }
      put(doc.nodes, command.id, next as unknown as DesignNode);
      return;
    }
    case 'setLocks': {
      const node = existing(doc, command.id);
      const next = { ...node, locks: json(command.locks) } as DesignNode;
      // An unknown node keeps an empty map: without one it is fully locked.
      if (isKnownType(node.type) && Object.keys(command.locks).length === 0) delete next.locks;
      put(doc.nodes, command.id, next);
      return;
    }
    case 'setToken':
    case 'setAsset': {
      const section = command.type === 'setToken' ? 'tokens' : 'assets';
      const key = command.type === 'setToken' ? command.name : command.id;
      const value = command.type === 'setToken' ? command.token : command.asset;
      if (!isNodeId(key)) refuse(`"${show(key)}" is not a valid name`);
      const map = batch.section(section);
      if (value === null) delete map[key];
      else put(map, key, json(value as unknown as JsonValue));
      return;
    }
    case 'setName':
      if (typeof command.name !== 'string') refuse('a name is text');
      doc.name = command.name;
      return;
    case 'setMode':
      if (command.mode === null) delete doc.mode;
      else if (isNodeId(command.mode)) doc.mode = command.mode;
      else refuse('a mode is a short name, or null');
      return;
    case 'setLibrary': {
      const value = command.library === null ? null : json(command.library as unknown as JsonValue);
      if (value !== null && (value as { id?: unknown }).id !== command.id)
        refuse('the library entry must carry the id it is stored under');
      const list = [...(doc.libraries ?? [])];
      const at = list.findIndex((entry) => entry.id === command.id);
      if (value === null) {
        if (at >= 0) list.splice(at, 1);
      } else if (at >= 0) list[at] = value as unknown as (typeof list)[number];
      else list.push(value as unknown as (typeof list)[number]);
      list.sort((a, b) => (a.id < b.id ? -1 : 1));
      if (list.length === 0) delete doc.libraries;
      else doc.libraries = list;
      return;
    }
    default:
      refuse(`unknown command "${show((command as { type?: unknown }).type)}"`);
  }
}

const SECTIONS = ['nodes', 'tokens', 'assets'] as const;

/** The entries that differ. Reversing it is swapping `before` and `after`. */
export function changesBetween(before: DesignDocument, after: DesignDocument): Change[] {
  const changes: Change[] = [];
  const compare = (section: Change['section'], key: string, a: unknown, b: unknown) => {
    if (a === b || jsonEqual(a, b)) return;
    changes.push({
      section,
      key,
      ...(a === undefined ? {} : { before: a }),
      ...(b === undefined ? {} : { after: b }),
    });
  };
  // Own entries only: a preserved field may be named like a member of every object.
  const entry = (map: Record<string, unknown>, key: string) =>
    Object.hasOwn(map, key) ? map[key] : undefined;
  const walk = (
    section: Change['section'],
    a: Record<string, unknown>,
    b: Record<string, unknown>,
  ) => {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      if (section !== 'root' || !(SECTIONS as readonly string[]).includes(key))
        compare(section, key, entry(a, key), entry(b, key));
  };
  for (const section of SECTIONS)
    walk(
      section,
      (before[section] ?? {}) as Record<string, unknown>,
      (after[section] ?? {}) as Record<string, unknown>,
    );
  walk(
    'root',
    before as unknown as Record<string, unknown>,
    after as unknown as Record<string, unknown>,
  );
  return changes;
}

/** Set every changed entry to its `before` (undo) or `after` (redo) value. */
export function applyChanges(
  doc: DesignDocument,
  changes: readonly Change[],
  side: 'before' | 'after',
): DesignDocument {
  const next = { ...doc, nodes: { ...doc.nodes } } as unknown as Record<string, unknown>;
  for (const section of ['tokens', 'assets'] as const)
    if (doc[section]) next[section] = { ...doc[section] };
  for (const change of changes) {
    if (change.section !== 'root') next[change.section] ??= {};
    const map = (change.section === 'root' ? next : next[change.section]) as Record<
      string,
      unknown
    >;
    if (change[side] === undefined) delete map[change.key];
    else put(map, change.key, change[side]);
  }
  for (const section of ['tokens', 'assets'] as const) {
    const map = next[section];
    if (map && Object.keys(map).length === 0) delete next[section];
  }
  return next as unknown as DesignDocument;
}

/** Unknown fields the batch wrote: any that the document did not already hold there. */
function written(
  before: DesignDocument,
  after: Set<string>,
  copies: Map<string, string>,
): string | undefined {
  if (after.size === 0) return undefined;
  const held = new Set<string>();
  validateDesign(before, { unknown: held });
  // A copy carries its source's fields under new ids, override keys included.
  const source = (id: string | null) => (id === null ? id : (copies.get(id) ?? id));
  for (const entry of after) {
    const [node, override, path, value] = JSON.parse(entry) as UnknownField;
    const from: UnknownField = [source(node), source(override), path, value];
    if (held.has(JSON.stringify(from))) continue;
    return [
      node === null ? '' : `$.nodes.${node}`,
      override === null ? '' : `.overrides.${override}`,
      path,
    ].join('');
  }
  return undefined;
}

/** What the caller can do about a refused text edit. */
const ADVICE: Record<NonNullable<LockViolation['reason']>, string> = {
  'text-restyled':
    'A style lock lets text change when every kept character keeps its style and new text takes the style of what it replaces or sits beside. Replace text with mixed styles in smaller parts',
  'text-too-large':
    'The text change is too large to compare with the locked styling. Make it in smaller edits',
};

export function lockedError(locked: LockViolation[], message?: string): CommandError {
  const listed = locked.slice(0, 10).map((v) => `${v.nodeId} (${v.aspect})`);
  const reason = locked.find((v) => v.reason)?.reason;
  return {
    ok: false,
    code: 'LOCKED',
    message:
      message ??
      `locked: ${listed.join(', ')}${
        reason ? `. ${ADVICE[reason]}, or ask the person editing to unlock` : ''
      }`,
    locked,
  };
}

export const NO_LOCK_CHANGES = 'this caller may not change locks; ask the person editing to unlock';

export function applyCommands(
  document: DesignDocument,
  commands: readonly Command[],
  options: { allowLockChanges?: boolean } = {},
): ApplyResult {
  return runCommands(document, commands, options, document);
}

/** The draft of a batch after one of its commands. */
export interface Step {
  command: Command;
  index: number;
  draft: DesignDocument;
  parents: ReadonlyMap<string, string | null>;
  /** Each copy made so far, by its id, with the layer it came from. */
  copies: ReadonlyMap<string, string>;
  /** After a duplicate, the ids it gave. */
  made: readonly string[];
}

/**
 * The commands of a batch one at a time, with no check of the result, for a
 * caller that judges each against the layers as the earlier ones left them. Not
 * exported from the package.
 */
export function stepper(document: DesignDocument) {
  const draft: Draft = {
    ...document,
    children: [...document.children],
    nodes: { ...document.nodes },
  };
  const batch = new Batch(draft);
  const copies = new Map<string, string>();
  return {
    draft: draft as DesignDocument,
    copies,
    get parents(): ReadonlyMap<string, string | null> {
      return batch.parents;
    },
    /** The ids the latest duplicate made. */
    get made(): readonly string[] {
      return batch.made;
    },
    /** False for a command that cannot apply; the batch would stop there. */
    step(command: Command): boolean {
      try {
        run(batch, command, copies);
        return true;
      } catch (error) {
        if (!(error instanceof Refusal) && !(error instanceof TypeError)) throw error;
        return false;
      }
    },
  };
}

/**
 * `applyCommands`, with the locked layers judged against `lockBase`: the
 * document, or for the session the one an undo step began from. `watch` sees
 * the draft after each command, and may fill in `lockBase` as it goes. Not
 * exported from the package.
 */
export function runCommands(
  document: DesignDocument,
  commands: readonly Command[],
  options: { allowLockChanges?: boolean },
  lockBase: DesignDocument,
  watch?: (step: Step) => void,
): ApplyResult {
  if (!Array.isArray(commands))
    return { ok: false, code: 'INVALID_COMMAND', message: 'commands must be a list' };
  const permitted = options.allowLockChanges !== false;
  const draft: Draft = {
    ...document,
    children: [...document.children],
    nodes: { ...document.nodes },
  };
  const batch = new Batch(draft);
  const copies = new Map<string, string>();
  const relocked = new Set<string>();
  for (const [index, command] of commands.entries()) {
    try {
      if (!isPlainObject(command)) refuse('a command is an object');
      if (command.type === 'setLocks') {
        if (!permitted) return { ok: false, code: 'LOCKED', message: NO_LOCK_CHANGES, index };
        relocked.add(command.id);
      }
      run(batch, command, copies);
      watch?.({ command, index, draft, parents: batch.parents, copies, made: batch.made });
    } catch (error) {
      if (!(error instanceof Refusal) && !(error instanceof TypeError)) throw error;
      return { ok: false, code: 'INVALID_COMMAND', message: error.message, index };
    }
  }
  batch.prune();
  const unknown = new Set<string>();
  const errors = validateDesign(draft, { unknown }).filter((d) => d.severity === 'error');
  if (errors.length > 0)
    return {
      ok: false,
      code: 'INVALID_DOCUMENT',
      message: `${errors[0]?.path}: ${errors[0]?.message}`,
      diagnostics: errors,
    };
  const field = written(document, unknown, copies);
  if (field !== undefined)
    return {
      ok: false,
      code: 'INVALID_COMMAND',
      message: `${show(field)} is not a field this version can write`,
    };
  // Without the right, no lock may differ at all. With it, a lock on a layer
  // that stays may only differ because `setLocks` said so.
  const changed = lockChanges(document, draft).filter(
    (id) =>
      !permitted ||
      (!relocked.has(id) && nodeOf(document, id) !== undefined && nodeOf(draft, id) !== undefined),
  );
  if (changed.length > 0)
    return lockedError(
      [],
      permitted
        ? `locks of ${changed.slice(0, 10).join(', ')} can only change through setLocks`
        : NO_LOCK_CHANGES,
    );
  // Setting locks changes no layer, so whoever may set them can always unlock.
  const onlyLocks = permitted && commands.every((command) => command.type === 'setLocks');
  // A batch that moves a library to another release is that library speaking.
  const moving = new Set(
    commands.flatMap((command) => (command.type === 'setLibrary' ? [command.id] : [])),
  );
  const base = permitted && moving.size > 0 ? withoutLibraryLocks(lockBase, moving) : lockBase;
  const locked = onlyLocks ? [] : lockViolations(base, draft, { mayDeleteUnknown: permitted });
  if (locked.length > 0) return lockedError(locked);
  const changes = changesBetween(document, draft);
  // Rebuilt from the changes so untouched entries stay the same objects as before.
  return { ok: true, document: applyChanges(document, changes, 'after'), changes };
}
