/**
 * The agent commands on the command line, with the arguments and answers of the
 * MCP `canvas` tool; and the grants, which only a command line makes.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { parseDesign } from '../../design/parse.js';
import { Refused } from '../agent/answers.js';
import { createGrant, grantRecords, grantsFor } from '../agent/grants.js';
import { CANVAS_AGENT_LIMITS } from '../agent/limits.js';
import { type CanvasAction, createCanvasService, FILE_CODES } from '../agent/service.js';
import { createAgentState } from '../agent/state.js';
import { runTask } from '../agent/tasks.js';
import { confine, readDesignFile, StudioFileError } from '../studio/studio-files.js';
import type { CanvasCliFlags, CanvasCliIo, CanvasCommand } from './index.js';

/** Flags that take a value, and the argument each one sets. */
const VALUES: Record<string, string> = {
  '--args': 'args',
  '--args-file': 'argsFile',
  '--ids': 'ids',
  '--allow': 'allow',
  '--shared': 'shared',
  '--grant': 'grantId',
  '--proposal': 'proposalId',
  '--revision': 'baseRevision',
  '--under': 'under',
  '--agent': 'agent',
  '--task': 'task',
  '--review': 'review',
};
const SWITCHES: Record<string, string> = { '--once': 'once', '--yes': 'confirm' };

/** What one verb reads; it is refused any other flag, not left to drop it. */
interface Takes {
  /** Of its own flags: those that take a value, and switches. */
  own: readonly string[];
  /** Of the flags of the whole command line. */
  line: readonly string[];
}

const ARGS = ['--args', '--args-file'];
const TAKES: Record<string, Takes> = {
  grant: { own: ['--ids', '--allow', '--shared', '--once', '--agent', '--task'], line: ['dryRun'] },
  grants: { own: [], line: [] },
  revoke: { own: ['--grant'], line: ['dryRun'] },
  list: { own: ARGS, line: ['limit'] },
  create: { own: ARGS, line: ['dryRun', 'idempotencyKey'] },
  inspect: { own: [...ARGS, '--ids', '--under'], line: ['limit'] },
  selection: { own: [...ARGS, '--grant'], line: [] },
  query: { own: [...ARGS, '--under'], line: ['limit'] },
  preview: { own: [...ARGS, '--grant', '--revision'], line: [] },
  variants: { own: [...ARGS, '--grant', '--revision'], line: [] },
  apply: {
    own: [...ARGS, '--proposal', '--revision', '--yes'],
    line: ['dryRun', 'idempotencyKey'],
  },
  diff: { own: [...ARGS, '--proposal'], line: ['limit'] },
  audit: { own: [...ARGS, '--ids', '--under'], line: ['limit'] },
};

/** Refuse a flag of the whole command line that this verb would drop. */
function refuseIgnored(flags: CanvasCliFlags, honoured: readonly string[]): void {
  for (const [key, value] of Object.entries(flags)) {
    // Output is JSON anyway, profiling is done around the command (`profiler` is its recorder), `given` only
    // records what was typed, and theme discovery is on unless switched off.
    if (['json', 'profile', 'profiler', 'given', ...honoured].includes(key) || value === undefined)
      continue;
    if (value === (key === 'themeDiscovery')) continue;
    const flag =
      key === 'themeDiscovery'
        ? '--no-theme-discovery'
        : `--${key.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}`;
    throw new Usage(`${flag} does nothing for this command; leave it out`);
  }
}

class Usage extends Error {}

function read(args: readonly string[], takes: Takes) {
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  const positional: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    const value = Object.hasOwn(VALUES, arg) ? VALUES[arg] : undefined;
    const flag = Object.hasOwn(SWITCHES, arg) ? SWITCHES[arg] : undefined;
    if ((value !== undefined || flag !== undefined) && !takes.own.includes(arg))
      throw new Usage(`${arg} does nothing for this command; leave it out`);
    if (value !== undefined) {
      const next = args[at + 1];
      if (next === undefined) throw new Usage(`${arg} requires a value`);
      if (Object.hasOwn(values, value)) throw new Usage(`give ${arg} only once`);
      values[value] = next;
      at += 1;
    } else if (flag !== undefined) switches.add(flag);
    else if (arg.startsWith('-')) throw new Usage(`unknown option ${arg}`);
    else positional.push(arg);
  }
  if (values.args !== undefined && values.argsFile !== undefined)
    throw new Usage('give --args or --args-file, not both');
  return { values, switches, positional };
}

