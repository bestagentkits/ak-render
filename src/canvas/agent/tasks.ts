/**
 * A local task branch is one immutable command batch under a CLI-only grant.
 * No shadow document: every review and merge replays the branch on the file
 * after checking its read set. A reviewer must approve the resulting head.
 */
import { parseDesign } from '../../design/parse.js';
import { designHash } from '../../design/serialize.js';
import type { DesignDocument } from '../../design/types.js';
import { DiagnosticBag } from '../../diagnostics.js';
import { isJsonValue, isPlainObject } from '../../json.js';
import { scanForbiddenKeys } from '../../spec/forbidden.js';
import { nodeIo, readDesignFile, StudioFileError } from '../studio/studio-files.js';
import { saveDesignFile } from '../studio/studio-save.js';
import { badRequest, bounded, type CanvasAnswer, Refused, refuse } from './answers.js';
import { type Grant, grantsFor } from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { evaluateAgentEdit } from './service.js';
import type { AgentState } from './state.js';
import { type Assignment, digest, type Edit, type TaskWork, taskReads } from './task-model.js';

interface Request {
  action: string;
  grantId: string;
  values: Record<string, string>;
  confirm: boolean;
  args: Record<string, unknown>;
}

function parse(source: string): DesignDocument {
  const parsed = parseDesign(source);
  return parsed.ok ? parsed.document : refuse('DOC_FILE_INVALID', 'the file is not a valid design');
}

function checkSize(value: unknown) {
  if (Buffer.byteLength(JSON.stringify(value)) > CANVAS_AGENT_LIMITS.replyBytes)
    refuse(
      'DOC_REJECTED',
      'the complete task, its dependencies or its review would be too large; use a smaller task',
    );
}

function commands(args: Record<string, unknown>): Edit[] {
  if (JSON.stringify(args).length > CANVAS_AGENT_LIMITS.argumentChars || !isJsonValue(args))
    badRequest('send a smaller batch of JSON commands');
  const bag = new DiagnosticBag();
  scanForbiddenKeys(args, bag);
  if (bag.list().length > 0) badRequest('the command includes a forbidden field');
  const { ops } = args;
  if (
    Object.keys(args).length !== 1 ||
    !Array.isArray(ops) ||
    !ops.length ||
    ops.length > CANVAS_AGENT_LIMITS.ops
  )
    return badRequest(`give only ops with 1 to ${CANVAS_AGENT_LIMITS.ops} set commands`);
  for (const op of ops) {
    if (
      !isPlainObject(op) ||
      op.type !== 'set' ||
      typeof op.id !== 'string' ||
      Object.keys(op).length !== 3 ||
      !isPlainObject(op.props) ||
      !Object.keys(op.props).length ||
      ['component', 'children', 'locks', 'ref'].some((key) =>
        Object.hasOwn(op.props as object, key),
      )
    )
      badRequest(
        'a task can only set fields of existing layers, without changing references, children or locks',
      );
  }
  checkSize(ops);
  return ops as Edit[];
}

/** One undo per node, restoring the original fields even if the batch set them twice. */
function inverse(doc: DesignDocument, ops: Edit[]): Edit[] {
  const changes = new Map<string, Record<string, unknown>>();
  for (const { id, props } of ops) {
    const prior = doc.nodes[id] as unknown as Record<string, unknown>;
    const undo = changes.get(id) ?? {};
    for (const key of Object.keys(props)) undo[key] = Object.hasOwn(prior, key) ? prior[key] : null;
    changes.set(id, undo);
  }
  return [...changes].map(([id, props]) => ({ type: 'set', id, props }));
}

