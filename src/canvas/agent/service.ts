/**
 * The agent commands over the design files of one folder. The command line and
 * the MCP `canvas` tool both call this, with the same arguments and answers.
 *
 * Reading needs only the folder. Changing an existing design needs a grant a
 * person made, goes through the design commands, and takes two calls: a
 * preview that writes nothing, then an apply of that preview.
 */
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { applyCommands, runCommands } from '../../design/commands/apply.js';
import { lockChanges } from '../../design/commands/locks.js';
import type { Command } from '../../design/commands/types.js';
import { parseDesign } from '../../design/parse.js';
import { designHash, serializeDesign } from '../../design/serialize.js';
import type { DesignDocument } from '../../design/types.js';
import { DiagnosticBag } from '../../diagnostics.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { scanForbiddenKeys } from '../../spec/forbidden.js';
import {
  confine,
  nodeIo,
  readDesignFile,
  StudioFileError,
  type StudioIo,
  searchDesignFiles,
} from '../studio/studio-files.js';
import { saveDesignFile } from '../studio/studio-save.js';
import { badRequest, brief, type CanvasAnswer, clip, page, Refused, refuse } from './answers.js';
import { auditDesign, introduced } from './audit.js';
import { type Diff, summarize } from './diff.js';
import { exportDesign } from './export-file.js';
import { checkCommands, checkEffects, type Grant, grantFor, grantsFor } from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { fullNodes, outline } from './query.js';
import { type AgentState, createAgentState, keyId } from './state.js';
import { variantCommands } from './variants.js';

export const CANVAS_ACTIONS = [
  'list',
  'create',
  'inspect',
  'selection',
  'query',
  'preview',
  'variants',
  'apply',
  'diff',
  'audit',
  'export',
] as const;
export type CanvasAction = (typeof CANVAS_ACTIONS)[number];

export interface CanvasServiceOptions {
  /** The folder whose design files the calls may name. */
  root: string;
  /** The person's home, under which grants and proposals are kept. */
  home: string;
  io?: StudioIo;
}

export interface CanvasService {
  run(args: Record<string, unknown>): Promise<CanvasAnswer>;
}

interface Proposal {
  id: string;
  file: string;
  grantId: string;
  baseRevision: string;
  nextRevision: string;
  commands: Command[];
  /** The commands that only make and place copies. */
  placement: Command[];
  diff: Diff;
  answer?: Record<string, unknown>;
}

interface Loaded {
  path: string;
  document: DesignDocument;
  revision: string;
}

const CODES = {
  PATH_REFUSED: 'DOC_FORBIDDEN',
  NOT_FOUND: 'DOC_NOT_FOUND',
  NO_FOLDER: 'DOC_NOT_FOUND',
  EXISTS: 'DOC_CONFLICT',
  TOO_LARGE: 'DOC_REJECTED',
  READ_ONLY: 'DOC_FORBIDDEN',
  IO: 'DOC_REJECTED',
} as const;

function parsed(source: string): DesignDocument {
  const result = parseDesign(source);
  if (result.ok) return result.document;
  const first = result.diagnostics.find((d) => d.severity === 'error') ?? result.diagnostics[0];
  return refuse(
    'DOC_FILE_INVALID',
    clip(`${first?.path ?? '$'}: ${first?.message ?? 'the design is not valid'}`, 200),
  );
}

