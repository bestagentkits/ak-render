/**
 * What an agent may change in one design file. A person makes a grant; the
 * agent commands only read it. A grant narrows what may be edited and never
 * passes a lock: locks are checked apart, by the design commands.
 *
 * Each command names layers and fields the grant covers. What the commands add
 * up to is checked too (`net-effect.ts`): a layer removed and made again, and
 * the layers outside the grant that would look, sit or be hidden differently.
 */
import { randomBytes } from 'node:crypto';
import { cloneSubtree } from '../../design/clone.js';
import { ASPECT_FIELDS } from '../../design/commands/aspects.js';
import type { Command } from '../../design/commands/types.js';
import { linkSpans, styleRuns } from '../../design/run-links.js';
import { designHash } from '../../design/serialize.js';
import { parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode, TextRun } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { badRequest, clip, refuse } from './answers.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import type { AgentState } from './state.js';

export type EditClass = 'content' | 'style' | 'geometry';
export const EDIT_CLASSES: readonly EditClass[] = ['content', 'style', 'geometry'];

export interface Grant {
  id: string;
  /** The design file, as a real path, and the id the design in it has. */
  file: string;
  documentId: string;
  objectIds: string[];
  classes: EditClass[];
  /** Component ids, and `token:<name>`, that may be changed although shared. */
  sharedDefinitions: string[];
  /** Set for a grant that ends once the file moves past this revision. */
  expiresRevision?: string;
  /** Such a grant after it was used or passed. It never holds again. */
  ended?: boolean;
}

export interface Rejection {
  /** Position in the commands, when one command is the reason. */
  op?: number;
  objectId?: string;
  reason: 'outside-grant' | 'class' | 'shared' | 'indirect' | 'covers' | 'not-allowed';
  message: string;
}

export interface GrantRequest {
  file: string;
  document: DesignDocument;
  objectIds: string[];
  classes: string[];
  sharedDefinitions: string[];
  once: boolean;
}

/** Make and keep a grant. Only the command a person runs calls this. */
export function createGrant(state: AgentState, request: GrantRequest): Grant {
  const { document, objectIds, sharedDefinitions } = request;
  const classes = request.classes.length === 0 ? [...EDIT_CLASSES] : request.classes;
  for (const name of classes)
    if (!EDIT_CLASSES.includes(name as EditClass))
      badRequest(`a grant allows ${EDIT_CLASSES.join(', ')}; not ${clip(name)}`);
  const count = objectIds.length + sharedDefinitions.length;
  if (count === 0) badRequest('name what the grant covers');
  if (count > CANVAS_AGENT_LIMITS.grantEntries)
    badRequest(`a grant names at most ${CANVAS_AGENT_LIMITS.grantEntries} layers and definitions`);
  for (const id of objectIds)
    if (!Object.hasOwn(document.nodes, id))
      refuse('DOC_NOT_FOUND', `the design has no layer ${clip(id)}`);
  for (const entry of sharedDefinitions) {
    const token = entry.startsWith('token:') ? entry.slice(6) : undefined;
    const known =
      token === undefined
        ? Object.hasOwn(document.nodes, entry) && document.nodes[entry]?.type === 'component'
        : Object.hasOwn(document.tokens ?? {}, token);
    if (!known) refuse('DOC_NOT_FOUND', `the design has no component or token ${clip(entry)}`);
  }
  const grant: Grant = {
    id: `grant-${randomBytes(8).toString('hex')}`,
    file: request.file,
    documentId: document.id,
    objectIds: [...new Set(objectIds)].sort(),
    classes: [...new Set(classes)].sort() as EditClass[],
    sharedDefinitions: [...new Set(sharedDefinitions)].sort(),
    ...(request.once ? { expiresRevision: designHash(document) } : {}),
  };
  state.set('grants', grant.id, grant);
  return grant;
}

/** Every grant kept for a design file, ended ones included. */
export const grantRecords = (state: AgentState, file: string): Grant[] =>
  state.list<Grant>('grants').filter((grant) => grant.file === file);

