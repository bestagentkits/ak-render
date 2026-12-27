/**
 * `ak-render docs cloud`: the only docs commands that use the network. The
 * address and token come from the environment. A spec is uploaded by `push`,
 * or by saving a Cloud document already open in Studio, and at no other time.
 * No command prompts; `--json` prints one object.
 */

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { CliIo } from './cli.js';
import { CLOUD_DOCS_USAGE, cloudDocsForm, DEFAULT_DOCS_PORT } from './cli-docs.js';
import { cloudConfigFromEnv } from './cloud/cloud-config.js';
import { createCloudDocumentStore, localId } from './cloud/cloud-document-store.js';
import { type CloudFetch, createCloudDocumentsClient } from './cloud/cloud-documents-client.js';
import { CloudDocumentError } from './cloud/cloud-errors.js';
import { diffSpecs } from './document/block-diff.js';
import { identifiedPair } from './document/block-ids.js';
import { prepareDocumentSpec } from './document/document-spec.js';
import type { StoreError } from './document/document-types.js';
import { isRenderError } from './errors.js';
import type { JsonValue } from './json.js';
import { DEFAULT_REGISTRY } from './registry/registry.js';
import { quote, shellField, shellNote } from './shell-quote.js';
import { assetReferences } from './spec/asset-references.js';
import { isLocalAssetReference } from './spec/local-asset-references.js';
import { normalizeSpec } from './spec/normalize.js';
import { cloudPages, createCloudBackend } from './studio/docs/docs-cloud-backend.js';
import { startDocsStudio } from './studio/docs/docs-studio-server.js';
import { isPipeOrDevice, isStandardOutput, takesStandardError, writeNamed } from './write-whole.js';

const VALUES = ['workspace', 'port', 'out', 'history', 'to', 'base'] as const;
const SWITCHES = ['json', 'overwrite', 'editable', 'new'] as const;

type Action = keyof typeof CLOUD_DOCS_USAGE;
export const CLOUD_DOCS_ACTIONS = Object.keys(CLOUD_DOCS_USAGE) as Action[];

const HELP = 'ak-render docs cloud --help';
const LIST = 'ak-render docs cloud list';
/** A document id as this command prints them: nothing a shell reads specially. */
const DOCUMENT_ID = /^doc[-_][0-9A-Za-z_-]{1,64}$/u;

/** Characters that move the cursor, retitle the terminal or reorder a line. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is removed
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu;

/** Text from Cloud as it may be written to a terminal. */
const plain = (value: string) => value.replace(UNPRINTABLE, ' ');

