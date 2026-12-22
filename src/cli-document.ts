/**
 * `ak-render document <action>`: revision-safe edits of documents kept in one
 * directory, the CLI twin of the local MCP `document` tool. Both run
 * `createDocumentWorkspace`, so arguments, refusals and safety rules match.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DocAnswer, DocRefusal, NextCall, OutlineEntry } from './document/document-service.js';
import { createDocumentWorkspace } from './document/document-workspace.js';
import { isRenderError } from './errors.js';
import { parseSpec } from './spec/parse.js';

export interface DocumentCommandIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stdin?: () => string;
}

export const DOCUMENT_SUMMARY =
  'Edit documents with revision checks: create, list, outline, read, patch, diff, history, restore, undo, export.';

export const DOCUMENT_USAGE = [
  'ak-render document create <spec.yaml|spec.json> [--id <id>] | list [--query <text>]',
  '  <id> is a document id or the path of a spec file in the directory.',
  '  ak-render document outline <id> | read <id> --block <id,...> | read <id> --spec',
  "  ak-render document patch <id> <ops.json|-|'[...]'> --base <revision> [--summary <text>] [--idempotency-key <key>]",
  '  ak-render document history <id> [--limit <n>] | diff <id> [--from <revision>] [--to <revision>]',
  '  ak-render document restore <id> --revision <n> --base <revision> --confirm | undo <id> --base <revision> --confirm',
  '  ak-render document recover <id> --confirm  (when the newest revision cannot be read)',
  '  ak-render document export <id> --out <file.yaml|json|html> [--revision <n>] [--confirm]',
  '  Common: [--root <dir>] (default: AK_RENDER_DOCUMENTS_DIR or .) [--actor <person|agent>] [--json]',
].join('\n');

/** Flag name to the tool argument it sets. */
const VALUE_FLAGS: Readonly<Record<string, string>> = {
  '--root': 'root',
  '--actor': 'actor',
  '--id': 'documentId',
  '--base': 'baseRevision',
  '--block': 'blocks',
  '--summary': 'summary',
  '--idempotency-key': 'idempotencyKey',
  '--limit': 'limit',
  '--cursor': 'cursor',
  '--from': 'from',
  '--to': 'to',
  '--revision': 'revision',
  '--out': 'out',
  '--query': 'query',
};
const SWITCHES: Readonly<Record<string, string>> = {
  '--confirm': 'confirm',
  '--spec': 'includeSpec',
  '--json': 'json',
};

const ACTIONS: Readonly<Record<string, string>> = {
  create: 'create',
  list: 'list',
  outline: 'get',
  read: 'get',
  patch: 'patch',
  diff: 'diff',
  history: 'history',
  restore: 'restore',
  undo: 'undo',
  recover: 'recover',
  export: 'export',
};

