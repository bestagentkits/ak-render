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
import { lockChanges, lockViolations } from '../../design/commands/locks.js';
import type { Command } from '../../design/commands/types.js';
import { parseDesign } from '../../design/parse.js';
import { designHash, serializeDesign } from '../../design/serialize.js';
import { parentIndex } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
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
import {
  badRequest,
  bounded,
  brief,
  type CanvasAnswer,
  clip,
  page,
  Refused,
  refuse,
} from './answers.js';
import { auditDesign, introduced } from './audit.js';
import { copyBase } from './copy-locks.js';
import { checkCovers, lockedIn } from './covering.js';
import { type DiffEntry, diffPage, entriesOf } from './diff.js';
import { exportDesign } from './export-file.js';
import {
  checkCommands,
  endGrant,
  type Grant,
  grantFor,
  grantsFor,
  type Rejection,
} from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { checkReplaced, checkShifts, sceneOf } from './net-effect.js';
import { overridable } from './overrides.js';
import { fullNodes, layerIds, nodeNamed, outline } from './query.js';
import { type AgentState, createAgentState, keyId } from './state.js';
import { type VariantMarks, variantCommands } from './variants.js';
import { type Mark, marksOf, stillWritten } from './written.js';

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
  /** Set when the service wrote the commands for variants. */
  variants?: VariantMarks;
  /** All the change list; a reply carries it a page at a time. */
  entries: DiffEntry[];
  /**
   * Layers outside the grant that a granted component or token newly hides, and
   * locked layers inside it that the change newly covers.
   */
  hidden?: string[];
  /** What the write gives, to tell later whether it is still in the file. */
  marks: Mark[];
  /** Set before the file is written, so that a lost answer can be told. */
  started?: boolean;
  answer?: Record<string, unknown>;
}

interface Loaded {
  path: string;
  document: DesignDocument;
  revision: string;
}