/** One line of JSON with those characters escaped; the data is unchanged. */
const jsonLine = (value: unknown) =>
  `${JSON.stringify(value).replace(
    UNPRINTABLE,
    (found) => `\\u${found.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )}\n`;

/** A following command, in the same Workspace as this one. */
function following(command: string, workspace: string | undefined): string {
  if (workspace === undefined || !command.startsWith('ak-render docs cloud ')) return command;
  return `${command} --workspace ${quote(workspace)}`;
}

interface Args {
  positional: string[];
  values: Partial<Record<(typeof VALUES)[number], string>>;
  on: Set<string>;
}

class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly next?: string,
    readonly exit = 1,
  ) {
    super(message);
  }
}

const usage = (message: string) => new Refusal('USAGE', message, HELP, 2);

function parse(argv: readonly string[]): Args {
  const args: Args = { positional: [], values: {}, on: new Set() };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (!arg.startsWith('--')) {
      args.positional.push(arg);
      continue;
    }
    const value = VALUES.find((candidate) => `--${candidate}` === arg);
    const flag = SWITCHES.find((candidate) => `--${candidate}` === arg);
    if (value !== undefined) {
      const next = argv[index + 1];
      if (next === undefined) throw usage(`--${value} requires a value`);
      args.values[value] = next;
      index += 1;
    } else if (flag !== undefined) args.on.add(flag);
    // Only the option's name is ever repeated: a value may be a secret.
    else throw usage(`unknown option ${arg.split('=')[0]}`);
  }
  return args;
}

function required(args: Args, index: number, what: string): string {
  const value = args.positional[index];
  if (value === undefined) throw usage(`${what} is required`);
  return value;
}

function refusal(error: StoreError, next: string): Refusal {
  const first = error.diagnostics.find((item) => item.severity === 'error');
  return new Refusal(
    error.code,
    first ? `${error.message}: ${first.path} ${first.message}` : error.message,
    next,
  );
}

/** `lines` is what a person reads; each stays one line whatever Cloud sent. */
function print(
  io: CliIo,
  args: Args,
  json: Record<string, unknown>,
  lines: string | readonly string[],
): number {
  const text = typeof lines === 'string' ? [lines] : lines;
  io.stdout(
    args.on.has('json') ? jsonLine({ ok: true, ...json }) : `${text.map(plain).join('\n')}\n`,
  );
  return 0;
}

/**
 * Write the output, and say where the receipt then goes: after content on
 * standard output it goes to standard error, or nowhere when that is the same
 * stream.
 */
function write(path: string, content: string, overwrite: boolean, io: CliIo): CliIo {
  // Asked before writing, which may replace the file standard output is.
  const streamed = isStandardOutput(path);
  const merged = takesStandardError(path);
  try {
    // A pipe or device is written into: there is nothing in it to overwrite.
    if (isPipeOrDevice(path)) writeNamed(path, content);
    else writeFileSync(path, content, { encoding: 'utf8', flag: overwrite ? 'w' : 'wx' });
  } catch (error) {
    const exists = (error as NodeJS.ErrnoException).code === 'EEXIST';
    throw new Refusal(
      'IO_ERROR',
      exists
        ? `${path} already exists; choose another file, or ask the person before replacing it with --overwrite`
        : `cannot write ${path}: ${(error as Error).message}`,
      undefined,
      2,
    );
  }
  if (!streamed) return io;
  return { ...io, stdout: merged ? () => {} : io.stderr };
}

/** The local files a spec loads from beside itself; Cloud has nowhere to put them. */
function localReferences(spec: unknown): string[] {
  const found = new Set<string>();
  for (const node of normalizeSpec(spec).ir.nodes) {
    const definition = DEFAULT_REGISTRY.byType.get(node.type);
    if (definition === undefined) continue;
    const loaded = assetReferences(definition.props, node.props, node.path)
      .filter((asset) => asset.linkOnly !== true)
      .map((asset) => asset.reference);
    // A point cloud's file is read by the compiler and not declared as an asset.
    if (node.type === 'point-cloud-3d' && typeof node.props.src === 'string') {
      loaded.push(node.props.src);
    }
    for (const reference of loaded) if (isLocalAssetReference(reference)) found.add(reference);
  }
  return [...found];
}

async function push(args: Args, io: CliIo, context: Context): Promise<number> {
  const file = required(args, 0, 'a spec file');
  const { to, base } = args.values;
  if ((to === undefined) !== (base === undefined)) throw usage('--to and --base go together');
  if (to !== undefined && args.on.has('new'))
    throw usage('--new makes a document; --to updates one');
  if (base !== undefined && !/^[1-9]\d{0,8}$/u.test(base)) {
    throw usage('--base is the revision number pull named');
  }
  let source: string;
  try {
    source = readFileSync(file, 'utf8');
  } catch {
    throw new Refusal('IO_ERROR', `cannot read ${file}`, undefined, 2);
  }
  const prepared = prepareDocumentSpec(source);
  const check = `ak-render validate ${quote(file)}`;
  if (!prepared.ok || prepared.spec === undefined) {
    const first = prepared.diagnostics.find((item) => item.severity === 'error');
    throw new Refusal(
      'INVALID_DOCUMENT',
      `${file} does not validate${first ? `: ${first.path} ${first.message}` : ''}`,
      check,
    );
  }
  const local = localReferences(prepared.spec);
  if (local.length > 0) {
    throw new Refusal(
      'LOCAL_ASSETS',
      `${file} refers to files that would not be uploaded: ${local.join(', ')}. Put them in the spec as data: URLs, or use https addresses`,
      check,
    );
  }
  if (/\.ya?ml$/iu.test(file)) {
    io.stderr(
      'note: Cloud keeps the spec as canonical JSON, so comments and formatting are not stored\n',
    );
  }
  const { workspace } = args.values;
  if (to !== undefined && base !== undefined) {
    return update(args, io, context, {
      file,
      spec: prepared.spec,
      hash: prepared.hash as string,
      id: checkedId(to),
      base,
    });
  }
  // The same content pushed again replays the first answer, so a push whose
  // reply was lost can simply be run again.
  const idempotencyKey = args.on.has('new')
    ? randomUUID()
    : createHash('sha256')
        .update(`push\n${workspace ?? ''}\n${prepared.hash}`)
        .digest('hex');
  const store = context.store();
  let result: Awaited<ReturnType<typeof store.create>>;
  try {
    result = await store.create(prepared.spec, { idempotencyKey });
  } catch (error) {
    // Running --new again always makes another document, so say what may be there.
    const unknown =
      error instanceof CloudDocumentError && error.transient && error.code !== 'RATE_LIMITED';
    if (!args.on.has('new') || !unknown) throw error;
    throw new Refusal(
      error.code,
      `${error.message} The new document may already exist: look in the list before running this again.`,
      LIST,
    );
  }
  if (!result.ok) {
    if (result.replayGone) {
      const again = `ak-render docs cloud push ${quote(file)} --new`;
      throw new Refusal(result.code, result.message, again);
    }
    throw refusal(result, check);
  }
  const { id, revision } = result.document;
  if (result.replayed) {
    const newest = (await store.find(id))?.head;
    if (newest !== undefined && newest > Number(revision.id)) {
      throw movedOn(file, id, revision.id, newest);
    }
  }
  const again = following(`ak-render docs cloud push ${quote(file)} --new`, workspace);
  return print(
    io,
    args,
    { id, revision: revision.id, created: result.replayed !== true },
    result.replayed
      ? `${file} was already pushed as ${id}; nothing new was created. To make a second document${shellNote(again)}: ${again}`
      : `pushed ${file} to Cloud as a new document ${id}, revision ${revision.id}`,
  );
}

/** An output name for pulling `revision` without touching `file`. */
const besides = (file: string, revision: number | string) =>
  `${file.replace(/\.(ya?ml|json)$/iu, '')}.revision-${revision}.json`;

const pullCommand = (id: string, out: string) =>
  `ak-render docs cloud pull ${quote(id)} --out ${quote(out)}`;

/** A push that was answered from an earlier run, the document having changed since. */
const movedOn = (file: string, id: string, revision: string, newest: number) =>
  new Refusal(
    'REVISION_CONFLICT',
    `${file} was saved to ${id} earlier, as revision ${revision}. The newest is revision ${newest} now, and nothing was written. Pull it to see what it holds.`,
    pullCommand(id, besides(file, newest)),
  );

/** How an edited copy of `id` at `revision` is sent back. */
const updateCommand = (file: string, id: string, revision: string, workspace?: string) =>
  following(
    `ak-render docs cloud push ${quote(file)} --to ${quote(id)} --base ${quote(revision)}`,
    workspace,
  );

async function update(
  args: Args,
  io: CliIo,
  context: Context,
  request: { file: string; spec: JsonValue; hash: string; id: string; base: string },
): Promise<number> {
  const { file, spec, hash, id, base } = request;
  const { workspace } = args.values;
  // The same edit on the same base replays, so a lost reply is simply run again.
  const idempotencyKey = createHash('sha256').update(`save\n${id}\n${base}\n${hash}`).digest('hex');
  const store = context.store();
  // Where the document stood before: an answer older than that is a replay.
  const before = (await store.find(id))?.head;
  const result = await store.save(
    { id, spec, baseRevision: base, actor: { kind: 'person' } },
    { idempotencyKey },
  );
  if (!result.ok) {
    if (result.code !== 'REVISION_CONFLICT') throw refusal(result, LIST);
    const head = result.head?.id;
    const newest = head === undefined ? 'a newer revision' : `revision ${head}`;
    throw new Refusal(
      result.code,
      `revision ${base} of ${id} is no longer the newest. Nothing was written. Both versions are kept: yours in ${file} and ${newest} in Cloud. Pull ${newest} to another file, bring your changes into it, then push that with the command pull prints.`,
      pullCommand(id, besides(file, head ?? 'newest')),
    );
  }
  const { revision } = result.document;
  if (before !== undefined && before > Number(revision.id)) {
    throw movedOn(file, id, revision.id, before);
  }
  // The service counts ids the compiler would derive as no change at all. Its
  // hashes are not the local ones, so what it holds is read back and hashed here.
  let onlyIds = false;
  if (result.unchanged) {
    const stored = await store.load(id, { revision: revision.id });
    onlyIds = stored.ok && prepareDocumentSpec(stored.document.spec).hash !== hash;
  }
  const later = updateCommand(file, id, revision.id, workspace);
  return print(io, args, { id, revision: revision.id, unchanged: result.unchanged }, [
    result.unchanged
      ? onlyIds
        ? `only block ids differ from revision ${revision.id} of ${id}; they were not stored and nothing was written`
        : `revision ${revision.id} of ${id} already holds that content; nothing was written`
      : `saved ${file} to ${id} as revision ${revision.id}`,
    `to save later edits${shellNote(later)}: ${later}`,
  ]);
}

async function list(args: Args, io: CliIo, context: Context): Promise<number> {
  const documents = await context.store().list();
  const lines = documents.map((item) => `${item.id}  rev ${item.head}  ${item.title}`);
  return print(io, args, { documents }, documents.length === 0 ? 'no Cloud documents' : lines);
}

/** A given id, refused before it can be repeated inside a printed command. */
function checkedId(value: string): string {
  if (!DOCUMENT_ID.test(value)) {
    throw new Refusal('DOCUMENT_NOT_FOUND', 'that is not a document id', LIST);
  }
  return localId(value);
}

const documentId = (args: Args) =>
  checkedId(required(args, 0, 'a document id (see docs cloud list)'));

async function pull(args: Args, io: CliIo, context: Context): Promise<number> {
  const id = documentId(args);
  const out = args.values.out;
  if (out === undefined) throw usage('--out <spec.json> is required');
  const loaded = await context.store().load(id);
  if (!loaded.ok) throw refusal(loaded, LIST);
  const { spec, revision } = loaded.document;
  const say = write(out, `${JSON.stringify(spec, null, 2)}\n`, args.on.has('overwrite'), io);
  const wrote = `wrote revision ${revision.id} to ${out}`;
  // A stream has no editable copy that a later push could read.
  if (isPipeOrDevice(out)) return print(say, args, { id, revision: revision.id, out }, wrote);
  const next = updateCommand(out, id, revision.id, args.values.workspace);
  return print(say, args, { id, revision: revision.id, out, next, ...shellField(next) }, [
    wrote,
    `to save your edits${shellNote(next)}: ${next}`,
  ]);
}

async function history(args: Args, io: CliIo, context: Context): Promise<number> {
  const id = documentId(args);
  const result = await context.store().revisions(id, { limit: 500 });
  if (!result.ok) throw refusal(result, LIST);
  const lines = result.revisions.map(
    (item) =>
      `${item.id}  ${item.at}  ${item.actor.kind}${item.message ? `  ${item.message}` : ''}`,
  );
  return print(io, args, { id, revisions: result.revisions }, lines);
}

async function diff(args: Args, io: CliIo, context: Context): Promise<number> {
  const id = documentId(args);
  const from = required(args, 1, 'a revision to compare from');
  const to = args.positional[2];
  const store = context.store();
  // History helps with a missing revision, not with a document that is closed.
  const next = async () =>
    (await store.find(id)) === undefined ? LIST : `ak-render docs cloud history ${quote(id)}`;
  const before = await store.load(id, { revision: from });
  if (!before.ok) throw refusal(before, await next());
  const after = await store.load(id, to === undefined ? {} : { revision: to });
  if (!after.ok) throw refusal(after, await next());
  const changes = diffSpecs(...identifiedPair(before.document.spec, after.document.spec));
  const lines = [
    ...changes.blocks.map((item) => `${item.kind} ${item.type} ${item.id}`),
    ...(changes.document.length > 0 ? [`document: ${changes.document.join(', ')}`] : []),
  ];
  return print(
    io,
    args,
    { id, from, to: after.document.revision.id, diff: changes },
    changes.same ? 'no differences' : lines,
  );
}

async function restore(args: Args, io: CliIo, context: Context): Promise<number> {
  const id = documentId(args);
  const revision = required(args, 1, 'a revision (see docs cloud history)');
  const store = context.store();
  const head = await store.find(id);
  if (head === undefined) {
    throw new Refusal('DOCUMENT_NOT_FOUND', 'this document is not available to you', LIST);
  }
  const result = await store.restore(id, { revision, baseRevision: String(head.head) });
  if (!result.ok) throw refusal(result, `ak-render docs cloud history ${quote(id)}`);
  const saved = result.document.revision.id;
  return print(
    io,
    args,
    { id, revision: saved, unchanged: result.unchanged },
    result.unchanged
      ? 'the newest revision already holds that content'
      : `restored revision ${revision} as revision ${saved}`,
  );
}

async function exportPage(args: Args, io: CliIo, context: Context): Promise<number> {
  const id = documentId(args);
  const out = args.values.out;
  if (out === undefined) throw usage('--out <file.html> is required');
  const editable = args.on.has('editable');
  const chosen = args.values.history ?? 'none';
  if (!editable && chosen !== 'none') {
    throw usage('--history needs --editable; a published copy never carries history');
  }
  const kind = editable ? 'editable' : 'published';
  const history = chosen === 'all' || chosen === 'none' ? chosen : chosen.split(',');
  const { html } = await cloudPages({ store: context.store() }).file(id, kind, history);
  const say = write(out, html, args.on.has('overwrite'), io);
  return print(
    say,
    args,
    { id, kind, out, bytes: Buffer.byteLength(html), history: chosen },
    `wrote the ${kind} copy to ${out}`,
  );
}

async function studio(args: Args, io: CliIo, context: Context): Promise<number> {
  const port = args.values.port ?? String(DEFAULT_DOCS_PORT);
  if (!/^\d{1,5}$/u.test(port) || Number(port) > 65_535) {
    throw usage('--port is an integer from 0 to 65535');
  }
  const store = context.store();
  // A wrong address or key is reported here, not inside the app.
  try {
    await store.list();
  } catch (error) {
    if (!(error instanceof CloudDocumentError) || !error.transient) throw error;
    throw new Refusal(
      error.code,
      `${error.message} Studio was not started; run this again once AK Cloud answers.`,
      `ak-render docs cloud studio --port ${port}`,
    );
  }
  let running: Awaited<ReturnType<typeof startDocsStudio>>;
  try {
    running = await startDocsStudio({
      port: Number(port),
      backend: createCloudBackend({
        store,
        draftScope: context.draftScope(),
        commandSuffix: following('ak-render docs cloud ', args.values.workspace).slice(
          'ak-render docs cloud '.length,
        ),
      }),
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    throw new Refusal(
      'PORT_IN_USE',
      `port ${port} is in use, perhaps by another Docs Studio`,
      'ak-render docs cloud studio --port 0',
    );
  }
  io.stdout(
    args.on.has('json')
      ? `${JSON.stringify({ ok: true, url: running.url, port: running.port })}\n`
      : `Docs Studio for your Cloud documents\n  ${running.url}\nPress Ctrl-C to stop.\n`,
  );
  const stop = () => {
    void running.close().then(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return 0;
}

interface Context {
  store: () => ReturnType<typeof createCloudDocumentStore>;
  draftScope: () => string;
}

export interface CloudCommandOverrides {
  variables?: Readonly<Record<string, string | undefined>>;
  fetch?: CloudFetch;
}

const ACTIONS: Record<Action, (args: Args, io: CliIo, context: Context) => Promise<number>> = {
  studio,
  list,
  push,
  pull,
  history,
  diff,
  restore,
  export: exportPage,
};

export async function runDocsCloudCommand(
  argv: readonly string[],
  io: CliIo,
  overrides: CloudCommandOverrides = {},
): Promise<number> {
  const [name, ...rest] = argv;
  const at = argv.indexOf('--workspace');
  const workspace = at === -1 ? undefined : argv[at + 1];
  let failureStream = io.stdout;
  const fail = (code: string, message: string, exit: number, next?: string) => {
    const command = next === undefined ? undefined : following(next, workspace);
    if (argv.includes('--json')) {
      failureStream(
        jsonLine({
          ok: false,
          code,
          message,
          ...(command ? { remediation: { command, ...shellField(command) } } : {}),
        }),
      );
    } else {
      io.stderr(
        `ak-render: ${plain(message)}\n${command ? `next${shellNote(command)}: ${plain(command)}\n` : ''}`,
      );
    }
    return exit;
  };
  const action = CLOUD_DOCS_ACTIONS.find((candidate) => candidate === name);
  if (action === undefined) {
    const forms = CLOUD_DOCS_ACTIONS.map(cloudDocsForm).join('; ');
    return fail('USAGE', `docs cloud needs an action: ${forms}`, 2, HELP);
  }
  try {
    const args = parse(rest);
    // A failed streamed write may have filled part of stdout or closed the
    // pipe. Never try to append a JSON error to those bytes.
    const out = args.values.out;
    if ((action === 'pull' || action === 'export') && out !== undefined && isStandardOutput(out))
      failureStream = io.stderr;
    return await ACTIONS[action](args, io, {
      store: () => {
        const client = createCloudDocumentsClient({
          ...cloudConfigFromEnv(overrides.variables),
          ...(overrides.fetch === undefined ? {} : { fetch: overrides.fetch }),
        });
        const workspaceId = args.values.workspace;
        return createCloudDocumentStore(client, workspaceId === undefined ? {} : { workspaceId });
      },
      // Keyed with the bearer, so it is one way and names no one.
      draftScope: () => {
        const { baseUrl, token } = cloudConfigFromEnv(overrides.variables);
        return createHmac('sha256', token)
          .update(`ak-render cloud drafts\n${baseUrl}`)
          .digest('hex')
          .slice(0, 32);
      },
    });
  } catch (error) {
    if (error instanceof Refusal) {
      const message =
        error.code === 'USAGE'
          ? `${error.message}. Usage: ${cloudDocsForm(action)}`
          : error.message;
      return fail(error.code, message, error.exit, error.next);
    }
    if (error instanceof CloudDocumentError) {
      const exit = error.code === 'CONFIG' ? 2 : 1;
      return fail(
        error.code,
        error.message,
        exit,
        error.code === 'DOC_NOT_FOUND' ? LIST : error.next,
      );
    }
    if (isRenderError(error)) return fail(error.code, error.message, 1);
    throw error;
  }
}