const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

function jsonArguments(values: Record<string, string>): Record<string, unknown> {
  let source = values.args;
  if (values.argsFile !== undefined) {
    try {
      // UTF-8 takes at most four bytes for a character.
      if (statSync(values.argsFile).size > CANVAS_AGENT_LIMITS.argumentChars * 4)
        throw new Usage('--args-file is too large');
      source = readFileSync(values.argsFile, 'utf8').replace(/^\uFEFF/u, '');
    } catch (error) {
      if (error instanceof Usage) throw error;
      throw new Usage(`--args-file cannot be read: ${(error as NodeJS.ErrnoException).code}`);
    }
  }
  if (source === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(source);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    // Reported below.
  }
  throw new Usage('--args is a JSON object');
}

/** The folder and the file name in it, as the service takes them. */
function place(path: string) {
  const full = resolve(process.cwd(), path);
  return { root: dirname(full), file: basename(full) };
}

const print = (io: CanvasCliIo, answer: { ok: boolean; [key: string]: unknown }) => {
  io.stdout(`${JSON.stringify(answer)}\n`);
  return answer.ok ? 0 : 1;
};

/** Run `body`, turning what it throws into the same answer shape. */
function guarded(
  usage: string,
  io: CanvasCliIo,
  body: () => number | Promise<number>,
): number | Promise<number> {
  const failed = (error: unknown): number => {
    if (error instanceof Usage) {
      io.stderr(`ak-render: ${error.message}\n  ${usage}\n`);
      return 2;
    }
    if (error instanceof Refused) return print(io, error.answer);
    if (error instanceof StudioFileError)
      return print(io, { ok: false, code: FILE_CODES[error.code], message: error.message });
    if ((error as NodeJS.ErrnoException).code === 'LOCKED')
      return print(io, {
        ok: false,
        code: 'DOC_CONFLICT',
        message: 'another operation is using this file; try again',
      });
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return print(io, {
        ok: false,
        code: 'DOC_NOT_FOUND',
        message: 'there is no such folder or file; check the path',
      });
    throw error;
  };
  try {
    const outcome = body();
    return typeof outcome === 'number' ? outcome : outcome.catch(failed);
  } catch (error) {
    return failed(error);
  }
}

function action(name: CanvasAction, usage: string, summary: string): CanvasCommand {
  const takes = TAKES[name] as Takes;
  return {
    usage,
    summary,
    run: (args: string[], io: CanvasCliIo, flags: CanvasCliFlags) =>
      guarded(usage, io, async () => {
        refuseIgnored(flags, takes.line);
        const { values, switches, positional } = read(args, takes);
        const layers = values.ids !== undefined && name === 'inspect';
        if (layers && (values.under !== undefined || flags.limit !== undefined))
          throw new Usage('--ids names the layers to read; leave --under and --limit out');
        const [path, ...extra] = positional;
        if (path === undefined || extra.length > 0)
          throw new Usage(name === 'list' ? 'name one folder' : 'name one design file');
        const { root, file } =
          name === 'list' ? { root: resolve(process.cwd(), path), file: undefined } : place(path);
        const service = createCanvasService({ root, home: homedir() });
        const { ids } = values;
        return print(
          io,
          await service.run({
            ...jsonArguments(values),
            ...(ids === undefined ? {} : { ids: list(ids) }),
            ...(values.grantId === undefined ? {} : { grantId: values.grantId }),
            ...(values.proposalId === undefined ? {} : { proposalId: values.proposalId }),
            ...(values.baseRevision === undefined ? {} : { baseRevision: values.baseRevision }),
            ...(values.under === undefined ? {} : { under: values.under }),
            ...(switches.has('confirm') ? { confirm: true } : {}),
            ...(flags.limit === undefined ? {} : { limit: Number(flags.limit) }),
            ...(flags.dryRun ? { dryRun: true } : {}),
            ...(flags.idempotencyKey === undefined ? {} : { idempotencyKey: flags.idempotencyKey }),
            action: name,
            ...(file === undefined ? {} : { file }),
          }),
        );
      }),
  };
}

