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
import { stepper } from '../../design/commands/apply.js';
import type { Command } from '../../design/commands/types.js';
import { designHash } from '../../design/serialize.js';
import { parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode, PathOverride } from '../../design/types.js';
import { badRequest, clip, refuse } from './answers.js';
import {
  classOfField,
  EDIT_CLASSES,
  type EditClass,
  type Rejection,
  runClasses,
} from './classes.js';
import { copyBase } from './copy-locks.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { type Carried, judgeOverrides, wholeRuns } from './overrides.js';
import type { AgentState } from './state.js';
import { type Assignment, assignment, type TaskWork } from './task-model.js';

export { classOfField, EDIT_CLASSES, type EditClass, type Rejection, runClasses };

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
  /** One branch per CLI task grant. Its commands are private to the local record. */
  task?: Assignment;
  work?: TaskWork;
}

export interface GrantRequest {
  file: string;
  document: DesignDocument;
  objectIds: string[];
  classes: string[];
  sharedDefinitions: string[];
  once: boolean;
  agent?: string;
  task?: string;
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
    ...(request.agent !== undefined || request.task !== undefined
      ? { task: assignment(request) }
      : {}),
    ...(request.once ? { expiresRevision: designHash(document) } : {}),
  };
  // Older clients must not mistake a branch for permission to write directly.
  state.set(grant.task ? 'tasks' : 'grants', grant.id, grant);
  return grant;
}

/** Every grant kept for a design file, ended ones included. */
export const grantRecords = (
  state: AgentState,
  file: string,
  kind: 'grants' | 'tasks' = 'grants',
): Grant[] => state.list<Grant>(kind).filter((grant) => grant.file === file);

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
  // A branch cannot be applied as an ordinary proposal, even implicitly.
  const held = grantsFor(state, file, document).filter((grant) => !grant.task);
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

/** The layers as the commands so far leave them: enough of the tree to judge the next. */
interface Tree {
  readonly nodes: Record<string, DesignNode>;
  readonly parents: ReadonlyMap<string, string | null>;
  readonly made: ReadonlySet<string>;
}

/** `id` and everything above it. */
function* chain(tree: Tree, id: string): Generator<string> {
  const seen = new Set<string>();
  for (let at: string | null | undefined = id; at != null && !seen.has(at); ) {
    yield at;
    seen.add(at);
    at = tree.parents.get(at);
  }
}

/** A component above or at `id` that the grant does not list. */
function sharedOutside(tree: Tree, grant: Grant, id: string): string | undefined {
  for (const at of chain(tree, id))
    if (
      tree.nodes[at]?.type === 'component' &&
      !tree.made.has(at) &&
      !grant.sharedDefinitions.includes(at)
    )
      return at;
  return undefined;
}

function inScope(tree: Tree, grant: Grant, id: string): boolean {
  for (const at of chain(tree, id))
    if (grant.objectIds.includes(at) || grant.sharedDefinitions.includes(at) || tree.made.has(at))
      return true;
  return false;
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
  for (const node of Object.values(document.nodes)) {
    const { overrides, nested, orphaned } = node as {
      overrides?: Record<string, object>;
      nested?: PathOverride[];
      orphaned?: PathOverride[];
    };
    // An override reads a token just as a field of the layer itself does.
    const layers = [
      node,
      ...Object.values(overrides ?? {}),
      ...[...(nested ?? []), ...(orphaned ?? [])].map((entry) => entry.override),
    ];
    for (const layer of layers)
      for (const [field, value] of Object.entries(layer)) {
        const use = field === 'runs' ? 'style' : classOfField(field);
        if (use !== undefined && uses(value)) found.add(use);
      }
  }
  return found.size > 0 ? [...found] : [type === 'number' ? 'geometry' : 'style'];
}

const isObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Why a path or an id names nothing, with the way that does work. */
function noSuchLayer(tree: Tree, id: string): string {
  const [head = '', inner, deeper] = id.split('/');
  if (inner === undefined || tree.nodes[head]?.type !== 'instance')
    return 'the design has no such layer';
  if (deeper !== undefined) return 'a layer of an instance inside an instance cannot be changed';
  const op = { type: 'set', id: head, props: { overrides: { [inner]: {} } } };
  return `a layer of an instance is changed by an override: ${clip(JSON.stringify(op).replace('{}', '{...}'), 200)}`;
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
  // The engine's own steps, so that nested copies have the ids it gives them.
  const run = stepper(document);
  // Copies keep the locks of their sources, as the engine judges them.
  const locks = copyBase(document, placing);
  const made = new Set<string>();
  const tree = {
    get nodes() {
      return run.draft.nodes;
    },
    get parents() {
      return run.parents;
    },
    made,
  };
  const subtree = (id: string) => [...subtreeIds(run.draft, id)];
  /** Apply a command; the layers it made are the agent's own. */
  const step = (command: Command, index: number): void => {
    // Not a list of every layer before each command: copies make that many.
    if (!run.step(command)) return;
    locks.watch({
      command,
      index,
      draft: run.draft,
      parents: run.parents,
      copies: run.copies,
      made: run.made,
    });
    if (command.type === 'delete')
      for (const id of made) if (!Object.hasOwn(run.draft.nodes, id)) made.delete(id);
    if (command.type === 'insert') for (const node of command.nodes) made.add(node.id);
    if (command.type === 'duplicate') for (const id of run.made) made.add(id);
  };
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
        reject('not-allowed', id, noSuchLayer(tree, id));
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
    const misnamed = misnamedField(command);
    if (misnamed) {
      reject('not-allowed', undefined, misnamed);
      continue;
    }
    switch (command.type) {
      case 'set': {
        if (!isObject(command.props)) {
          reject('not-allowed', command.id, 'props is an object of the fields to set');
          break;
        }
        if (!target(command.id)) break;
        const node = tree.nodes[command.id] as DesignNode;
        const now = node as unknown as Record<string, unknown>;
        for (const [field, value] of Object.entries(command.props)) {
          if (field === 'overrides' && node.type === 'instance') {
            judgeOverrides(
              {
                instance: node,
                nodes: tree.nodes,
                document,
                locked: locks.base,
                before: { overrides: now.overrides },
                after: { overrides: value },
              },
              grant.classes,
              reject,
            );
            continue;
          }
          const name = classOfField(field);
          if (name === undefined)
            reject('not-allowed', command.id, `"${clip(field)}" is not a field an agent may set`);
          else if (placing.has(op)) continue;
          else if (field === 'runs') {
            wholeRuns(value, `$.nodes.${clip(command.id)}.runs`);
            for (const used of runClasses(now.runs, value)) allows(used, command.id);
          } else allows(name, command.id);
        }
        step(command, op);
        break;
      }
      case 'insert': {
        if (!Array.isArray(command.nodes) || !command.nodes.every(isObject)) {
          reject('not-allowed', undefined, 'nodes is a list of layers');
          break;
        }
        const root = command.nodes[0];
        if (command.nodes.some((node) => node.locks !== undefined))
          reject('not-allowed', root?.id, 'an agent may not set locks');
        if (command.parent === null) {
          reject('outside-grant', root?.id, 'the canvas itself is not granted');
        } else if (target(command.parent) && root) {
          allows('content', root.id);
          step(command, op);
          for (const node of command.nodes) {
            if (node.type !== 'instance' || !made.has(node.id)) continue;
            // A layer made again keeps what it carried without asking anew.
            judgeOverrides(
              {
                instance: node,
                nodes: tree.nodes,
                document,
                locked: locks.base,
                before: (document.nodes[node.id] ?? {}) as Carried,
                after: node as Carried,
              },
              grant.classes,
              reject,
            );
          }
        }
        break;
      }
      case 'delete': {
        if (!target(command.id)) break;
        allows('content', command.id);
        for (const id of subtree(command.id))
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
        step(command, op);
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
        step(command, op);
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
        step(command, op);
        break;
      }
      case 'setToken': {
        if (!grant.sharedDefinitions.includes(`token:${command.name}`))
          reject('shared', command.name, 'a token is shared by layers and this one is not granted');
        const type = document.tokens?.[command.name]?.type ?? command.token?.type;
        for (const used of tokenClasses(document, command.name, type)) allows(used, command.name);
        step(command, op);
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
  return { rejected, made, sources: run.copies };
}

/** What is wrong with the field of a command that names a layer or a token. */
function misnamedField(command: Command): string | undefined {
  const given = command as unknown as Record<string, unknown>;
  const names = (value: unknown) => typeof value === 'string';
  const parent = (value: unknown) => value === null || names(value);
  switch (command.type) {
    case 'set':
    case 'delete':
      return names(given.id) ? undefined : `${command.type} needs "id", the id of a layer`;
    case 'move':
    case 'duplicate':
      if (!names(given.id)) return `${command.type} needs "id", the id of a layer`;
      if (command.type === 'duplicate' && given.parent === undefined) return undefined;
      return parent(given.parent)
        ? undefined
        : `${command.type} takes "parent", the id of a layer or null`;
    case 'insert':
      return parent(given.parent) ? undefined : 'insert needs "parent", the id of a layer or null';
    case 'setToken':
      return names(given.name) ? undefined : 'setToken needs "name", the name of a token';
    default:
      return undefined;
  }
}

/** Which layers of `document` a grant covers. */
export function scopeOf(document: DesignDocument, grant: Grant) {
  const tree = { nodes: document.nodes, parents: parentIndex(document), made: new Set<string>() };
  return {
    /** Covered, and not part of a shared definition the grant leaves out. */
    covers: (id: string): boolean =>
      inScope(tree, grant, id) && sharedOutside(tree, grant, id) === undefined,
  };
}