function run(state: AgentState, path: string, request: Request): CanvasAnswer {
  const { action, values, grantId, confirm } = request;
  // Observe every actual revision, including status and save-time rereads,
  // under the file lock. An undo must never revive an ordinary one-time grant.
  const observe = (source: string) => {
    const document = parse(source);
    grantsFor(state, path, document);
    return document;
  };
  const current = observe(readDesignFile(path));
  const head = designHash(current);
  const grant = state.get<Grant>('tasks', grantId);
  if (
    !grant?.task ||
    grant.id !== grantId ||
    grant.ended ||
    grant.file !== path ||
    grant.documentId !== current.id ||
    grant.sharedDefinitions.length ||
    grant.objectIds.length !== 1 ||
    grant.objectIds[0] !== grant.task.artboard
  )
    return refuse('DOC_FORBIDDEN', 'name a current task grant for this file');
  let task = grant.task;
  const { work } = grant;
  const now = new Date().toISOString();
  const reply = (extra: Record<string, unknown> = {}): CanvasAnswer => ({
    ok: true,
    grantId,
    task,
    head,
    ...extra,
  });
  const record = (changes: Partial<Assignment>, next: TaskWork | undefined = work) => {
    task = { ...task, ...changes };
    state.set('tasks', grantId, { ...grant, task, work: next });
  };
  const conflict = (message: string, extra: Record<string, unknown> = {}): never =>
    refuse('DOC_CONFLICT', message, { head, ...extra });

  // A crash after the rename can lose the receipt. Never risk a second write.
  if (task.phase === 'merging' || task.phase === 'rolling-back') {
    const merging = task.phase === 'merging';
    if (head !== (merging ? task.resultRevision : task.reviewedHead))
      return conflict(
        'an interrupted write has no matching result; inspect the file and revoke this grant',
      );
    record(
      merging ? { phase: 'merged', mergedAt: now } : { phase: 'rolled-back', rolledBackAt: now },
    );
  }
  if (action === 'status') return reply();
  if (['merge', 'cancel', 'rollback'].includes(action) && !confirm)
    badRequest('a person must explicitly confirm this action before it can proceed');
  if (action === 'cancel') {
    if (task.phase === 'cancelled') return reply({ replay: true });
    if (task.phase === 'merged' || task.phase === 'rolled-back')
      return conflict('a completed task cannot be cancelled');
    record({ phase: 'cancelled', cancelledAt: now });
    return reply();
  }
  if (task.phase === 'cancelled') return conflict('the task was cancelled');

  if (action === 'propose') {
    if (values.agent !== task.agent || values.task !== task.name)
      return refuse('DOC_FORBIDDEN', 'the agent and task must match the assignment');
    if (values.baseRevision !== task.baseRevision)
      return conflict('give the assigned base revision');
    const ops = commands(request.args);
    const proposalDigest = digest({ grantId, baseRevision: task.baseRevision, ops });
    if (task.phase !== 'open') {
      if (
        work &&
        ['proposed', 'reviewed'].includes(task.phase) &&
        proposalDigest === task.proposalDigest
      )
        return reply({ replay: true });
      return conflict('a task can propose only once; request another task grant');
    }
    if (head !== task.baseRevision)
      return conflict('the file moved past the assignment; request a new task grant');
    const checked = evaluateAgentEdit(current, ops, grant, undefined);
    const { next, changes } = checked;
    if (!changes.length || designHash(next) === head)
      return badRequest('the proposal changes nothing');
    const undo = inverse(current, ops);
    const staged = { ops, undo, reads: taskReads(current, task.artboard, ops) };
    checkSize(staged);
    const proposed = { ...task, phase: 'proposed' as const, proposalDigest, proposedAt: now };
    // Refuse a branch that cannot be reviewed in full or undone safely.
    reviewOf(proposed, staged, checked, grant);
    record(proposed, staged);
    return reply();
  }

  if (!work) return conflict('this task has no proposal');
  if (action === 'rollback') {
    if (values.baseRevision !== task.resultRevision || !task.resultRevision)
      return conflict('name the merged revision to roll back');
    if (task.phase === 'rolled-back' && head === task.reviewedHead) return reply({ replay: true });
    if (task.phase !== 'merged' || head !== task.resultRevision)
      return conflict('only the latest unchanged merge can be rolled back');
    const { next } = evaluateAgentEdit(current, work.undo, grant, undefined);
    if (designHash(next) !== task.reviewedHead)
      return conflict('the inverse would not restore the reviewed head');
    return write(next, true);
  }
  if (action !== 'review' && action !== 'merge') return badRequest('unknown task command');
  if (action === 'merge' && (!work.review || values.review !== work.review))
    return conflict('inspect the current review and use its digest to approve that result');
  if (task.phase === 'merged' && action === 'merge' && head === task.resultRevision)
    return reply({ replay: true });
  if (task.phase !== 'proposed' && task.phase !== 'reviewed')
    return conflict('this task is closed');

  const reads = taskReads(current, task.artboard, work.ops);
  const conflicts = Object.keys(work.reads).filter((key) => reads[key] !== work.reads[key]);
  if (conflicts.length)
    return conflict('the artboard or a dependency changed; cancel and request a new task grant', {
      conflicts,
    });
  const checked = evaluateAgentEdit(current, work.ops, grant, undefined);
  const result = reviewOf(task, work, checked, grant);
  if (action === 'review') {
    record(result.task, { ...work, review: result.review });
    return result;
  }
  if (
    task.phase !== 'reviewed' ||
    result.review !== work.review ||
    task.reviewedHead !== head ||
    result.task.resultRevision !== task.resultRevision
  )
    return conflict('the review is stale; review the new head before approving');
  return write(checked.next, false);

  function reviewOf(
    proposed: Assignment,
    staged: TaskWork,
    checked: ReturnType<typeof evaluateAgentEdit>,
    scope: Grant,
  ) {
    const { next, changes, also, hidden } = checked;
    const restored = evaluateAgentEdit(next, staged.undo, scope, undefined);
    if (designHash(restored.next) !== head)
      return refuse('DOC_REJECTED', 'this change cannot be rolled back exactly');
    const resultRevision = designHash(next);
    const review = digest({
      grantId,
      proposal: proposed.proposalDigest,
      head,
      resultRevision,
      changes,
      also,
      hidden,
    });
    const result = {
      ok: true as const,
      head,
      grantId,
      task: {
        ...proposed,
        phase: 'reviewed' as const,
        reviewedAt: now,
        reviewedHead: head,
        resultRevision,
      },
      review,
      ops: staged.ops,
      changes,
      also,
      hidden,
      dependencies: Object.keys(staged.reads),
    };
    checkSize(result);
    return result;
  }

  function write(next: DesignDocument, undo: boolean): CanvasAnswer {
    const previous = task.phase;
    record({ phase: undo ? 'rolling-back' : 'merging' });
    let outcome: ReturnType<typeof saveDesignFile>;
    try {
      outcome = saveDesignFile(nodeIo, {
        path,
        baseRevision: head,
        parse: observe,
        next: () => next,
      });
    } catch (error) {
      record({ phase: previous });
      throw error;
    }
    if ('conflict' in outcome) {
      record({ phase: previous });
      return conflict('the file changed while saving', { head: outcome.conflict.head });
    }
    // Only a committed result can expire grants. A preview, refusal or failed
    // write must leave grants on the unchanged head available.
    grantsFor(state, path, next);
    record(undo ? { phase: 'rolled-back', rolledBackAt: now } : { phase: 'merged', mergedAt: now });
    return reply({ head: outcome.saved.revision });
  }
}

export async function runTask(
  state: AgentState,
  path: string,
  request: Request,
): Promise<CanvasAnswer> {
  try {
    return await state.exclusive(path, () => run(state, path, request));
  } catch (error) {
    if (error instanceof Refused) return bounded(error.answer);
    if (error instanceof StudioFileError || (error as NodeJS.ErrnoException).code === 'LOCKED')
      throw error;
    return {
      ok: false,
      code: 'DOC_REJECTED',
      message: 'the task could not finish; check the file and local task status',
    };
  }
}