/** One argument as the shell of this platform reads it back. */
export function quote(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/u.test(value)) return value;
  return process.platform === 'win32'
    ? `"${value.replace(/"/gu, '\\"')}"`
    : `'${value.replace(/'/gu, `'\\''`)}'`;
}

/** What was typed, kept so that an approval can repeat it exactly. */
interface Typed {
  argv: readonly string[];
  root: string;
}

/** The next call an answer suggests, as a command line that can be pasted. */
function commandFor(next: NextCall, typed: Typed): string {
  const { action, documentId, blocks, confirm } = next;
  let words: string[];
  if (confirm === true && ACTIONS[typed.argv[0] as string] === action) {
    // The same command again, now approved.
    words = [
      ...typed.argv.filter((word, i) => word !== '--root' && typed.argv[i - 1] !== '--root'),
      '--confirm',
    ];
  } else {
    words = [action === 'get' ? (blocks === undefined ? 'outline' : 'read') : action];
    if (typeof documentId === 'string') words.push(documentId);
    if (Array.isArray(blocks)) words.push('--block', blocks.join(','));
    if (next.revision !== undefined) words.push('--revision', String(next.revision));
    if (next.baseRevision !== undefined) words.push('--base', String(next.baseRevision));
    if (confirm === true) words.push('--confirm');
  }
  return ['ak-render document', ...[...words, '--root', typed.root].map(quote)].join(' ');
}

function parse(args: readonly string[]): { positional: string[]; flags: Record<string, unknown> } {
  const positional: string[] = [];
  const flags: Record<string, unknown> = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    const value = VALUE_FLAGS[arg];
    const toggle = SWITCHES[arg];
    if (value !== undefined) {
      const given = args[index + 1];
      if (given === undefined) throw new TypeError(`${arg} requires a value`);
      flags[value] = given;
      index += 1;
    } else if (toggle !== undefined) flags[toggle] = true;
    else if (arg.startsWith('--')) throw new TypeError(`unknown option ${arg}`);
    else positional.push(arg);
  }
  return { positional, flags };
}

function readOps(source: string, io: DocumentCommandIo): unknown {
  let text: string;
  if (source.trimStart().startsWith('[')) text = source;
  else if (source === '-') {
    if (io.stdin === undefined) throw new TypeError('standard input is not available');
    text = io.stdin();
  } else text = readFileSync(source, 'utf8');
  return parseSpec(text, { source: '<ops>' });
}

function outlineText(answer: Record<string, unknown>): string {
  const document = answer.document as { documentId: string; headRevision: number; title: string };
  const lines = (answer.outline as OutlineEntry[]).map(
    (entry) =>
      `${entry.in === undefined ? '' : '  '}${entry.key} (${entry.type})${entry.text === undefined ? '' : ` ${entry.text}`}`,
  );
  return `${document.documentId} revision ${document.headRevision}: ${document.title}\n${lines.join('\n')}`;
}

function report(answer: DocAnswer, json: boolean, io: DocumentCommandIo, typed: Typed): number {
  if (json) io.stdout(`${JSON.stringify(answer, null, 2)}\n`);
  else if (answer.ok) {
    const layout = answer.layout as { message: string } | undefined;
    if (layout !== undefined) io.stderr(`warning: ${layout.message}\n`);
    if (typeof answer.warning === 'string') io.stderr(`warning: ${answer.warning}\n`);
    if (typeof answer.note === 'string') io.stderr(`note: ${answer.note}\n`);
    io.stdout(`${'outline' in answer ? outlineText(answer) : JSON.stringify(answer, null, 2)}\n`);
  } else {
    const refused = answer as DocRefusal;
    io.stderr(`ak-render: ${refused.code}: ${refused.message}\n`);
    if (refused.changedBlocks !== undefined) {
      io.stderr(`changed blocks: ${refused.changedBlocks.join(', ') || '(none)'}\n`);
    }
    if (refused.changedDatasets !== undefined) {
      io.stderr(`changed datasets: ${refused.changedDatasets.join(', ')}\n`);
    }
    for (const item of refused.diagnostics ?? []) {
      io.stderr(`${item.severity}: ${item.path}: ${item.message}\n`);
    }
    if (refused.next !== undefined) io.stderr(`next: ${commandFor(refused.next, typed)}\n`);
  }
  return answer.ok ? 0 : 1;
}

export async function runDocumentCommand(
  argv: readonly string[],
  io: DocumentCommandIo,
): Promise<number> {
  let call: Record<string, unknown>;
  let root: string;
  let actor: 'person' | 'agent';
  let json: boolean;
  // Operations read from standard input are gone by the time of a second run.
  let typed = argv;
  try {
    const { positional, flags } = parse(argv);
    const [verb, target, extra] = positional;
    const action = verb === undefined ? undefined : ACTIONS[verb];
    if (action === undefined || (target === undefined && action !== 'list')) {
      io.stderr(`ak-render: usage:\n  ${DOCUMENT_USAGE}\n`);
      return 2;
    }
    const { root: rootFlag, actor: actorFlag, json: jsonFlag, ...rest } = flags;
    root = resolve(String(rootFlag ?? process.env.AK_RENDER_DOCUMENTS_DIR ?? '.'));
    if (actorFlag !== undefined && actorFlag !== 'person' && actorFlag !== 'agent') {
      throw new TypeError('--actor must be person or agent');
    }
    actor = actorFlag ?? 'person';
    json = jsonFlag === true;
    if (typeof rest.blocks === 'string') rest.blocks = rest.blocks.split(',');
    call = { ...rest, action };
    if (action === 'create') {
      // The spec path is what the person typed, relative to where they are.
      call.spec = readFileSync(target as string, 'utf8');
    } else if (target !== undefined) call.documentId = target;
    if (action === 'patch') {
      if (extra === undefined) throw new TypeError('patch needs operations');
      call.ops = readOps(extra, io);
      if (extra === '-')
        typed = argv.map((word) => (word === '-' ? JSON.stringify(call.ops) : word));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`ak-render: ${message}\n`);
    return isRenderError(error) ? 1 : 2;
  }
  try {
    const workspace = createDocumentWorkspace({ root, actor: { kind: actor, name: 'cli' } });
    return report(await workspace.run(call), json, io, { argv: typed, root });
  } catch (error) {
    io.stderr(
      `ak-render: cannot use ${root}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  }
}
