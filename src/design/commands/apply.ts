/**
 * Apply a batch of commands. All or nothing: the input document is never
 * mutated, and a command that cannot apply, an invalid result or a locked layer
 * refuses the whole batch.
 */
import { isJsonValue, isPlainObject, type JsonValue } from '../../json.js';
import { jsonEqual } from '../../spec/json-patch.js';
import { cloneSubtree } from '../clone.js';
import { childIds, isContainer, nodeOf, parentIndex, subtreeIds } from '../tree.js';
import type { DesignDocument, DesignNode } from '../types.js';
import { isKnownType, isNodeId, validateDesign } from '../validate.js';
import { lockViolations } from './locks.js';
import type { ApplyResult, Change, Command } from './types.js';

class Refusal extends Error {}
const refuse = (message: string): never => {
  throw new Refusal(message);
};

interface Draft extends DesignDocument {
  nodes: Record<string, DesignNode>;
}

const existing = (doc: Draft, id: unknown): DesignNode =>
  (typeof id === 'string' ? nodeOf(doc, id) : undefined) ??
  refuse(`no node with id "${String(id)}"`);

/** A copy of an untrusted JSON value, so the caller keeps no handle on the document. */
function json<T>(value: T): T {
  if (!isJsonValue(value)) refuse('command values must be plain JSON');
  return structuredClone(value);
}

/** Put an own member, so a hostile key stays data. */
function put<T>(map: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(map, key, { value, writable: true, enumerable: true, configurable: true });
}

function childList(doc: Draft, parent: string | null): string[] {
  if (parent === null) return doc.children;
  const node = existing(doc, parent);
  if (!isContainer(node)) refuse(`"${parent}" cannot hold layers`);
  return childIds(node) as string[];
}

function setChildren(doc: Draft, parent: string | null, children: string[]): void {
  if (parent === null) doc.children = children;
  else put(doc.nodes, parent, { ...existing(doc, parent), children } as DesignNode);
}

function attach(doc: Draft, parent: string | null, id: string, index: number | undefined): void {
  const list = [...childList(doc, parent)];
  const at = index ?? list.length;
  if (!Number.isInteger(at) || at < 0 || at > list.length)
    refuse(`index ${String(index)} is out of range`);
  list.splice(at, 0, id);
  setChildren(doc, parent, list);
}

function detach(doc: Draft, id: string): string | null {
  const parent = parentIndex(doc).get(id) ?? null;
  setChildren(
    doc,
    parent,
    childList(doc, parent).filter((child) => child !== id),
  );
  return parent;
}

/** Fields `set` may not touch: identity, the tree (use `move`) and locks (use `setLocks`). */
const FIXED = new Set(['id', 'type', 'children', 'locks']);

