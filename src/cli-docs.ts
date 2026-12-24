/**
 * `ak-render docs`: the local documents of a folder from the command line, and
 * Docs Studio over the same file store. No command prompts; `--json` prints
 * one object.
 */

import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { CliIo } from './cli.js';
import { quote } from './cli-document.js';
import { namedLocks } from './document/document-kind.js';
import type { StoreError } from './document/document-types.js';
import { exportRefusal } from './document/export-guard.js';
import {
  createFileDocumentStore,
  type FileDocumentInfo,
  type FileDocumentStore,
  FileStoreError,
  UNRECORDED,
  UNVERSIONED_NEXT,
} from './document/file-store.js';
import { atomicWrite } from './document/file-store-fs.js';
import { isRenderError } from './errors.js';
import { shellField, shellNote } from './shell-quote.js';
import {
  compileEditableDocument,
  compilePublished,
  type HistoryChoice,
  loadDocument,
  restoreRevision,
} from './studio/docs/docs-actions.js';
import { deckExportRefusal } from './studio/docs/docs-deck-advice.js';
import { importEditablePage } from './studio/docs/docs-import.js';
import { startDocsStudio } from './studio/docs/docs-studio-server.js';
import { isPipeOrDevice, isStandardOutput, writeNamed } from './write-whole.js';

export const DEFAULT_DOCS_PORT = 4873;

/** The arguments of each `docs cloud` action, shown by help and usage errors. */
export const CLOUD_DOCS_USAGE = {
  studio: 'studio [--port <n>]',
  list: 'list',
  push: 'push <spec> [--new | --to <id> --base <revision>]',
  pull: 'pull <id> --out <spec.json> [--overwrite]',
  history: 'history <id>',
  diff: 'diff <id> <from> [<to>]',
  restore: 'restore <id> <revision>',
  export: 'export <id> --out <file.html> [--overwrite] [--editable [--history <all|rev,...>]]',
} as const;

export const cloudDocsForm = (action: keyof typeof CLOUD_DOCS_USAGE) =>
  `ak-render docs cloud ${CLOUD_DOCS_USAGE[action]} [--workspace <id>] [--json]`;

export const DOCS_USAGE = [
  'ak-render docs studio [folder|file] [--port <n>] [--json]',
  'ak-render docs list [--root <folder>] [--query <text>] [--json]',
  'ak-render docs create <path.yaml> [--root <folder>] [--from <spec>] [--title <text>] [--json]',
  'ak-render docs import <page.html> [path.yaml] [--root <folder>] [--json]',
  'ak-render docs history <path|id> [--root <folder>] [--json]',
  'ak-render docs restore <path|id> <revision> [--root <folder>] [--overwrite] [--json]',
  'ak-render docs recover <path|id> [--root <folder>] [--json]',
  'ak-render docs export <path|id> --out <file.html> [--root <folder>] [--revision <id>] [--editable [--history <all|rev,...>]] [--json]',
  ...(Object.keys(CLOUD_DOCS_USAGE) as (keyof typeof CLOUD_DOCS_USAGE)[]).map(cloudDocsForm),
].join('\n  ');

const VALUES = ['root', 'query', 'from', 'title', 'port', 'out', 'history', 'revision'] as const;
const SWITCHES = ['json', 'overwrite', 'editable', 'published'] as const;
const ACTOR = { kind: 'person' } as const;

interface Args {
  positional: string[];
  values: Partial<Record<(typeof VALUES)[number], string>>;
  on: Set<string>;
}

class UsageError extends Error {}

class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly next?: string,
  ) {
    super(message);
  }
}

function parse(argv: readonly string[]): Args {
  const args: Args = { positional: [], values: {}, on: new Set() };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (!arg.startsWith('--')) {
      args.positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    const value = VALUES.find((candidate) => candidate === name);
    if (value !== undefined) {
      const next = argv[index + 1];
      if (next === undefined) throw new UsageError(`--${value} requires a value`);
      args.values[value] = next;
      index += 1;
    } else if (SWITCHES.some((candidate) => candidate === name)) args.on.add(name);
    else throw new UsageError(`unknown option ${arg}`);
  }
  return args;
}

function required(args: Args, index: number, what: string): string {
  const value = args.positional[index];
  if (value === undefined) throw new UsageError(`${what} is required`);
  return value;
}