export const FILE_CODES = {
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

// Normal previews, task branches and their inverses use exactly the same checks.
function editChecks() {
  const shownIn = ({ mode: _, ...document }: DesignDocument, mode: string | undefined) =>
    mode === undefined ? document : { ...document, mode };

  /** Every way a design can be shown, but for the way it is shown now. */
  function otherModes(before: DesignDocument, after: DesignDocument) {
    const modes = new Set<string | undefined>([undefined]);
    for (const document of [before, after])
      for (const token of Object.values(document.tokens ?? {}))
        for (const mode of Object.keys(token.modes ?? {})) modes.add(mode);
    modes.delete(before.mode);
    if (modes.size > CANVAS_AGENT_LIMITS.modes)
      refuse('DOC_REJECTED', `a design may have ${CANVAS_AGENT_LIMITS.modes} token modes here`);
    return modes;
  }

  /**
   * The design commands judge locks as the design is shown. A token holds a
   * value for each mode, and a locked layer keeps its look in all of them.
   */
  function locksInOtherModes(before: DesignDocument, after: DesignDocument) {
    if (before.tokens === after.tokens) return [];
    for (const mode of otherModes(before, after)) {
      const found = lockViolations(shownIn(before, mode), shownIn(after, mode));
      if (found.length > 0) return found;
    }
    return [];
  }

  /**
   * Run the commands through the design commands, with locks judged against
   * the file as it was and each copy as made. No lock of an existing layer may
   * change or go.
   */
  function run(current: DesignDocument, commands: Command[], placing: ReadonlySet<number>) {
    const { base, watch } = copyBase(current, placing);
    const applied = runCommands(current, commands, { allowLockChanges: true }, base, watch);
    const lost = applied.ok
      ? lockChanges(current, applied.document).filter((id) => Object.hasOwn(current.nodes, id))
      : [];
    const violations =
      lost.length > 0
        ? lost.map((nodeId) => ({ nodeId, aspect: undefined }))
        : !applied.ok && applied.code === 'LOCKED'
          ? (applied.locked ?? [])
          : applied.ok
            ? locksInOtherModes(base, applied.document)
            : [];
    if (violations.length > 0 || (!applied.ok && applied.code === 'LOCKED'))
      refuse(
        'DOC_FORBIDDEN',
        'a lock protects what this changes; nothing was written. Leave that aspect as it is, or ask the person to unlock the layer',
        {
          rejected: violations.slice(0, CANVAS_AGENT_LIMITS.rejections).map((v) => ({
            objectId: clip(v.nodeId),
            reason: 'locked',
            ...(v.aspect ? { aspect: v.aspect } : {}),
          })),
        },
      );
    if (!applied.ok)
      return refuse('DOC_REJECTED', clip(applied.message, 400), {
        rejected: [
          { ...(applied.index === undefined ? {} : { op: applied.index }), reason: 'invalid' },
        ],
      });
    return applied;
  }

  const refuseIf = (rejected: Rejection[], message: string) => {
    if (rejected.length > 0) refuse('DOC_FORBIDDEN', message, { rejected });
  };

  /**
   * Grants do not combine and none can be added to, so a layer to be covered
   * takes a new grant of all that this one holds and that layer. A layer of a
   * component is held by naming the component as shared. The command is printed
   * only while `canvas grant` would take it and it is short enough to read.
   */
  function coversRefusal(
    current: DesignDocument,
    grant: Grant,
    under: readonly string[],
    locked: (id: string) => boolean,
  ): string {
    const exists = (id: string) => Object.hasOwn(current.nodes, id);
    const parents = parentIndex(current);
    const ids = new Set(grant.objectIds.filter(exists));
    const shared = new Set(
      grant.sharedDefinitions.filter((entry) =>
        entry.startsWith('token:')
          ? Object.hasOwn(current.tokens ?? {}, entry.slice(6))
          : current.nodes[entry]?.type === 'component',
      ),
    );
    for (const id of under) {
      let component = false;
      for (let at: string | null = id; at !== null; at = parents.get(at) ?? null)
        if (current.nodes[at]?.type === 'component') {
          shared.add(at);
          component = true;
        }
      if (!component) ids.add(id);
    }
    const command = [
      'ak-render canvas grant <file>',
      ...(ids.size ? [`--ids ${[...ids].sort().join(',')}`] : []),
      `--allow ${grant.classes.join(',')}`,
      ...(shared.size ? [`--shared ${[...shared].sort().join(',')}`] : []),
      ...(grant.expiresRevision === undefined ? [] : ['--once']),
    ].join(' ');
    const lock = under.some(locked) ? '; a lock still protects its own fields' : '';
    if (
      ids.size + shared.size <= CANVAS_AGENT_LIMITS.grantEntries &&
      Buffer.byteLength(command) <= CANVAS_AGENT_LIMITS.grantCommandBytes
    )
      return `this change would cover layers outside the grant; nothing was written. Where it can lie clear of them, move or resize what you add or change. Where it lies on one already, as on a background, ask the person to run: ${command} and use the id of that grant${lock}`;
    const few = [...under]
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .slice(0, 5)
      .map((id) => clip(id))
      .join(', ');
    return `this change would cover ${under.length} layers outside the grant, such as ${few}; nothing was written. That is more than one grant command here can name. Move or resize what you add or change so that it lies clear of them, or ask the person for a new grant that names a frame or group holding them together with the layers already granted${lock}`;
  }

  /** Everything a change must pass, against the file as it is now. */
  function judge(
    current: DesignDocument,
    commands: Command[],
    grant: Grant,
    variants: VariantMarks | undefined,
  ) {
    const placing = new Set(variants?.placing);
    const judged = checkCommands(current, commands, grant, placing);
    refuseIf(
      judged.rejected,
      'the grant does not cover this change; nothing was written. Change only what it covers, or ask the person to run: ak-render canvas grant <file> --ids <layer,...> [--allow content,style,geometry] [--shared <component|token:name>]',
    );
    const applied = run(current, commands, placing);
    const next = applied.document;
    refuseIf(
      checkReplaced(current, next, grant, judged.made),
      'a layer made again under its old id changes more than the grant allows; nothing was written. Edit it with set, or ask the person to run: ak-render canvas grant <file> --ids <layer,...> --allow content,style,geometry',
    );
    const scenes = { was: sceneOf(current), now: sceneOf(next) };
    const shifts = checkShifts(current, next, applied.changes, grant, scenes);
    refuseIf(
      shifts.rejected,
      'this change reaches layers outside the grant; nothing was written. Keep their size and place as they are, or ask the person to grant them too',
    );
    // A token may paint in one mode what it leaves clear in another.
    const copied = new Set(Object.keys(variants?.made ?? {}));
    const covering = (was: typeof scenes.was, now: typeof scenes.now) =>
      checkCovers(current, grant, judged, { was, now }, copied);
    const first = covering(scenes.was, scenes.now);
    let covered = first.rejected;
    let under = first.covered;
    let unchecked = first.unchecked;
    const hidden = new Set(first.hidden);
    // Locked layers that the grant holds and this change covers.
    const named = new Set(first.named);
    for (const mode of otherModes(current, next)) {
      if (covered.length > 0 || unchecked !== undefined) break;
      const found = covering(sceneOf(shownIn(current, mode)), sceneOf(shownIn(next, mode)));
      covered = found.rejected;
      under = found.covered;
      unchecked = found.unchecked;
      for (const key of found.hidden) hidden.add(key);
      for (const key of found.named ?? []) named.add(key);
    }
    if (unchecked !== undefined)
      refuse(
        'DOC_REJECTED',
        'this change is too large to check for covering; nothing was written. Make it in smaller changes, with less paint laid over one another',
        {
          rejected: [
            {
              objectId: clip(unchecked),
              reason: 'too-large',
              message: 'more paint lies over this layer than can be added up',
            },
          ],
        },
      );
    const locked = lockedIn(current);
    refuseIf(covered, coversRefusal(current, grant, under ?? [], locked));
    refuseIf(
      [...hidden]
        .filter(locked)
        .slice(0, CANVAS_AGENT_LIMITS.rejections)
        .map((key) => ({
          objectId: clip(key),
          reason: 'locked' as const,
          message: 'a granted component or token would newly hide this locked layer',
        })),
      'a lock protects what this would hide; nothing was written. Keep the component or token from reaching over it, or ask the person to unlock the layer',
    );
    return {
      next,
      changes: applied.changes,
      also: shifts.also,
      hidden: [...new Set([...hidden, ...named])]
        .slice(0, CANVAS_AGENT_LIMITS.rejections)
        .map((key) => clip(key)),
      scenes,
    };
  }

  /** `judge`, with refusals of variants in the terms the agent sent. */
  function evaluate(
    current: DesignDocument,
    commands: Command[],
    grant: Grant,
    variants: VariantMarks | undefined,
  ) {
    try {
      return judge(current, commands, grant, variants);
    } catch (error) {
      const rejected = error instanceof Refused ? error.answer.rejected : undefined;
      if (!variants || !Array.isArray(rejected)) throw error;
      // The copy of a layer is named by its source, with the variant's number.
      const sources = new Map(
        checkCommands(current, commands, grant, new Set(variants.placing)).sources,
      );
      const named = (rejected as Rejection[]).map(({ op, objectId, ...rest }) => {
        const [owner = '', ...inside] = (objectId ?? '').split('/');
        const number = op === undefined ? variants.made[owner] : variants.numbers[op];
        return {
          ...(number === undefined ? {} : { variant: number }),
          ...(objectId === undefined
            ? {}
            : { objectId: [sources.get(owner) ?? owner, ...inside].join('/') }),
          ...rest,
        };
      });
      throw new Refused({ ...(error as Refused).answer, rejected: named });
    }
  }

  return evaluate;
}

export const evaluateAgentEdit = editChecks();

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

  function propose(
    loaded: Loaded,
    args: Record<string, unknown>,
    commands: unknown,
    variants?: VariantMarks,
  ): Record<string, unknown> {
    atRevision(loaded, args);
    if (!Array.isArray(commands) || commands.length === 0)
      badRequest('ops is a list of design commands, such as {"type":"set","id","props"}');
    const list = commands as Command[];
    if (!variants && list.length > CANVAS_AGENT_LIMITS.ops)
      badRequest(`send at most ${CANVAS_AGENT_LIMITS.ops} ops at once`);
    if (list.some((op) => typeof op !== 'object' || op === null || Array.isArray(op)))
      badRequest('each op is a design command object');
    const grant = grantFor(state, loaded.path, loaded.document, args.grantId);
    const { next, changes, also, hidden, scenes } = evaluateAgentEdit(
      loaded.document,
      list,
      grant,
      variants,
    );
    const entries = entriesOf(changes);
    const id = `p-${keyId(
      canonicalStringify([
        loaded.path,
        loaded.revision,
        grant.id,
        variants !== undefined,
        list,
      ] as unknown as JsonValue),
    )}`;
    // A fresh record: whatever an earlier preview of the same change led to is over.
    state.set('proposals', id, {
      id,
      file: loaded.path,
      grantId: grant.id,
      baseRevision: loaded.revision,
      nextRevision: designHash(next),
      commands: list,
      ...(variants ? { variants } : {}),
      entries,
      marks: marksOf(changes),
      ...(hidden.length > 0 ? { hidden } : {}),
    } satisfies Proposal);
    const found = introduced(
      auditDesign(loaded.document, undefined, scenes.was),
      auditDesign(next, undefined, scenes.now),
    );
    return {
      proposalId: id,
      baseRevision: loaded.revision,
      grantId: grant.id,
      // Room is left for the rest of the reply.
      diff: diffPage(entries, {
        file: args.file,
        proposalId: id,
        limit: undefined,
        room: CANVAS_AGENT_LIMITS.replyBytes / 2,
      }),
      ...(also.length > 0 ? { alsoChanges: also } : {}),
      ...(hidden.length > 0 ? { hidden } : {}),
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

  interface Kept {
    answer: Record<string, unknown>;
    marks?: Mark[];
    /** The design that was written, so that no other one is said to hold it. */
    documentId?: string;
  }

  /** What an idempotency key already answered, or how to remember it. */
  function keyed(loaded: string, args: Record<string, unknown>, what: unknown) {
    const key = args.idempotencyKey;
    if (key === undefined) return { held: undefined, keep: () => {} };
    if (typeof key !== 'string' || key === '' || key.length > CANVAS_AGENT_LIMITS.keyChars)
      badRequest(`idempotencyKey is 1 to ${CANVAS_AGENT_LIMITS.keyChars} characters`);
    const id = keyId(canonicalStringify([loaded, key as string]));
    const fingerprint = keyId(canonicalStringify(what as JsonValue));
    const record = state.get<Kept & { fingerprint: string }>('keys', id);
    if (record && record.fingerprint !== fingerprint)
      badRequest('this idempotencyKey was already used for a different request');
    return {
      held: record as Kept | undefined,
      keep: (kept: Kept) => state.set('keys', id, { fingerprint, ...kept }),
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
    // An answer is given again only while its write is in the file: a retry
    // with the same key may find other edits on top, but never an undone write.
    const held = once.held;
    if (
      held &&
      (held.answer.revision === loaded.revision ||
        (held.documentId === loaded.document.id && stillWritten(loaded.document, held.marks ?? [])))
    )
      return replay(held.answer);
    if (proposal.answer && proposal.answer.revision === loaded.revision)
      return replay(proposal.answer);
    const changes = proposal.nextRevision !== proposal.baseRevision;
    const answer = {
      proposalId: proposal.id,
      revision: proposal.nextRevision,
      changed: proposal.entries.length,
      ...(changes ? {} : { unchanged: true }),
      ...(proposal.hidden ? { hidden: proposal.hidden } : {}),
    };
    const record = () => {
      state.set('proposals', proposal.id, { ...proposal, started: true, answer });
      once.keep({ answer, marks: proposal.marks, documentId: loaded.document.id });
    };
    // The file already holds the result of a write whose answer was lost.
    if (proposal.started && changes && loaded.revision === proposal.nextRevision) {
      record();
      return replay(answer);
    }
    atRevision(loaded, args);
    const check = (current: DesignDocument) => {
      const grant = grantFor(state, loaded.path, current, proposal.grantId);
      const { next } = evaluateAgentEdit(current, proposal.commands, grant, proposal.variants);
      if (designHash(next) !== proposal.nextRevision)
        refuse('DOC_CONFLICT', 'the change no longer gives what was previewed; preview it again', {
          head: loaded.revision,
        });
      return { next, grant };
    };
    if (args.dryRun === true) {
      check(loaded.document);
      return { ...answer, dryRun: true };
    }
    if (args.confirm !== true)
      refuse(
        'DOC_FORBIDDEN',
        'apply writes the file and needs confirm: true (--yes on the command line)',
        { next: { action: 'diff', file: args.file, proposalId: proposal.id } },
      );
    // A one-time grant is spent before the write, and given back if none happens.
    let spent: Grant | undefined;
    const giveBack = () => {
      if (!spent) return;
      state.set('grants', spent.id, spent);
      state.set('proposals', proposal.id, proposal);
    };
    let outcome: ReturnType<typeof saveDesignFile>;
    try {
      outcome = saveDesignFile(io, {
        path: loaded.path,
        baseRevision: proposal.baseRevision,
        parse: parsed,
        next: (current) => {
          const { next, grant } = check(current);
          if (changes) {
            state.set('proposals', proposal.id, { ...proposal, started: true });
            if (grant.expiresRevision !== undefined) {
              spent = grant;
              endGrant(state, grant);
            }
          }
          return next;
        },
      });
    } catch (error) {
      giveBack();
      throw error;
    }
    if ('conflict' in outcome) {
      giveBack();
      refuse('DOC_CONFLICT', 'the file changed while applying; nothing was written', {
        head: outcome.conflict.head,
      });
    }
    record();
    return answer;
  }

  /** The answer of an earlier create whose file is still there. */
  function made(args: Record<string, unknown>, held: Kept['answer']) {
    let loaded: Loaded;
    try {
      loaded = load(args.file);
    } catch (error) {
      if (error instanceof StudioFileError && error.code === 'NOT_FOUND') return undefined;
      throw error;
    }
    if (loaded.document.id !== held.id)
      refuse('DOC_CONFLICT', 'another design has this name now; nothing was written', {
        head: loaded.revision,
      });
    return {
      ...held,
      replay: true,
      ...(held.revision === loaded.revision ? {} : { head: loaded.revision }),
    };
  }

  function create(args: Record<string, unknown>): Record<string, unknown> {
    const path = confine(root, args.file);
    const once = keyed(path, args, ['create', args.name, args.width, args.height, args.ops ?? []]);
    const earlier = once.held && made(args, once.held.answer);
    if (earlier) return earlier;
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
      // As in the Studio, so that the editor shows the board as export draws it.
      clip: true,
      fills: [{ kind: 'solid' as const, color: '#ffffff' }],
      children: [],
    };
    const built = applyCommands(
      empty,
      [{ type: 'insert', parent: null, nodes: [board] }, ...(ops as Command[])],
      { allowLockChanges: false },
    );
    if (!built.ok) return refuse('DOC_REJECTED', clip(built.message, 400));
    const answer = {
      file: args.file,
      revision: designHash(built.document),
      id: built.document.id,
      artboard: 'artboard',
    };
    if (args.dryRun === true) return { ...answer, dryRun: true };
    try {
      io.create(path, serializeDesign(built.document));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        refuse('DOC_CONFLICT', 'a file with that name is already there; nothing was written');
      refuse('DOC_REJECTED', `the file was not written: ${(error as NodeJS.ErrnoException).code}`);
    }
    once.keep({ answer });
    return answer;
  }

  /** The granted layers, and as many of them in full as fit in the reply. */
  function selection(args: Record<string, unknown>): Record<string, unknown> {
    const loaded = load(args.file);
    const head = { file: args.file, revision: loaded.revision };
    if (grantsFor(state, loaded.path, loaded.document).length === 0)
      return { ...head, selection: null };
    const grant = grantFor(state, loaded.path, loaded.document, args.grantId);
    const present = grant.objectIds.filter((id) => Object.hasOwn(loaded.document.nodes, id));
    // The ids are given twice at most: in the selection and as omitted.
    let room =
      CANVAS_AGENT_LIMITS.replyBytes - 4096 - 2 * Buffer.byteLength(JSON.stringify(present));
    room -= Buffer.byteLength(JSON.stringify(grant.sharedDefinitions));
    const nodes: DesignNode[] = [];
    const omitted: string[] = [];
    for (const id of present) {
      const node = loaded.document.nodes[id] as DesignNode;
      const size = Buffer.byteLength(JSON.stringify(node)) + 1;
      if (nodes.length < CANVAS_AGENT_LIMITS.fullNodes && size <= room) {
        nodes.push(node);
        room -= size;
      } else omitted.push(id);
    }
    return {
      ...head,
      selection: {
        grantId: grant.id,
        objectIds: present,
        total: present.length,
        classes: grant.classes,
        sharedDefinitions: grant.sharedDefinitions,
      },
      nodes,
      ...(omitted.length > 0
        ? {
            omitted,
            next: {
              action: 'inspect',
              file: args.file,
              ids: omitted.slice(0, CANVAS_AGENT_LIMITS.fullNodes),
            },
          }
        : {}),
    };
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
        if (args.action === 'inspect' && args.ids !== undefined) {
          const nodes = fullNodes(loaded.document, args.ids);
          return { ...head, nodes, ...overridable(loaded.document, nodes, args.file) };
        }
        const found = outline(loaded.document, {
          under: args.under,
          ...(args.action === 'query'
            ? { type: args.type, name: args.name, text: args.text, token: args.token }
            : {}),
        });
        const { items, ...rest } = page(found, args.cursor, args.limit);
        return { ...head, layers: items, ...rest };
      }
      case 'selection':
        return selection(args);
      case 'preview':
        return propose(load(args.file), args, args.ops);
      case 'variants': {
        const loaded = load(args.file);
        atRevision(loaded, args);
        const plan = variantCommands(loaded.document, args.objectId, args.variants);
        return {
          ...propose(loaded, args, plan.commands, plan.marks),
          variants: plan.copies,
        };
      }
      case 'apply':
        // One apply of a file at a time: of two over one revision, the later
        // must see what the earlier wrote and not write over it.
        return state
          .exclusive(confine(root, args.file), () => apply(args))
          .catch((error: unknown) => {
            if ((error as { code?: unknown }).code !== 'LOCKED') throw error;
            return refuse('DOC_CONFLICT', 'another apply is writing this file; try again');
          });
      case 'diff': {
        const loaded = load(args.file);
        const proposal = proposalFor(loaded, args.proposalId);
        return {
          proposalId: proposal.id,
          baseRevision: proposal.baseRevision,
          applied:
            proposal.answer !== undefined &&
            (proposal.answer.revision === loaded.revision ||
              stillWritten(loaded.document, proposal.marks)),
          diff: diffPage(proposal.entries, {
            file: args.file,
            proposalId: proposal.id,
            cursor: args.cursor,
            limit: args.limit,
          }),
        };
      }
      case 'audit': {
        const loaded = load(args.file);
        const named = args.ids ?? (args.under === undefined ? undefined : [args.under]);
        if (named !== undefined && (!Array.isArray(named) || named.length === 0))
          badRequest('ids is a list of layer ids');
        // Each named layer is audited with all it holds.
        const within =
          named === undefined
            ? undefined
            : new Set(
                (named as unknown[]).flatMap((id) =>
                  layerIds(loaded.document, nodeNamed(loaded.document, id).id),
                ),
              );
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
        if (error instanceof Refused) return bounded(error.answer);
        if (error instanceof StudioFileError)
          return { ok: false, code: FILE_CODES[error.code], message: clip(error.message, 400) };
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