function run(doc: Draft, command: Command): void {
  switch (command.type) {
    case 'insert': {
      const nodes = json(command.nodes as unknown as JsonValue) as unknown as DesignNode[];
      const root = Array.isArray(nodes) ? nodes[0] : undefined;
      if (!root) refuse('insert needs at least one node');
      for (const node of nodes) {
        if (!isPlainObject(node) || !isNodeId(node.id))
          refuse('every inserted node needs a valid id');
        if (nodeOf(doc, node.id)) refuse(`id "${node.id}" is already used`);
        put(doc.nodes, node.id, node);
      }
      attach(doc, command.parent, (root as DesignNode).id, command.index);
      return;
    }
    case 'delete': {
      existing(doc, command.id);
      const gone = subtreeIds(doc, command.id);
      detach(doc, command.id);
      for (const id of gone) delete doc.nodes[id];
      return;
    }
    case 'move': {
      existing(doc, command.id);
      if (command.parent !== null && subtreeIds(doc, command.id).includes(command.parent))
        refuse('a layer cannot move inside itself');
      detach(doc, command.id);
      attach(doc, command.parent, command.id, command.index);
      return;
    }
    case 'duplicate': {
      existing(doc, command.id);
      const parent = parentIndex(doc).get(command.id) ?? null;
      const copy = cloneSubtree(doc, command.id);
      for (const node of copy.nodes) put(doc.nodes, node.id, node);
      const target = command.parent === undefined ? parent : command.parent;
      const beside = target === parent ? childList(doc, parent).indexOf(command.id) + 1 : undefined;
      attach(doc, target, copy.rootId, command.index ?? beside);
      return;
    }
    case 'set': {
      const node = existing(doc, command.id);
      if (!isKnownType(node.type))
        refuse(`"${command.id}" has an unknown type and cannot be edited`);
      if (!isPlainObject(command.props)) refuse('set needs an object of fields');
      const next = { ...node } as unknown as Record<string, unknown>;
      for (const [key, value] of Object.entries(command.props)) {
        if (FIXED.has(key)) refuse(`"${key}" cannot be set`);
        if (value === null) delete next[key];
        else put(next, key, json(value));
      }
      put(doc.nodes, command.id, next as unknown as DesignNode);
      return;
    }
    case 'setLocks': {
      const node = existing(doc, command.id);
      if (!isKnownType(node.type)) refuse('an unknown node is always locked');
      const next = { ...node, locks: json(command.locks) } as DesignNode;
      if (Object.keys(command.locks).length === 0) delete next.locks;
      put(doc.nodes, command.id, next);
      return;
    }
    case 'setToken':
    case 'setAsset': {
      const section = command.type === 'setToken' ? 'tokens' : 'assets';
      const key = command.type === 'setToken' ? command.name : command.id;
      const value = command.type === 'setToken' ? command.token : command.asset;
      if (!isNodeId(key)) refuse(`"${String(key)}" is not a valid name`);
      const map = { ...doc[section] } as Record<string, unknown>;
      if (value === null) delete map[key];
      else put(map, key, json(value as unknown as JsonValue));
      if (Object.keys(map).length === 0) delete doc[section];
      else (doc as unknown as Record<string, unknown>)[section] = map;
      return;
    }
    case 'setName':
      if (typeof command.name !== 'string') refuse('a name is text');
      doc.name = command.name;
      return;
    default:
      refuse(`unknown command "${String((command as { type?: unknown }).type)}"`);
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
  for (const section of SECTIONS) {
    const a = (before[section] ?? {}) as Record<string, unknown>;
    const b = (after[section] ?? {}) as Record<string, unknown>;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      compare(
        section,
        key,
        Object.hasOwn(a, key) ? a[key] : undefined,
        Object.hasOwn(b, key) ? b[key] : undefined,
      );
  }
  const a = before as unknown as Record<string, unknown>;
  const b = after as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
    if (!(SECTIONS as readonly string[]).includes(key)) compare('root', key, a[key], b[key]);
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

export function applyCommands(
  document: DesignDocument,
  commands: readonly Command[],
  options: { allowLockChanges?: boolean } = {},
): ApplyResult {
  if (!Array.isArray(commands))
    return { ok: false, code: 'INVALID_COMMAND', message: 'commands must be a list' };
  const draft: Draft = {
    ...document,
    children: [...document.children],
    nodes: { ...document.nodes },
  };
  for (const [index, command] of commands.entries()) {
    try {
      if (!isPlainObject(command)) refuse('a command is an object');
      if (command.type === 'setLocks' && options.allowLockChanges === false)
        return {
          ok: false,
          code: 'LOCKED',
          message: 'this caller may not change locks; ask the person editing to unlock',
          index,
        };
      run(draft, command);
    } catch (error) {
      if (!(error instanceof Refusal) && !(error instanceof TypeError)) throw error;
      return { ok: false, code: 'INVALID_COMMAND', message: error.message, index };
    }
  }
  const diagnostics = validateDesign(draft);
  const errors = diagnostics.filter((d) => d.severity === 'error');
  if (errors.length > 0)
    return {
      ok: false,
      code: 'INVALID_DOCUMENT',
      message: `${errors[0]?.path}: ${errors[0]?.message}`,
      diagnostics: errors,
    };
  const locked = lockViolations(document, draft);
  if (locked.length > 0)
    return {
      ok: false,
      code: 'LOCKED',
      message: `locked: ${locked.map((v) => `${v.nodeId} (${v.aspect})`).join(', ')}`,
      locked,
    };
  const changes = changesBetween(document, draft);
  // Rebuilt from the changes so untouched entries stay the same objects as before.
  return { ok: true, document: applyChanges(document, changes, 'after'), changes };
}