const storeFor = (args: Args) =>
  createFileDocumentStore({ root: args.values.root ?? '.', namesRoot: true });

/** A suggested `docs` command: it repeats `--root`, so it works from any folder. */
function suggest(args: Args, command: string): string {
  const { root } = args.values;
  return `ak-render docs ${command}${root === undefined ? '' : ` --root ${quote(root)}`}`;
}

/** A suggested check of a file named relative to the root. */
const validateInRoot = (args: Args, path: string) =>
  `ak-render validate ${quote(join(args.values.root ?? '', path))}`;

/** A document named by id, by path under the root, or by a path from here. */
async function documentFor(args: Args, reference: string): Promise<FileDocumentInfo> {
  const store = storeFor(args);
  const fromHere = relative(store.root, resolve(reference)).split(sep).join('/');
  const found =
    (await store.find(reference)) ??
    (await store.find(reference.replace(/^\.\//u, ''))) ??
    (fromHere.startsWith('..') || isAbsolute(fromHere) ? undefined : await store.find(fromHere));
  if (found === undefined) {
    // The store says why, such as an id that two documents claim.
    const why = await store.load(reference);
    throw new Refusal(
      'DOCUMENT_NOT_FOUND',
      `${why.ok ? `no document "${reference}"` : why.message} in ${store.root}`,
      suggest(args, 'list'),
    );
  }
  return found;
}

function refusal(error: StoreError, next?: string): Refusal {
  const first = error.diagnostics.find((item) => item.severity === 'error');
  return new Refusal(
    error.code,
    first ? `${error.message}: ${first.path} ${first.message}` : error.message,
    next,
  );
}

function print(io: CliIo, args: Args, json: Record<string, unknown>, text: string): number {
  io.stdout(args.on.has('json') ? `${JSON.stringify({ ok: true, ...json })}\n` : `${text}\n`);
  return 0;
}

async function list(args: Args, io: CliIo): Promise<number> {
  const store = storeFor(args);
  const documents = await store.list({ query: args.values.query ?? '' });
  const width = Math.max(0, ...documents.map((item) => item.path.length));
  const lines = documents.map(
    (item) =>
      `${item.id}  ${item.path.padEnd(width)}  ${item.status.padEnd(9)}  ${item.title}${item.unversioned ? `  (${UNVERSIONED_NEXT})` : ''}${item.note === UNRECORDED ? `  (${UNRECORDED})` : ''}`,
  );
  return print(
    io,
    args,
    { root: store.root, documents },
    documents.length === 0 ? `no documents in ${store.root}` : lines.join('\n'),
  );
}

async function create(args: Args, io: CliIo): Promise<number> {
  const path = required(args, 0, 'a file name such as report.yaml');
  const store = storeFor(args);
  const title = args.values.title ?? basename(path).replace(/\.[^.]+$/u, '');
  let spec: unknown = {
    version: 1,
    meta: { title },
    blocks: [
      { type: 'hero', id: 'intro', title },
      { type: 'text', id: 'body', text: 'Start writing here.' },
    ],
  };
  if (args.values.from !== undefined) {
    try {
      spec = readFileSync(args.values.from, 'utf8');
    } catch {
      throw new Refusal('IO_ERROR', `cannot read ${args.values.from}`);
    }
  }
  const result = await store.create({ path, spec, actor: ACTOR });
  if (!result.ok)
    throw refusal(
      result,
      args.values.from === undefined
        ? validateInRoot(args, path)
        : `ak-render validate ${quote(args.values.from)}`,
    );
  const { id, revision } = result.document;
  return print(io, args, { id, path, revision: revision.id }, `created ${path} (${id})`);
}

async function importPage(args: Args, io: CliIo): Promise<number> {
  const page = required(args, 0, 'an editable .html file');
  let html: string;
  try {
    html = readFileSync(page, 'utf8');
  } catch {
    throw new Refusal('IO_ERROR', `cannot read ${page}`);
  }
  const path = args.positional[1] ?? `${basename(page).replace(/\.[^.]+$/u, '')}.yaml`;
  const imported = await importEditablePage(storeFor(args), html, path);
  return print(
    io,
    args,
    { ...imported },
    `imported ${page} as ${imported.path} with ${imported.revisions} revision(s)`,
  );
}

async function history(args: Args, io: CliIo): Promise<number> {
  const store = storeFor(args);
  const info = await documentFor(args, required(args, 0, 'a document path or id'));
  const result = await store.revisions(info.id, { limit: 500 });
  if (!result.ok) throw refusal(result);
  const lines = result.revisions.map(
    (revision) =>
      `${revision.id}  ${revision.at}  ${revision.actor.name ?? revision.actor.kind}${revision.message ? `  ${revision.message}` : ''}`,
  );
  return print(
    io,
    args,
    { id: info.id, path: info.path, revisions: result.revisions },
    lines.join('\n'),
  );
}

async function restore(args: Args, io: CliIo): Promise<number> {
  const store = storeFor(args);
  const info = await documentFor(args, required(args, 0, 'a document path or id'));
  const revision = required(args, 1, 'a revision id (see ak-render docs history)');
  const look = suggest(args, `history ${quote(info.path)}`);
  if (info.blocked !== undefined) {
    const then = info.status === 'damaged' ? `recreate ${info.path} and recover` : 'restore';
    throw new Refusal(
      'DOC_FILE_MISSING',
      `${info.path} is ${info.blocked}, not a file; ${info.unwritable ? 'make the folder writable, then ' : ''}remove or move it, then ${then}`,
      look,
    );
  }
  // Loading records an outside edit first, so restoring never loses it.
  const head = await store.load(info.id);
  if (!head.ok) {
    if (info.status !== 'damaged') throw refusal(head, validateInRoot(args, info.path));
    const recover = suggest(args, `recover ${quote(info.path)}`);
    // Recovering records the file, so a lost or broken one comes first.
    const fix = info.file === 'missing' ? 'recreate' : info.file === 'invalid' ? 'fix' : undefined;
    const then = fix === undefined ? undefined : `${fix} ${info.path}`;
    const steps = info.unwritable
      ? ['make the folder writable', ...(then === undefined ? [] : [then])].join(', then ')
      : then;
    const first = steps === undefined ? 'Once' : `First ${steps}. Then, once`;
    throw new Refusal(
      head.code,
      `${head.message}. ${first} the person agrees, recover it with${shellNote(recover)}: ${recover}`,
      look,
    );
  }
  const result = await restoreRevision(store, info.id, revision, {
    baseRevision: head.document.revision.id,
    actor: ACTOR,
    ...(args.on.has('overwrite') ? { overwriteExternal: true, overrideLocks: true } : {}),
  });
  if (!result.ok) {
    if (result.code === 'LOCKED_OBJECTS') {
      // The file on disk is replaced too, so one consent is asked for both.
      const also =
        info.status === 'invalid' || info.status === 'missing'
          ? `, and writes over a file that is ${info.status}`
          : '';
      throw new Refusal(
        result.code,
        `${result.message}. Ask the person: the same restore with --overwrite overrides them${also}`,
        look,
      );
    }
    const now = result.code === 'REVISION_CONFLICT' ? await store.find(info.id) : undefined;
    if (args.on.has('overwrite') || (now?.status !== 'invalid' && now?.status !== 'missing')) {
      throw refusal(result, look);
    }
    const backups = `.ak-docs/${basename(info.path)}/backup/`;
    const folder = dirname(info.path) === '.' ? backups : `${dirname(info.path)}/${backups}`;
    throw new Refusal(
      result.code,
      now.status === 'missing'
        ? `${info.path} was deleted outside AK Render; nothing was written. Ask the person: the same restore with --overwrite writes the file again`
        : `${info.path} has outside edits that do not validate; nothing was written. Ask the person: the same restore with --overwrite replaces them, keeping the file as it is now in ${folder}`,
      look,
    );
  }
  if (!result.preserved) {
    io.stderr(`warning: ${info.path} was rewritten; its earlier text is in the backup folder\n`);
  }
  return print(
    io,
    args,
    {
      id: info.id,
      path: info.path,
      revision: result.document.revision.id,
      unchanged: result.unchanged,
      preserved: result.preserved,
      ...(result.overriddenLocks ? { overriddenLocks: result.overriddenLocks } : {}),
    },
    result.unchanged
      ? `${info.path} already holds that content`
      : result.document.revision.id === head.document.revision.id
        ? `${info.path} was written again; the revision is still ${head.document.revision.id}`
        : `restored ${revision} to ${info.path} as ${result.document.revision.id}${result.overriddenLocks ? `, overriding ${namedLocks(result.overriddenLocks)}` : ''}`,
  );
}

/**
 * Where an export may be written, resolved through links. Refuses anything in
 * a history folder and any document of the root, however it is spelled: an
 * export must never replace a source.
 */
async function exportTarget(args: Args, store: FileDocumentStore, out: string): Promise<string> {
  let target = resolve(out);
  try {
    target = realpathSync(target);
  } catch {
    try {
      target = join(realpathSync(dirname(target)), basename(target));
    } catch {
      // The folder is missing; writing reports it.
    }
  }
  const refused = await exportRefusal(store, target, true);
  if (refused !== undefined) {
    throw new Refusal(
      'PATH_NOT_ALLOWED',
      'history' in refused
        ? `${out} is inside the document history; choose another --out`
        : 'document' in refused
          ? refused.missing
            ? store.sayHeld(refused.document)
            : `${out} is the document ${refused.document}; an export never replaces a source`
          : `${out} is an existing YAML or JSON file; a page is never written over one`,
      suggest(args, 'list'),
    );
  }
  return target;
}

async function recover(args: Args, io: CliIo): Promise<number> {
  const store = storeFor(args);
  const info = await documentFor(args, required(args, 0, 'a document path or id'));
  const result = await store.recoverHistory(info.id, { actor: ACTOR });
  if (!result.ok) throw refusal(result, suggest(args, `history ${quote(info.path)}`));
  return print(
    io,
    args,
    { id: info.id, path: info.path, revision: result.document.revision.id },
    `recovered the history of ${info.path}; the damaged record was kept aside`,
  );
}

async function exportDocument(args: Args, io: CliIo): Promise<number> {
  const out = args.values.out;
  if (out === undefined) throw new UsageError('--out <file.html> is required');
  const editable = args.on.has('editable');
  const chosen = args.values.history ?? 'none';
  if (args.on.has('published') && editable) {
    throw new UsageError('choose --editable or --published');
  }
  if (!editable && chosen !== 'none') {
    throw new UsageError('--history needs --editable; a published copy never carries history');
  }
  const store = storeFor(args);
  const info = await documentFor(args, required(args, 0, 'a document path or id'));
  if (info.deck) {
    throw new Refusal('DECK_DOCUMENT', deckExportRefusal(store.root, info, out));
  }
  const choice: HistoryChoice = chosen === 'all' || chosen === 'none' ? chosen : chosen.split(',');
  const named = args.values.revision;
  const problem =
    info.blocked !== undefined
      ? `${info.path} is ${info.blocked}, not a file; remove or move it`
      : info.status === 'invalid'
        ? `${info.path} was edited by hand and does not validate`
        : info.status === 'missing'
          ? `${info.path} was deleted outside AK Render`
          : undefined;
  // A damaged history cannot be recovered until a file is back under the name.
  if (info.blocked !== undefined && info.status === 'damaged' && named === undefined) {
    const readable = await store.revisions(info.id, { limit: 1 });
    const good = readable.ok ? readable.revisions[0]?.id : undefined;
    const older =
      good === undefined
        ? ''
        : `. Or export an earlier revision by name with --revision: the last good one is ${good}`;
    throw new Refusal(
      'DOC_FILE_MISSING',
      `${info.path} is ${info.blocked}, not a file; nothing was exported. ${info.unwritable ? 'Make the folder writable, then remove' : 'Remove'} or move it, then recreate ${info.path} and recover the history${older}`,
      suggest(args, `history ${quote(info.path)}`),
    );
  }
  if (problem !== undefined && named === undefined) {
    const good = (await loadDocument(store, info.id)).document.revision.id;
    throw new Refusal(
      info.status === 'invalid' ? 'DOC_FILE_INVALID' : 'DOC_FILE_MISSING',
      `${problem}; nothing was exported. Fix the file, or export an earlier revision by name: the last good one is ${good}`,
      suggest(args, `history ${quote(info.path)}`),
    );
  }
  const loaded = await loadDocument(store, info.id, named);
  if (problem !== undefined) {
    io.stderr(`warning: ${problem}; exporting ${named} from the history, not the file\n`);
  }
  const target = await exportTarget(args, store, out);
  const html = editable
    ? await compileEditableDocument(store, loaded, { history: choice })
    : compilePublished(store, loaded);
  // Asked before writing, which may replace the file standard output is.
  const streamed = isStandardOutput(out);
  try {
    // A pipe or device is written into, never replaced. A file is replaced
    // whole: a hard link to a history record keeps its own content.
    if (isPipeOrDevice(out)) writeNamed(out, html);
    else atomicWrite(target, html, undefined, out);
  } catch (error) {
    throw new Refusal('IO_ERROR', `cannot write ${out}: ${(error as Error).message}`);
  }
  const kind = editable ? 'editable' : 'published';
  return print(
    // Nothing follows a page written to standard output.
    streamed ? { ...io, stdout: io.stderr } : io,
    args,
    { id: info.id, kind, out, bytes: Buffer.byteLength(html), history: chosen },
    `wrote the ${kind} copy of ${info.path} to ${out}`,
  );
}

/** The first free port after a taken one, so the next run keeps its own address. */
async function freePort(after: number): Promise<number> {
  for (let port = after + 1; port <= Math.min(after + 100, 65_535); port += 1) {
    const free = await new Promise<boolean>((done) => {
      const probe = createServer()
        .once('error', () => done(false))
        .listen(port, '127.0.0.1', () => probe.close(() => done(true)));
    });
    if (free) return port;
  }
  return 0;
}

async function studio(args: Args, io: CliIo): Promise<number> {
  const target = args.positional[0] ?? args.values.root ?? '.';
  let file = false;
  try {
    file = statSync(target).isFile();
  } catch {
    throw new Refusal('BAD_ROOT', `no folder or file at ${target}`);
  }
  const port = args.values.port ?? String(DEFAULT_DOCS_PORT);
  if (!/^\d{1,5}$/u.test(port) || Number(port) > 65_535) {
    throw new UsageError('--port is an integer from 0 to 65535');
  }
  let running: Awaited<ReturnType<typeof startDocsStudio>>;
  try {
    running = await startDocsStudio({
      root: file ? dirname(resolve(target)) : target,
      ...(file ? { only: [basename(target)] } : {}),
      port: Number(port),
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    throw new Refusal(
      'PORT_IN_USE',
      `port ${port} is in use, perhaps by another Docs Studio`,
      `ak-render docs studio ${quote(target)} --port ${await freePort(Number(port))}`,
    );
  }
  io.stdout(
    args.on.has('json')
      ? `${JSON.stringify({ ok: true, url: running.url, port: running.port })}\n`
      : `Docs Studio for ${resolve(target)}\n  ${running.url}\nPress Ctrl-C to stop.\n`,
  );
  const stop = () => {
    void running.close().then(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return 0;
}

const ACTIONS: Record<string, (args: Args, io: CliIo) => Promise<number>> = {
  studio,
  list,
  create,
  import: importPage,
  history,
  restore,
  recover,
  export: exportDocument,
};

export async function runDocsCommand(argv: readonly string[], io: CliIo): Promise<number> {
  const [name, ...rest] = argv;
  if (name === 'cloud') return (await import('./cli-docs-cloud.js')).runDocsCloudCommand(rest, io);
  const fail = (code: string, message: string, exit: number, next?: string) => {
    if (argv.includes('--json')) {
      io.stdout(
        `${JSON.stringify({ ok: false, code, message, ...(next ? { remediation: { command: next, ...shellField(next) } } : {}) })}\n`,
      );
    } else io.stderr(`ak-render: ${message}\n${next ? `next${shellNote(next)}: ${next}\n` : ''}`);
    return exit;
  };
  const action = name !== undefined && Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : undefined;
  if (action === undefined) {
    const message = `docs needs one of ${Object.keys(ACTIONS).join(', ')}`;
    return fail('USAGE', message, 2, 'ak-render docs --help');
  }
  try {
    return await action(parse(rest), io);
  } catch (error) {
    if (error instanceof UsageError) {
      return fail('USAGE', error.message, 2, 'ak-render docs --help');
    }
    if (error instanceof Refusal) {
      return fail(error.code, error.message, error.code === 'IO_ERROR' ? 2 : 1, error.next);
    }
    if (error instanceof FileStoreError) return fail(error.code, error.message, 2);
    if (isRenderError(error)) return fail(error.code, error.message, 1);
    throw error;
  }
}