export function createCanvasService(options: CanvasServiceOptions): CanvasService {
  const root = realpathSync(options.root);
  const io = options.io ?? nodeIo;
  const state: AgentState = createAgentState(options.home);

  const load = (file: unknown): Loaded => {
    const path = confine(root, file);
    const document = parsed(readDesignFile(path));
    return { path, document, revision: designHash(document) };
  };

  const atRevision = (loaded: Loaded, args: Record<string, unknown>): void => {
    if (typeof args.baseRevision !== 'string') badRequest('give baseRevision, from inspect');
    if (args.baseRevision !== loaded.revision)
      refuse('DOC_CONFLICT', 'the file changed; read it again and propose your change anew', {
        head: loaded.revision,
        next: { action: 'inspect', file: args.file },
      });
  };

  /**
   * Run the commands through the design commands. Locks are judged against the
   * file with the copies already made and placed, so a copy keeps what was
   * locked on its source. No lock of an existing layer may change or go.
   */
  function run(current: DesignDocument, commands: Command[], placement: Command[]) {
    const placed = applyCommands(current, placement, { allowLockChanges: true });
    const applied = runCommands(
      current,
      commands,
      { allowLockChanges: true },
      placed.ok ? placed.document : current,
    );
    const lost = applied.ok
      ? lockChanges(current, applied.document).filter((id) => Object.hasOwn(current.nodes, id))
      : [];
    const violations =
      lost.length > 0
        ? lost.map((nodeId) => ({ nodeId, aspect: undefined }))
        : !applied.ok && applied.code === 'LOCKED'
          ? (applied.locked ?? [])
          : [];
    if (lost.length > 0 || (!applied.ok && applied.code === 'LOCKED'))
      refuse('DOC_FORBIDDEN', 'a lock protects what this changes; nothing was written', {
        rejected: violations.slice(0, CANVAS_AGENT_LIMITS.rejections).map((v) => ({
          objectId: clip(v.nodeId),
          reason: 'locked',
          ...(v.aspect ? { aspect: v.aspect } : {}),
        })),
      });
    if (!applied.ok)
      return refuse('DOC_REJECTED', clip(applied.message, 400), {
        rejected: [
          { ...(applied.index === undefined ? {} : { op: applied.index }), reason: 'invalid' },
        ],
      });
    return applied;
  }

  /** Everything a change must pass, against the file as it is now. */
  function evaluate(
    current: DesignDocument,
    commands: Command[],
    placement: Command[],
    grant: Grant,
  ) {
    const named = checkCommands(current, commands, grant);
    if (named.length > 0)
      refuse('DOC_FORBIDDEN', 'the grant does not cover this change; nothing was written', {
        rejected: named,
      });
    const applied = run(current, commands, placement);
    const effects = checkEffects(current, applied.document, grant);
    if (effects.rejected.length > 0)
      refuse('DOC_FORBIDDEN', 'this change reaches layers outside the grant; nothing was written', {
        rejected: effects.rejected,
      });
    return { next: applied.document, changes: applied.changes, also: effects.also };
  }

  function propose(
    loaded: Loaded,
    args: Record<string, unknown>,
    commands: unknown,
    placed?: Command[],
  ): Record<string, unknown> {
    atRevision(loaded, args);
    if (!Array.isArray(commands) || commands.length === 0)
      badRequest('ops is a list of design commands');
    const list = commands as Command[];
    if (list.length > CANVAS_AGENT_LIMITS.ops)
      badRequest(`send at most ${CANVAS_AGENT_LIMITS.ops} ops at once`);
    if (list.some((op) => typeof op !== 'object' || op === null || Array.isArray(op)))
      badRequest('each op is a design command object');
    const grant = grantFor(state, loaded.path, loaded.document, args.grantId);
    const placement = placed ?? list.filter((op) => op.type === 'duplicate');
    const { next, changes, also } = evaluate(loaded.document, list, placement, grant);
    const diff = summarize(changes);
    const id = `p-${keyId(
      canonicalStringify([loaded.path, loaded.revision, grant.id, list] as unknown as JsonValue),
    )}`;
    const proposal: Proposal = {
      id,
      file: loaded.path,
      grantId: grant.id,
      baseRevision: loaded.revision,
      nextRevision: designHash(next),
      commands: list,
      placement,
      diff,
    };
    // A preview already applied keeps the answer it gave.
    const held = state.get<Proposal>('proposals', id);
    if (!held?.answer) state.set('proposals', id, proposal);
    const found = introduced(auditDesign(loaded.document), auditDesign(next));
    return {
      proposalId: id,
      baseRevision: loaded.revision,
      grantId: grant.id,
      diff,
      ...(also.length > 0 ? { alsoChanges: also } : {}),
      rejected: [],
      audit: { introduced: found.slice(0, 10), total: found.length },
    };
  }

  const proposalFor = (loaded: Loaded, id: unknown): Proposal => {
    const found = typeof id === 'string' ? state.get<Proposal>('proposals', id) : undefined;
    return found && found.file === loaded.path
      ? found
      : refuse('DOC_NOT_FOUND', 'no such proposal for this file; preview the change again');
  };

  /** The stored answer of an idempotency key, or how to store one. */
  function keyed(loaded: string, args: Record<string, unknown>, what: unknown) {
    const key = args.idempotencyKey;
    if (key === undefined) return { held: undefined, keep: () => {} };
    if (typeof key !== 'string' || key === '' || key.length > CANVAS_AGENT_LIMITS.keyChars)
      badRequest(`idempotencyKey is 1 to ${CANVAS_AGENT_LIMITS.keyChars} characters`);
    const id = keyId(canonicalStringify([loaded, key as string]));
    const fingerprint = keyId(canonicalStringify(what as JsonValue));
    const record = state.get<{ fingerprint: string; answer: Record<string, unknown> }>('keys', id);
    if (record && record.fingerprint !== fingerprint)
      badRequest('this idempotencyKey was already used for a different request');
    return {
      held: record?.answer,
      keep: (answer: Record<string, unknown>) => state.set('keys', id, { fingerprint, answer }),
    };
  }

  function apply(args: Record<string, unknown>): Record<string, unknown> {
    const loaded = load(args.file);
    const proposal = proposalFor(loaded, args.proposalId);
    const once = keyed(loaded.path, args, ['apply', proposal.id]);
    if (args.baseRevision !== proposal.baseRevision)
      badRequest('baseRevision is that of the preview');
    const replay = (answer: Record<string, unknown>) => ({
      ...answer,
      replay: true,
      ...(answer.revision === loaded.revision ? {} : { head: loaded.revision }),
    });
    if (once.held) return replay(once.held);
    if (proposal.answer) return replay(proposal.answer);
    const answer = {
      proposalId: proposal.id,
      revision: proposal.nextRevision,
      changed: proposal.diff.total,
    };
    const record = () => {
      state.set('proposals', proposal.id, { ...proposal, answer });
      once.keep(answer);
    };
    // The file already holds the result: a write whose record was lost.
    if (
      loaded.revision === proposal.nextRevision &&
      proposal.nextRevision !== proposal.baseRevision
    ) {
      record();
      return replay(answer);
    }
    atRevision(loaded, args);
    const check = (current: DesignDocument) => {
      const grant = grantFor(state, loaded.path, current, proposal.grantId);
      const { next } = evaluate(current, proposal.commands, proposal.placement, grant);
      if (designHash(next) !== proposal.nextRevision)
        refuse('DOC_CONFLICT', 'the change no longer gives what was previewed; preview it again', {
          head: loaded.revision,
        });
      return next;
    };
    if (args.dryRun === true) {
      check(loaded.document);
      return { ...answer, dryRun: true };
    }
    if (args.confirm !== true)
      refuse('DOC_FORBIDDEN', 'apply writes the file and needs confirm: true', {
        next: { action: 'diff', file: args.file, proposalId: proposal.id },
      });
    const outcome = saveDesignFile(io, {
      path: loaded.path,
      baseRevision: proposal.baseRevision,
      parse: parsed,
      next: check,
    });
    if ('conflict' in outcome)
      refuse('DOC_CONFLICT', 'the file changed while applying; nothing was written', {
        head: outcome.conflict.head,
      });
    record();
    return answer;
  }

  function create(args: Record<string, unknown>): Record<string, unknown> {
    const path = confine(root, args.file);
    const once = keyed(path, args, ['create', args.name, args.width, args.height, args.ops ?? []]);
    if (once.held) return { ...once.held, replay: true };
    const size = (value: unknown, fallback: number) => {
      if (value === undefined) return fallback;
      return typeof value === 'number' && value > 0 && value <= 100_000
        ? value
        : badRequest('width and height are numbers from 1 to 100000');
    };
    const name = typeof args.name === 'string' ? args.name.slice(0, 200) : 'Untitled';
    const ops = args.ops ?? [];
    if (!Array.isArray(ops) || ops.length > CANVAS_AGENT_LIMITS.ops)
      badRequest(`ops is a list of at most ${CANVAS_AGENT_LIMITS.ops} insert commands`);
    if ((ops as Command[]).some((op) => op?.type !== 'insert'))
      badRequest('a new design takes insert ops, under the parent "artboard"');
    const empty: DesignDocument = {
      format: 'akdesign',
      version: 1,
      id: `design-${randomBytes(8).toString('hex')}`,
      name,
      children: [],
      nodes: {},
    };
    const board = {
      id: 'artboard',
      type: 'artboard' as const,
      name,
      x: 0,
      y: 0,
      width: size(args.width, 1200),
      height: size(args.height, 800),
      fills: [{ kind: 'solid' as const, color: '#ffffff' }],
      children: [],
    };
    const made = applyCommands(
      empty,
      [{ type: 'insert', parent: null, nodes: [board] }, ...(ops as Command[])],
      { allowLockChanges: false },
    );
    if (!made.ok) return refuse('DOC_REJECTED', clip(made.message, 400));
    const answer = {
      file: args.file,
      revision: designHash(made.document),
      id: made.document.id,
      artboard: 'artboard',
    };
    if (args.dryRun === true) return { ...answer, dryRun: true };
    try {
      io.create(path, serializeDesign(made.document));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        refuse('DOC_CONFLICT', 'a file with that name is already there; nothing was written');
      refuse('DOC_REJECTED', `the file was not written: ${(error as NodeJS.ErrnoException).code}`);
    }
    once.keep(answer);
    return answer;
  }

  async function answer(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    switch (args.action as CanvasAction) {
      case 'list': {
        const found = searchDesignFiles(root);
        const { items, ...rest } = page(found.files, args.cursor, args.limit);
        return { files: items, ...rest, ...(found.truncated ? { truncated: true } : {}) };
      }
      case 'create':
        return create(args);
      case 'inspect':
      case 'query': {
        const loaded = load(args.file);
        const head = { file: args.file, revision: loaded.revision };
        if (args.action === 'inspect' && args.ids !== undefined)
          return { ...head, nodes: fullNodes(loaded.document, args.ids) };
        const found = outline(loaded.document, {
          under: args.under,
          ...(args.action === 'query'
            ? { type: args.type, name: args.name, text: args.text, token: args.token }
            : {}),
        });
        const { items, ...rest } = page(found, args.cursor, args.limit);
        return { ...head, layers: items, ...rest };
      }
      case 'selection': {
        const loaded = load(args.file);
        const held = grantsFor(state, loaded.path, loaded.document);
        const head = { file: args.file, revision: loaded.revision };
        if (held.length === 0) return { ...head, selection: null };
        const grant = grantFor(state, loaded.path, loaded.document, args.grantId);
        const present = grant.objectIds.filter((id) => Object.hasOwn(loaded.document.nodes, id));
        const named = present.slice(0, CANVAS_AGENT_LIMITS.fullNodes);
        return {
          ...head,
          selection: {
            grantId: grant.id,
            objectIds: named,
            total: present.length,
            classes: grant.classes,
            sharedDefinitions: grant.sharedDefinitions,
          },
          nodes: named.length > 0 ? fullNodes(loaded.document, named) : [],
        };
      }
      case 'preview':
        return propose(load(args.file), args, args.ops);
      case 'variants': {
        const loaded = load(args.file);
        atRevision(loaded, args);
        const plan = variantCommands(loaded.document, args.objectId, args.variants);
        return {
          ...propose(loaded, args, plan.commands, plan.placement),
          variants: plan.copies.map((copy) => copy.id),
        };
      }
      case 'apply':
        return apply(args);
      case 'diff': {
        const loaded = load(args.file);
        const proposal = proposalFor(loaded, args.proposalId);
        return {
          proposalId: proposal.id,
          baseRevision: proposal.baseRevision,
          applied: proposal.answer !== undefined,
          diff: proposal.diff,
        };
      }
      case 'audit': {
        const loaded = load(args.file);
        const within =
          args.ids !== undefined
            ? new Set(fullNodes(loaded.document, args.ids).map((node) => node.id))
            : args.under !== undefined
              ? new Set(outline(loaded.document, { under: args.under }).map((entry) => entry.id))
              : undefined;
        const result = auditDesign(loaded.document, within ? (id) => within.has(id) : undefined);
        const { items, ...rest } = page(result.findings, args.cursor, args.limit);
        return {
          file: args.file,
          revision: loaded.revision,
          findings: items,
          ...rest,
          unmeasured: result.unmeasured,
        };
      }
      case 'export': {
        const loaded = load(args.file);
        return exportDesign(root, loaded.path, args);
      }
      default:
        return badRequest(`action is one of ${CANVAS_ACTIONS.join(', ')}`);
    }
  }

  return {
    async run(args) {
      try {
        if ((JSON.stringify(args)?.length ?? 0) > CANVAS_AGENT_LIMITS.argumentChars)
          badRequest('the arguments are too large; send the change in smaller parts');
        const bag = new DiagnosticBag();
        scanForbiddenKeys(args, bag);
        const first = bag.list()[0];
        if (first) badRequest(clip(`${first.path}: that key is not accepted`, 200));
        const result = { ok: true as const, ...(await answer(args)) };
        if (Buffer.byteLength(JSON.stringify(result)) > CANVAS_AGENT_LIMITS.replyBytes)
          badRequest('the answer is too large; ask for fewer layers or a smaller page');
        return result;
      } catch (error) {
        if (error instanceof Refused) return error.answer;
        if (error instanceof StudioFileError)
          return { ok: false, code: CODES[error.code], message: clip(error.message, 400) };
        // A design this version cannot draw or a hostile value must not end the caller.
        return {
          ok: false,
          code: 'DOC_REJECTED',
          message: clip(String(brief((error as Error).message)), 400),
        };
      }
    },
  };
}
