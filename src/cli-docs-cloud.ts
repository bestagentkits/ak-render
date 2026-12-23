/**
 * `ak-render docs cloud`: the only docs commands that use the network. The
 * address and token come from the environment. A spec is uploaded by `push`,
 * or by saving a Cloud document already open in Studio, and at no other time.
 * No command prompts; `--json` prints one object.
 */

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { CliIo } from './cli.js';
import { DEFAULT_DOCS_PORT } from './cli-docs.js';
import { cloudConfigFromEnv } from './cloud/cloud-config.js';
import { createCloudDocumentStore, localId } from './cloud/cloud-document-store.js';
import { type CloudFetch, createCloudDocumentsClient } from './cloud/cloud-documents-client.js';
import { CloudDocumentError } from './cloud/cloud-errors.js';
import { diffSpecs } from './document/block-diff.js';
import { prepareDocumentSpec } from './document/document-spec.js';
import type { StoreError } from './document/document-types.js';
import { isRenderError } from './errors.js';
import type { JsonValue } from './json.js';
import { compile } from './render/render.js';
import { cloudPages, createCloudBackend } from './studio/docs/docs-cloud-backend.js';
import { startDocsStudio } from './studio/docs/docs-studio-server.js';

const VALUES = ['workspace', 'port', 'out', 'history'] as const;
const SWITCHES = ['json', 'overwrite', 'editable', 'new'] as const;

export const CLOUD_DOCS_ACTIONS = [
  'studio',
  'list',
  'push',
  'pull',
  'history',
  'diff',
  'restore',
  'export',
] as const;
type Action = (typeof CLOUD_DOCS_ACTIONS)[number];

const HELP = 'ak-render docs --help';
const LIST = 'ak-render docs cloud list';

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

function print(io: CliIo, args: Args, json: Record<string, unknown>, text: string): number {
  io.stdout(args.on.has('json') ? `${JSON.stringify({ ok: true, ...json })}\n` : `${text}\n`);
  return 0;
}

function write(path: string, content: string, overwrite: boolean): void {
  try {
    writeFileSync(path, content, { encoding: 'utf8', flag: overwrite ? 'w' : 'wx' });
  } catch (error) {
    const exists = (error as NodeJS.ErrnoException).code === 'EEXIST';
    throw new Refusal(
      'IO_ERROR',
      exists
        ? `${path} already exists; pass --overwrite or choose another file`
        : `cannot write ${path}: ${(error as Error).message}`,
      undefined,
      2,
    );
  }
}

/** The local files a spec loads from beside itself; Cloud has nowhere to put them. */
function localReferences(spec: unknown): string[] {
  const found = new Set<string>();
  compile(spec as JsonValue, {
    localAssetCheck: (reference) => {
      found.add(reference);
      return 'found';
    },
  });
  return [...found];
}

async function push(args: Args, io: CliIo, context: Context): Promise<number> {
  const file = required(args, 0, 'a spec file');
  let source: string;
  try {
    source = readFileSync(file, 'utf8');
  } catch {
    throw new Refusal('IO_ERROR', `cannot read ${file}`, undefined, 2);
  }
  const prepared = prepareDocumentSpec(source);
  const check = `ak-render validate ${file}`;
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
  // The same content pushed again replays the first answer, so a push whose
  // reply was lost can simply be run again.
  const workspace = args.values.workspace ?? '';
  const idempotencyKey = args.on.has('new')
    ? randomUUID()
    : createHash('sha256').update(`push\n${workspace}\n${prepared.hash}`).digest('hex');
  const result = await context.store().create(prepared.spec, { idempotencyKey });
  if (!result.ok) throw refusal(result, check);
  if (/\.ya?ml$/iu.test(file)) {
    io.stderr(
      'note: Cloud keeps the spec as canonical JSON, so comments and formatting are not stored\n',
    );
  }
  const { id, revision } = result.document;
  return print(
    io,
    args,
    { id, revision: revision.id },
    `pushed ${file} to Cloud as ${id}, revision ${revision.id}`,
  );
}