export const endGrant = (state: AgentState, grant: Grant): void =>
  state.set('grants', grant.id, { ...grant, ended: true });

/**
 * The grants of a design file that still hold at its current revision. A
 * one-time grant seen at another revision ends here, so that an undo cannot
 * bring it back.
 */
export function grantsFor(state: AgentState, file: string, document: DesignDocument): Grant[] {
  const revision = designHash(document);
  return grantRecords(state, file).filter((grant) => {
    if (grant.ended || grant.documentId !== document.id) return false;
    if (grant.expiresRevision === undefined || grant.expiresRevision === revision) return true;
    endGrant(state, grant);
    return false;
  });
}

/** The grant a call names, or the only one the file has. */
export function grantFor(
  state: AgentState,
  file: string,
  document: DesignDocument,
  wanted: unknown,
): Grant {
  const held = grantsFor(state, file, document);
  const ask =
    'ask the person to run: ak-render canvas grant <file> --ids <layer,...> [--allow content,style,geometry]';
  if (wanted !== undefined) {
    const found = held.find((grant) => grant.id === wanted);
    return (
      found ?? refuse('DOC_FORBIDDEN', `no grant of this file has that id, or it ended; ${ask}`)
    );
  }
  if (held.length === 0) refuse('DOC_FORBIDDEN', `nothing is granted for this file; ${ask}`);
  if (held.length > 1)
    badRequest(
      `name one grant with grantId: ${held
        .slice(0, 5)
        .map((grant) => grant.id)
        .join(', ')}`,
    );
  return held[0] as Grant;
}

/** The class of a field an agent may set, or undefined when it may not. */
export const classOfField = (field: string): EditClass | undefined =>
  EDIT_CLASSES.find((name) => ASPECT_FIELDS[name].includes(field));

const childrenOf = (node: DesignNode | undefined): string[] => {
  const children = (node as { children?: unknown } | undefined)?.children;
  return Array.isArray(children) ? (children as string[]) : [];
};

/** The layers as the commands so far leave them: enough of the tree to judge the next. */
class Tree {
  readonly nodes: Record<string, DesignNode>;
  readonly parents: Map<string, string | null>;
  readonly made = new Set<string>();
  /** Each copied layer, by the id of the copy. */
  readonly sources = new Map<string, string>();

  constructor(private readonly document: DesignDocument) {
    this.nodes = { ...document.nodes };
    this.parents = parentIndex(document);
  }

  add(nodes: readonly DesignNode[], root: string, parent: string | null): void {
    for (const node of nodes) {
      // A taken id makes the command itself fail; it must not turn into a layer of our own.
      if (Object.hasOwn(this.nodes, node.id)) continue;
      this.nodes[node.id] = node;
      this.made.add(node.id);
    }
    if (!this.made.has(root)) return;
    this.parents.set(root, parent);
    const stack = [root];
    while (stack.length > 0) {
      const id = stack.pop() as string;
      for (const child of childrenOf(this.nodes[id])) {
        if (!this.made.has(child)) continue;
        this.parents.set(child, id);
        stack.push(child);
      }
    }
  }

  /** Forget a deleted layer and what it holds, so that the id is free again. */
  remove(id: string): void {
    for (const gone of this.subtree(id)) {
      delete this.nodes[gone];
      this.parents.delete(gone);
      this.made.delete(gone);
    }
  }

  set(id: string, props: Record<string, unknown>): void {
    this.nodes[id] = { ...this.nodes[id], ...props } as DesignNode;
  }

  clone(id: string) {
    return cloneSubtree({ ...this.document, nodes: this.nodes }, id);
  }

  subtree(id: string): string[] {
    return [...subtreeIds({ ...this.document, nodes: this.nodes }, id)];
  }

