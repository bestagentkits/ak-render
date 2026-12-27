/** Local branch data. An assignment is public to the CLI; work lives only in its grant record. */
import { createHash } from 'node:crypto';
import type { Command } from '../../design/commands/types.js';
import { isTokenRef } from '../../design/dependencies.js';
import { designHash } from '../../design/serialize.js';
import { subtreeIds } from '../../design/tree.js';
import type { DesignDocument } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { badRequest } from './answers.js';
import type { GrantRequest } from './grants.js';

export type Edit = Extract<Command, { type: 'set' }>;

export interface Assignment {
  agent: string;
  name: string;
  artboard: string;
  baseRevision: string;
  createdAt: string;
  phase:
    | 'open'
    | 'proposed'
    | 'reviewed'
    | 'merging'
    | 'merged'
    | 'rolling-back'
    | 'rolled-back'
    | 'cancelled';
  proposedAt?: string;
  proposalDigest?: string;
  reviewedAt?: string;
  reviewedHead?: string;
  resultRevision?: string;
  mergedAt?: string;
  rolledBackAt?: string;
  cancelledAt?: string;
}

export interface TaskWork {
  ops: Edit[];
  undo: Edit[];
  reads: Record<string, string>;
  review?: string;
}

const LABEL = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/u;

export function assignment(request: GrantRequest): Assignment {
  const { agent, task, objectIds, sharedDefinitions, once, document } = request;
  if (!agent || !task || !LABEL.test(agent) || !LABEL.test(task))
    return badRequest(
      'give --agent and --task together, each a short name of up to 64 letters, numbers, dots, dashes or underscores starting with a letter or number',
    );
  const [artboard] = objectIds;
  if (
    !artboard ||
    objectIds.length !== 1 ||
    !document.children.includes(artboard) ||
    document.nodes[artboard]?.type !== 'artboard' ||
    sharedDefinitions.length ||
    once
  )
    return badRequest(
      'a task grant takes --ids with one top-level artboard, without --shared or --once',
    );
  return {
    agent,
    name: task,
    artboard,
    baseRevision: designHash(document),
    createdAt: new Date().toISOString(),
    phase: 'open',
  };
}

export const digest = (data: unknown): string =>
  createHash('sha256')
    .update(canonicalStringify(data as JsonValue))
    .digest('hex');

/**
 * Follow reads, never writes, beyond the board. Both the old fields and the
 * replacement fields matter. Follow aliases in inactive modes too. Components
 * may themselves contain instances. Navigation links never enter this graph.
 */
export function taskReads(doc: DesignDocument, board: string, ops: Edit[]): Record<string, string> {
  const reads: Record<string, string> = {
    roots: digest(doc.children),
    mode: digest(doc.mode ?? null),
    libraries: digest(doc.libraries ?? []),
    assets: digest(doc.assets ?? {}),
  };
  const tokens = new Set<string>();
  const components = new Set<string>();
  function refs(value: unknown) {
    if (value === null || typeof value !== 'object') return;
    if (isTokenRef(value)) tokens.add(value.token);
    for (const child of Object.values(value)) refs(child);
  }
  function tree(id: string) {
    const nodes = subtreeIds(doc, id).map((key) => doc.nodes[key]);
    for (const node of nodes) {
      refs(node);
      if (node?.type === 'instance' && typeof node.component === 'string')
        components.add(node.component);
    }
    return digest(nodes);
  }
  refs(ops);
  reads[`artboard:${board}`] = tree(board);
  // Set iteration visits newly discovered dependencies once.
  for (const id of components) reads[`component:${id}`] = tree(id);
  for (const name of tokens) {
    const token = doc.tokens?.[name];
    refs(token);
    reads[`token:${name}`] = digest(token ?? null);
  }
  return reads;
}