async function list(args: Args, io: CliIo, context: Context): Promise<number> {
  const documents = await context.store().list();
  const lines = documents.map((item) => `${item.id}  rev ${item.head}  ${item.title}`);
  return print(
    io,
    args,
    { documents },
    documents.length === 0 ? 'no Cloud documents' : lines.join('\n'),
  );
}

const documentId = (args: Args) =>
  localId(required(args, 0, 'a document id (see docs cloud list)'));

async function pull(args: Args, io: CliIo, context: Context): Promise<number> {
  const id = documentId(args);
  const out = args.values.out;
  if (out === undefined) throw usage('--out <spec.json> is required');
  const loaded = await context.store().load(id);
  if (!loaded.ok) throw refusal(loaded, LIST);
  const { spec, revision } = loaded.document;
  write(out, `${JSON.stringify(spec, null, 2)}\n`, args.on.has('overwrite'));
  return print(
    io,
    args,
    { id, revision: revision.id, out },
    `wrote revision ${revision.id} to ${out}`,
  );
}

async function history(args: Args, io: CliIo, context: Context): Promise<number> {
  const id = documentId(args);
  const result = await context.store().revisions(id, { limit: 500 });
  if (!result.ok) throw refusal(result, LIST);
  const lines = result.revisions.map(
    (item) =>
      `${item.id}  ${item.at}  ${item.actor.kind}${item.message ? `  ${item.message}` : ''}`,
  );
  return print(io, args, { id, revisions: result.revisions }, lines.join('\n'));
}

async function diff(args: Args, io: CliIo, context: Context): Promise<number> {
  const id = documentId(args);
  const from = required(args, 1, 'a revision to compare from');
  const to = args.positional[2];
  const store = context.store();
  const next = `ak-render docs cloud history ${id}`;
  const before = await store.load(id, { revision: from });
  if (!before.ok) throw refusal(before, next);
  const after = await store.load(id, to === undefined ? {} : { revision: to });
  if (!after.ok) throw refusal(after, next);
  const changes = diffSpecs(before.document.spec, after.document.spec);
  const lines = [
    ...changes.blocks.map((item) => `${item.kind} ${item.type} ${item.id}`),
    ...(changes.document.length > 0 ? [`document: ${changes.document.join(', ')}`] : []),
  ];
  return print(
    io,
    args,
    { id, from, to: after.document.revision.id, diff: changes },
    changes.same ? 'no differences' : lines.join('\n'),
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
  if (!result.ok) throw refusal(result, `ak-render docs cloud history ${id}`);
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
  write(out, html, args.on.has('overwrite'));
  return print(
    io,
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
  await store.list();
  let running: Awaited<ReturnType<typeof startDocsStudio>>;
  try {
    running = await startDocsStudio({
      port: Number(port),
      backend: createCloudBackend({ store }),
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
  const fail = (code: string, message: string, exit: number, next?: string) => {
    if (argv.includes('--json')) {
      io.stdout(
        `${JSON.stringify({ ok: false, code, message, ...(next ? { remediation: { command: next } } : {}) })}\n`,
      );
    } else io.stderr(`ak-render: ${message}\n${next ? `next: ${next}\n` : ''}`);
    return exit;
  };
  const action = CLOUD_DOCS_ACTIONS.find((candidate) => candidate === name);
  if (action === undefined) {
    return fail('USAGE', `docs cloud needs one of ${CLOUD_DOCS_ACTIONS.join(', ')}`, 2, HELP);
  }
  try {
    const args = parse(rest);
    return await ACTIONS[action](args, io, {
      store: () => {
        const client = createCloudDocumentsClient({
          ...cloudConfigFromEnv(overrides.variables),
          ...(overrides.fetch === undefined ? {} : { fetch: overrides.fetch }),
        });
        const workspaceId = args.values.workspace;
        return createCloudDocumentStore(client, workspaceId === undefined ? {} : { workspaceId });
      },
    });
  } catch (error) {
    if (error instanceof Refusal) return fail(error.code, error.message, error.exit, error.next);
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