  /** `id` and everything above it. */
  *chain(id: string): Generator<string> {
    const seen = new Set<string>();
    for (let at: string | null | undefined = id; at != null && !seen.has(at); ) {
      yield at;
      seen.add(at);
      at = this.parents.get(at);
    }
  }
}

/** A component above or at `id` that the grant does not list. */
function sharedOutside(tree: Tree, grant: Grant, id: string): string | undefined {
  for (const at of tree.chain(id))
    if (
      tree.nodes[at]?.type === 'component' &&
      !tree.made.has(at) &&
      !grant.sharedDefinitions.includes(at)
    )
      return at;
  return undefined;
}

function inScope(tree: Tree, grant: Grant, id: string): boolean {
  for (const at of tree.chain(id))
    if (grant.objectIds.includes(at) || grant.sharedDefinitions.includes(at) || tree.made.has(at))
      return true;
  return false;
}

/** The classes a change of text runs belongs to: links are content, the rest style. */
export function runClasses(before: unknown, after: unknown): EditClass[] {
  const runs = (value: unknown) => (Array.isArray(value) ? (value as TextRun[]) : []);
  const differs = (part: (list: TextRun[]) => unknown) =>
    canonicalStringify((part(runs(before)) ?? []) as JsonValue) !==
    canonicalStringify((part(runs(after)) ?? []) as JsonValue);
  return [
    ...(differs((list) => linkSpans(list)) ? (['content'] as const) : []),
    ...(differs((list) => styleRuns(list)) ? (['style'] as const) : []),
  ];
}

/**
 * The classes a token's new value changes: those of the fields that use it,
 * through other tokens too, or that of its own type when none does yet.
 */
function tokenClasses(document: DesignDocument, name: string, type?: string): EditClass[] {
  const names = new Set([name]);
  const uses = (value: unknown) => {
    const text = JSON.stringify(value) ?? '';
    return [...names].some((entry) => text.includes(`{"token":${JSON.stringify(entry)}}`));
  };
  for (let size = 0; size < names.size; ) {
    size = names.size;
    for (const [other, token] of Object.entries(document.tokens ?? {}))
      if (uses(token)) names.add(other);
  }
  const found = new Set<EditClass>();
  for (const node of Object.values(document.nodes))
    for (const [field, value] of Object.entries(node)) {
      const use = classOfField(field);
      if (use !== undefined && uses(value)) found.add(use);
    }
  return found.size > 0 ? [...found] : [type === 'number' ? 'geometry' : 'style'];
}

export interface Judged {
  rejected: Rejection[];
  /** Layers the commands made. */
  made: Set<string>;
  /** Each copied layer, by the id of the copy. */
  sources: Map<string, string>;
}

/**
 * Judge each command against what the grant names. `placing` are commands the
 * service wrote to put copies somewhere free: their layer must be in scope,
 * and they need no class of their own.
 */