function load(path: string) {
  const { root, file } = place(path);
  const full = confine(realpathSync(root), file);
  const parsed = parseDesign(readDesignFile(full));
  if (!parsed.ok) throw new StudioFileError('IO', 'the file is not a valid design');
  return { full, document: parsed.document };
}

/** What the usage lines of the agent verbs leave out. */
export const AGENT_NOTES = [
  'Agent actions from list to audit and task propose take --args \'<json>\' or --args-file <file>; selection, preview and variants take --grant <grantId>; create and apply take --idempotency-key <key> and --dry-run; lists take "cursor" and "limit". A flag that a verb does not read is refused.',
  'ops: {"type":"set","id","props"}, {"type":"insert","parent","nodes","index"}, {"type":"delete","id"}, {"type":"move","id","parent","index"}, {"type":"duplicate","id","parent","index"}, {"type":"setToken","name","token"}. create takes insert ops under the parent "artboard".',
  'A layer inside a component instance is changed on the instance: {"type":"set","id":"<instance>","props":{"overrides":{"<inner id>":{...}}}}. inspect of the instance lists what can be overridden.',
  'variants: [{"edits":[{"id":"<layer of objectId>","props":{...}}]}], up to 8.',
].join('\n  ');

const GRANT_USAGE = [
  'ak-render canvas grant <file.akdesign> [--ids <layer,...>] [--shared <component|token:name,...>] [--allow content,style,geometry] [--once] [--dry-run] (name --ids, --shared or both)',
  'ak-render canvas grant <file.akdesign> --ids <artboard> --agent <name> --task <name> [--allow content,style,geometry] [--dry-run]',
].join('\n  ');
const GRANTS_USAGE = 'ak-render canvas grants <file.akdesign>';
const REVOKE_USAGE = 'ak-render canvas revoke <file.akdesign> --grant <grantId>';

const TASK_USAGE = [
  `ak-render canvas task propose <file.akdesign> --grant <id> --agent <name> --task <name> --revision <base> --args '{"ops":[...]}'`,
  'ak-render canvas task status|review <file.akdesign> --grant <id>',
  'ak-render canvas task cancel <file.akdesign> --grant <id> --yes',
  'ak-render canvas task merge <file.akdesign> --grant <id> --review <digest> --yes',
  'ak-render canvas task rollback <file.akdesign> --grant <id> --revision <merged> --yes',
  'Task proposals accept --args or --args-file with set ops only. Inspect the full review before approving.',
].join('\n  ');
const TASK_FLAGS: Record<string, string[]> = {
  propose: ['--agent', '--task', '--revision', ...ARGS],
  status: [],
  review: [],
  cancel: ['--yes'],
  merge: ['--review', '--yes'],
  rollback: ['--revision', '--yes'],
};

