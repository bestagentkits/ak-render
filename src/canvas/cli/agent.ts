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
};
const SWITCHES: Record<string, string> = { '--once': 'once', '--yes': 'confirm' };

/** Verbs whose list is read a page at a time. */
const PAGED = new Set(['list', 'inspect', 'query', 'diff', 'audit']);

/** Refuse a flag of the whole command line that this verb would drop. */
function refuseIgnored(flags: CanvasCliFlags, honoured: readonly string[]): void {
  for (const [key, value] of Object.entries(flags)) {
    // Output is JSON anyway, profiling is done around the command, and
    // theme discovery is on unless it is switched off.
    if (['json', 'profile', ...honoured].includes(key) || value === undefined) continue;
    if (value === (key === 'themeDiscovery')) continue;
    const flag =
      key === 'themeDiscovery'
        ? '--no-theme-discovery'
        : `--${key.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}`;
    throw new Usage(`${flag} does nothing for this command; leave it out`);
  }
}

class Usage extends Error {}

function read(args: readonly string[]) {
  const values: Record<string, string> = {};
  const switches = new Set<string>();
  const positional: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    const value = Object.hasOwn(VALUES, arg) ? VALUES[arg] : undefined;
    const flag = Object.hasOwn(SWITCHES, arg) ? SWITCHES[arg] : undefined;
    if (value !== undefined) {
      const next = args[at + 1];
      if (next === undefined) throw new Usage(`${arg} requires a value`);
      values[value] = next;
      at += 1;
    } else if (flag !== undefined) switches.add(flag);
    else if (arg.startsWith('-')) throw new Usage(`unknown option ${arg}`);
    else positional.push(arg);
  }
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
  return {
    usage,
    summary,
    run: (args: string[], io: CanvasCliIo, flags: CanvasCliFlags) =>
      guarded(usage, io, async () => {
        refuseIgnored(flags, ['dryRun', 'idempotencyKey', ...(PAGED.has(name) ? ['limit'] : [])]);
        const { values, switches, positional } = read(args);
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
  'Every agent verb also takes --args \'<json>\' or --args-file <file>, --grant <grantId>, --idempotency-key <key> and --dry-run; lists take "cursor" and "limit".',
  'ops: {"type":"set","id","props"}, {"type":"insert","parent","nodes","index"}, {"type":"delete","id"}, {"type":"move","id","parent","index"}, {"type":"duplicate","id","parent","index"}, {"type":"setToken","name","token"}. create takes insert ops under the parent "artboard".',
  'A layer inside a component instance is changed on the instance: {"type":"set","id":"<instance>","props":{"overrides":{"<inner id>":{...}}}}. inspect of the instance lists what can be overridden.',
  'variants: [{"edits":[{"id":"<layer of objectId>","props":{...}}]}], up to 8.',
].join('\n  ');

const GRANT_USAGE =
  'ak-render canvas grant <file.akdesign> --ids <layer,...> [--allow content,style,geometry] [--shared <component|token:name,...>] [--once] [--dry-run]';
const GRANTS_USAGE = 'ak-render canvas grants <file.akdesign>';
const REVOKE_USAGE = 'ak-render canvas revoke <file.akdesign> --grant <grantId>';

export const AGENT_COMMANDS: Record<string, CanvasCommand> = {
  grant: {
    usage: GRANT_USAGE,
    summary: 'Let an agent edit named layers of a design. A person runs this.',
    run: (args, io, flags) =>
      guarded(GRANT_USAGE, io, () => {
        refuseIgnored(flags, ['dryRun']);
        const { values, switches, positional } = read(args);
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
          },
        );
        const { file: _, ...shown } = grant;
        return print(io, { ok: true, grant: shown, ...(dry ? { dryRun: true } : {}) });
      }),
  },
  grants: {
    usage: GRANTS_USAGE,
    summary: 'List what is granted for a design.',
    run: (args, io, flags) =>
      guarded(GRANTS_USAGE, io, () => {
        refuseIgnored(flags, ['dryRun']);
        const [path, ...extra] = read(args).positional;
        if (path === undefined || extra.length > 0) throw new Usage('name one design file');
        const { full, document } = load(path);
        const held = grantsFor(createAgentState(homedir()), full, document);
        return print(io, { ok: true, grants: held.map(({ file: _, ...grant }) => grant) });
      }),
  },
  revoke: {
    usage: REVOKE_USAGE,
    summary: 'End a grant.',
    run: (args, io, flags) =>
      guarded(REVOKE_USAGE, io, () => {
        refuseIgnored(flags, ['dryRun']);
        const { values, positional } = read(args);
        const [path, ...extra] = positional;
        if (path === undefined || extra.length > 0 || values.grantId === undefined)
          throw new Usage('name one design file and --grant <grantId>');
        const { full } = load(path);
        const state = createAgentState(homedir());
        // Ended grants too: a person may always clear one away.
        const held = grantRecords(state, full).some((grant) => grant.id === values.grantId);
        if (held && flags.dryRun !== true) state.delete('grants', values.grantId);
        return print(io, {
          ok: true,
          revoked: held,
          ...(flags.dryRun ? { dryRun: true } : {}),
        });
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