export function checkCommands(
  document: DesignDocument,
  commands: readonly Command[],
  grant: Grant,
  placing: ReadonlySet<number> = new Set(),
): Judged {
  const tree = new Tree(document);
  const rejected: Rejection[] = [];
  for (const [op, command] of commands.entries()) {
    const reject = (reason: Rejection['reason'], objectId: unknown, message: string) => {
      if (rejected.length >= CANVAS_AGENT_LIMITS.rejections) return;
      const named = typeof objectId === 'string' ? { objectId: clip(objectId) } : {};
      rejected.push({ op, ...named, reason, message });
    };
    const allows = (name: EditClass, objectId: string): void => {
      if (!grant.classes.includes(name))
        reject('class', objectId, `the grant does not allow ${name} changes`);
    };
    /** Whether an existing or newly made layer may be changed. */
    const target = (id: string): boolean => {
      if (!Object.hasOwn(tree.nodes, id)) {
        reject('not-allowed', id, 'the design has no such layer');
        return false;
      }
      const shared = sharedOutside(tree, grant, id);
      if (shared !== undefined) {
        reject(
          'shared',
          id,
          `it is part of the shared definition ${clip(shared)}, which is not granted`,
        );
        return false;
      }
      if (inScope(tree, grant, id)) return true;
      reject('outside-grant', id, 'the grant does not cover this layer');
      return false;
    };
    switch (command.type) {
      case 'set': {
        if (!target(command.id)) break;
        const now = tree.nodes[command.id] as unknown as Record<string, unknown>;
        for (const [field, value] of Object.entries(command.props ?? {})) {
          const name = classOfField(field);
          if (name === undefined)
            reject('not-allowed', command.id, `"${clip(field)}" is not a field an agent may set`);
          else if (placing.has(op)) continue;
          else if (field === 'runs')
            for (const used of runClasses(now.runs, value)) allows(used, command.id);
          else allows(name, command.id);
        }
        tree.set(command.id, command.props ?? {});
        break;
      }
      case 'insert': {
        const root = command.nodes?.[0];
        if (command.nodes?.some((node) => node?.locks !== undefined))
          reject('not-allowed', root?.id, 'an agent may not set locks');
        if (command.parent === null) {
          reject('outside-grant', root?.id, 'the canvas itself is not granted');
        } else if (target(command.parent) && root) {
          allows('content', root.id);
          tree.add(command.nodes, root.id, command.parent);
        }
        break;
      }
      case 'delete': {
        if (!target(command.id)) break;
        allows('content', command.id);
        for (const id of tree.subtree(command.id))
          if (
            tree.nodes[id]?.type === 'component' &&
            !tree.made.has(id) &&
            !grant.sharedDefinitions.includes(id)
          )
            reject(
              'shared',
              id,
              'deleting it would delete a shared definition that is not granted',
            );
        tree.remove(command.id);
        break;
      }
      case 'move': {
        if (!target(command.id)) break;
        allows('geometry', command.id);
        const from = tree.parents.get(command.id) ?? null;
        for (const parent of new Set([from, command.parent])) {
          if (parent !== null) target(parent);
          else if (!tree.made.has(command.id))
            reject('outside-grant', command.id, 'the order of the canvas is not granted');
        }
        tree.parents.set(command.id, command.parent);
        break;
      }
      case 'duplicate': {
        if (!target(command.id)) break;
        allows('content', command.id);
        const beside = tree.parents.get(command.id) ?? null;
        const parent = command.parent === undefined ? beside : command.parent;
        // A copy beside its source adds to the parent without editing anything in it.
        if (parent !== beside) {
          if (parent === null)
            reject('outside-grant', command.id, 'the canvas itself is not granted');
          else target(parent);
        } else if (parent !== null) {
          const shared = sharedOutside(tree, grant, parent);
          if (shared !== undefined)
            reject(
              'shared',
              command.id,
              `the copy would join the shared definition ${clip(shared)}`,
            );
        }
        const copy = tree.clone(command.id);
        for (const [from, to] of copy.ids) tree.sources.set(to, tree.sources.get(from) ?? from);
        tree.add(copy.nodes, copy.rootId, parent);
        break;
      }
      case 'setToken': {
        if (!grant.sharedDefinitions.includes(`token:${command.name}`))
          reject('shared', command.name, 'a token is shared by layers and this one is not granted');
        const type = document.tokens?.[command.name]?.type ?? command.token?.type;
        for (const used of tokenClasses(document, command.name, type)) allows(used, command.name);
        break;
      }
      default:
        reject(
          'not-allowed',
          undefined,
          `an agent may not use "${clip(String((command as { type?: unknown }).type))}"`,
        );
    }
  }
  return { rejected, made: tree.made, sources: tree.sources };
}

/** Which layers of `document` a grant covers. */
export function scopeOf(document: DesignDocument, grant: Grant) {
  const tree = new Tree(document);
  return {
    /** Covered, and not part of a shared definition the grant leaves out. */
    covers: (id: string): boolean =>
      inScope(tree, grant, id) && sharedOutside(tree, grant, id) === undefined,
  };
}