export const AGENT_COMMANDS: Record<string, CanvasCommand> = {
  grant: {
    usage: GRANT_USAGE,
    summary: 'Let an agent edit named layers of a design. A person runs this.',
    run: (args, io, flags) =>
      guarded(GRANT_USAGE, io, () => {
        const takes = TAKES.grant as Takes;
        refuseIgnored(flags, takes.line);
        const { values, switches, positional } = read(args, takes);
        const [path, ...extra] = positional;
        if (path === undefined || extra.length > 0) throw new Usage('name one design file');
        const { full, document } = load(path);
        const state = createAgentState(homedir());
        const dry = flags.dryRun === true;
        const grant = createGrant(
          // A dry run checks the request and keeps nothing.
          dry ? { ...state, set: () => {} } : state,
          {
            file: full,
            document,
            objectIds: list(values.ids),
            classes: list(values.allow),
            sharedDefinitions: list(values.shared),
            once: switches.has('once'),
            ...(values.agent === undefined ? {} : { agent: values.agent }),
            ...(values.task === undefined ? {} : { task: values.task }),
          },
        );
        const { file: _, work: _work, ...shown } = grant;
        return print(io, { ok: true, grant: shown, ...(dry ? { dryRun: true } : {}) });
      }),
  },
  grants: {
    usage: GRANTS_USAGE,
    summary: 'List what is granted for a design.',
    run: (args, io, flags) =>
      guarded(GRANTS_USAGE, io, () => {
        const takes = TAKES.grants as Takes;
        refuseIgnored(flags, takes.line);
        const [path, ...extra] = read(args, takes).positional;
        if (path === undefined || extra.length > 0) throw new Usage('name one design file');
        const { full, document } = load(path);
        const state = createAgentState(homedir());
        const held = [
          ...grantsFor(state, full, document),
          ...grantRecords(state, full, 'tasks').filter((grant) => grant.documentId === document.id),
        ];
        return print(io, {
          ok: true,
          grants: held.map(({ file: _, work: _work, ...grant }) => grant),
        });
      }),
  },
  revoke: {
    usage: REVOKE_USAGE,
    summary: 'End a grant.',
    run: (args, io, flags) =>
      guarded(REVOKE_USAGE, io, async () => {
        const takes = TAKES.revoke as Takes;
        refuseIgnored(flags, takes.line);
        const { values, positional } = read(args, takes);
        const [path, ...extra] = positional;
        if (path === undefined || extra.length > 0 || values.grantId === undefined)
          throw new Usage('name one design file and --grant <grantId>');
        const { full } = load(path);
        const state = createAgentState(homedir());
        const grantId = values.grantId;
        return state.exclusive(full, () => {
          // Ended grants too: a person may always clear one away.
          const kind = (['grants', 'tasks'] as const).find(
            (key) => state.get<{ file: string }>(key, grantId)?.file === full,
          );
          const held = kind !== undefined;
          if (kind && flags.dryRun !== true) state.delete(kind, grantId);
          return print(io, { ok: true, revoked: held, ...(flags.dryRun ? { dryRun: true } : {}) });
        });
      }),
  },
  task: {
    usage: TASK_USAGE,
    summary: 'Stage an isolated artboard edit, inspect the changes and approve or cancel locally.',
    run: ([verb, ...args], io, flags) =>
      guarded(TASK_USAGE, io, async () => {
        refuseIgnored(flags, []);
        if (!verb || !Object.hasOwn(TASK_FLAGS, verb)) throw new Usage('name a task command');
        const { values, positional, switches } = read(args, {
          own: ['--grant', ...(TASK_FLAGS[verb] ?? [])],
          line: [],
        });
        const [path, ...extra] = positional;
        if (!path || extra.length || !values.grantId)
          throw new Usage('name one design file and --grant <grantId>');
        const { root, file } = place(path);
        const full = confine(realpathSync(root), file);
        return print(
          io,
          await runTask(createAgentState(homedir()), full, {
            action: verb,
            grantId: values.grantId,
            values,
            confirm: switches.has('confirm'),
            args: jsonArguments(values),
          }),
        );
      }),
  },
  list: action('list', 'ak-render canvas list <folder>', 'List the design files of a folder.'),
  create: action(
    'create',
    `ak-render canvas create <file.akdesign> [--args '{"name","width","height","ops"}'] [--dry-run]`,
    'Make a new design with one artboard.',
  ),
  inspect: action(
    'inspect',
    'ak-render canvas inspect <file.akdesign> [--ids <layer,...>] [--under <layer>] [--args <json>]',
    'Read an outline of a design, or named layers in full.',
  ),
  selection: action(
    'selection',
    'ak-render canvas selection <file.akdesign> [--grant <grantId>]',
    'Read the layers a person granted.',
  ),
  query: action(
    'query',
    `ak-render canvas query <file.akdesign> --args '{"type","name","text","token","under"}'`,
    'Find layers by type, name, text or token.',
  ),
  preview: action(
    'preview',
    `ak-render canvas preview <file.akdesign> --revision <r> --args '{"ops":[...]}' [--grant <grantId>]`,
    'Check a change against the grant and show it, without writing.',
  ),
  variants: action(
    'variants',
    `ak-render canvas variants <file.akdesign> --revision <r> --args '{"objectId","variants":[...]}'`,
    'Propose copies of a layer with different content or style.',
  ),
  apply: action(
    'apply',
    'ak-render canvas apply <file.akdesign> --proposal <id> --revision <r> --yes [--dry-run]',
    'Write a previewed change.',
  ),
  diff: action(
    'diff',
    'ak-render canvas diff <file.akdesign> --proposal <id>',
    'Show what a proposal changes.',
  ),
  audit: action(
    'audit',
    'ak-render canvas audit <file.akdesign> [--ids <layer,...>] [--under <layer>] [--args <json>]',
    'Report overflow, contrast, token drift and missing fonts.',
  ),
};
