/**
 * `ak-render canvas library`: make shared libraries, take them into designs,
 * move between releases and import tokens. Nothing changes a file in place: a
 * change is written to a new one, behind the same guards as the other commands.
 */
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyCommands } from '../../design/commands/apply.js';
import type { Command } from '../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import {
  DESIGN_EXTENSION,
  type DesignDocument,
  type InstanceNode,
  type LibraryNotice,
} from '../../design/types.js';
import {
  type CanvasIoCliFlags,
  type CanvasIoCliIo,
  CommandFailure,
  defaultOutput,
  deliver,
  kindOf,
  loadInput,
  refused,
  usage,
} from '../io/command.js';
import { designToText } from '../io/text-format.js';
import { sameFile } from '../io/write-file.js';
import { componentHash, hashOf } from '../library/hashes.js';
import {
  applyTokens,
  axesOf,
  canvasInstances,
  dropOrphaned,
  LIBRARY_EXTENSION,
  LIBRARY_ID,
  type Library,
  type LibraryFile,
  type LibraryPreview,
  type LibraryProblem,
  type Plan,
  type PlanOptions,
  packLibrary,
  parseLibrary,
  parseTokenSet,
  pinCommand,
  planLibrary,
  type ScanNote,
  scanTokens,
  switchVariant,
  type Terms,
  variantsOf,
} from '../library/index.js';
import { printable } from '../library/printable.js';

export const LIBRARY_USAGE = [
  'ak-render canvas library pack <design> --id <id> --release <n> [--name <text>] [--spdx <id>] [--license-name <text>] [--holder <text>] [--url <url>] [--components <ids>] [--out <file>] [--force] [--dry-run] [--json]',
  'ak-render canvas library status <design> [--json]',
  'ak-render canvas library preview <design> <library> [--components <ids>] [--rollback] [--discard-local-edits] [--take-tokens] [--keep-fonts] [--json]',
  'ak-render canvas library add|update|rollback <design> <library> [--components <ids>] [--discard-local-edits] [--take-tokens] [--keep-fonts] [--out <file>] [--force] [--dry-run] [--json]',
  'ak-render canvas library pin|unpin <design> <id> [--out <file>] [--force] [--dry-run] [--json]',
  'ak-render canvas library drop-orphaned <design> <instance> [--out <file>] [--force] [--dry-run] [--json]',
  'ak-render canvas library mode <design> <mode|none> [--out <file>] [--force] [--dry-run] [--json]',
  'ak-render canvas library variant <design> <instance> <axis=value>... [--out <file>] [--force] [--dry-run] [--json]',
  'ak-render canvas library scan-tokens <folder> [--out <file.json>] [--force] [--dry-run] [--json]',
  'ak-render canvas library apply-tokens <design> <tokens.json> [--replace] [--out <file>] [--force] [--dry-run] [--json]',
].join('\n  ');

interface Verb {
  /** How many names the verb takes; `-1` is two or more. */
  takes: number;
  options?: string[];
  values?: string[];
  writes?: boolean;
}

const PLAN_OPTIONS = ['--discard-local-edits', '--take-tokens', '--keep-fonts'];
const VERBS: Record<string, Verb> = {
  pack: {
    takes: 1,
    values: [
      '--id',
      '--release',
      '--name',
      '--spdx',
      '--license-name',
      '--holder',
      '--url',
      '--components',
    ],
    writes: true,
  },
  status: { takes: 1 },
  preview: { takes: 2, options: [...PLAN_OPTIONS, '--rollback'], values: ['--components'] },
  add: { takes: 2, options: PLAN_OPTIONS, values: ['--components'], writes: true },
  update: { takes: 2, options: PLAN_OPTIONS, values: ['--components'], writes: true },
  rollback: { takes: 2, options: PLAN_OPTIONS, values: ['--components'], writes: true },
  pin: { takes: 2, writes: true },
  unpin: { takes: 2, writes: true },
  mode: { takes: 2, writes: true },
  'drop-orphaned': { takes: 2, writes: true },
  variant: { takes: -1, writes: true },
  'scan-tokens': { takes: 1, writes: true },
  'apply-tokens': { takes: 2, options: ['--replace'], writes: true },
};

interface Asked {
  names: string[];
  options: Set<string>;
  values: Map<string, string>;
}

function readAsked(args: readonly string[], verb: Verb): Asked {
  const asked: Asked = { names: [], options: new Set(), values: new Map() };
  const options = [...(verb.options ?? []), ...(verb.writes ? ['--force'] : [])];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (!arg.startsWith('-')) asked.names.push(arg);
    else if (options.includes(arg)) asked.options.add(arg);
    else if (verb.values?.includes(arg)) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith('--')) throw usage(`${arg} needs a value`);
      asked.values.set(arg, value);
      i += 1;
    } else throw usage(`unknown option ${arg}`);
  }
  const enough = verb.takes < 0 ? asked.names.length > 2 : asked.names.length === verb.takes;
  if (!enough) throw usage('wrong number of arguments; see --help');
  return asked;
}

/** The text of a regular file of at most `limit` bytes. */
function readText(path: string, limit: number): string {
  const cannot = (why: string) =>
    new CommandFailure(1, 'READ_FAILED', `cannot read ${path}: ${why}`);
  try {
    if (!statSync(path).isFile()) throw cannot('it is not a file');
    const descriptor = openSync(path, 'r');
    try {
      const { size } = fstatSync(descriptor);
      if (size > limit)
        throw new CommandFailure(1, 'TOO_LARGE', `${path} is larger than ${limit} bytes`);
      const bytes = Buffer.alloc(size + 1);
      let length = 0;
      while (length <= size) {
        const read = readSync(descriptor, bytes, length, bytes.length - length, null);
        if (read === 0) break;
        length += read;
      }
      if (length > size) throw cannot('it changed while being read');
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    } finally {
      closeSync(descriptor);
    }
  } catch (error) {
    if (error instanceof CommandFailure) throw error;
    throw cannot(error instanceof Error ? error.message : String(error));
  }
}

function loadDesign(path: string): DesignDocument {
  const kind = kindOf(path);
  if (kind !== 'json' && kind !== 'yaml')
    throw usage(
      'the design must be a .akdesign, .json, .yaml or .yml file; import a package first',
    );
  return loadInput(path, kind).document;
}

/** Why the parser that takes libraries would not take what `pack` made. */
function refusedPack(problems: readonly LibraryProblem[]): CommandFailure {
  const errors = problems.filter((p) => p.severity === 'error');
  const [first] = errors;
  const more = errors.length > 1 ? ` (${errors.length - 1} more like this)` : '';
  const why =
    first?.code === 'DESIGN_UNKNOWN'
      ? 'this version does not know this field, and a library cannot carry it. Remove it from a copy of the design, or pack with the version of ak-render that wrote it'
      : first?.message;
  return new CommandFailure(
    1,
    first?.code ?? 'LIBRARY_INVALID',
    `${first?.path}: ${why}${more}. No file was written.`,
  );
}

/**
 * The text of a packed library, read the way `add` will read it, so that no file
 * is written that would not be taken.
 */
function readBack(file: LibraryFile): { text: string; library: Library } {
  const text = `${JSON.stringify(file, null, 2)}\n`;
  if (Buffer.byteLength(text) > DESIGN_LIMITS.sourceLength)
    throw new CommandFailure(
      1,
      'TOO_LARGE',
      `the library would be larger than ${DESIGN_LIMITS.sourceLength} bytes, the most that is read. Name fewer components with --components. No file was written.`,
    );
  const checked = parseLibrary(text);
  if (!checked.ok) throw refusedPack(checked.problems);
  return { text, library: checked.library };
}

function loadLibrary(path: string): { library: Library; warnings: string[] } {
  const result = parseLibrary(readText(path, DESIGN_LIMITS.sourceLength));
  if (!result.ok) {
    const first = result.problems.find((p) => p.severity === 'error') ?? result.problems[0];
    throw new CommandFailure(
      1,
      first?.code ?? 'LIBRARY_INVALID',
      `${path} was not read: ${first?.path}: ${first?.message}`,
    );
  }
  return {
    library: result.library,
    warnings: result.warnings.map((w) => `${w.path}: ${w.message}`),
  };
}

/** What one run found or did, for `--json` and for a person. */
interface Outcome {
  data: Record<string, unknown>;
  lines: string[];
  warnings: string[];
}

interface Run {
  asked: Asked;
  flags: CanvasIoCliFlags;
}

/** Write `bytes`, keeping the files the command read as they are. */
function save(
  { asked, flags }: Run,
  output: string,
  bytes: Uint8Array,
  input: string,
  others: readonly string[] = [],
): Record<string, unknown> {
  if (others.some((other) => resolve(other) === resolve(output) || sameFile(other, output)))
    throw new CommandFailure(
      1,
      'OUTPUT_IS_INPUT',
      `${output} is a file this command reads; name another file with --out`,
    );
  const dryRun = flags.dryRun === true;
  deliver(output, bytes, { input, force: asked.options.has('--force'), dryRun });
  return { output, bytes: bytes.length, dryRun };
}

const wrote = (saved: Record<string, unknown>) =>
  `${saved.dryRun ? 'Would write' : 'Wrote'} ${saved.output} (${saved.bytes} bytes)`;

/** Apply `commands` to the design and write it beside the input, never over it. */
function saveDesign(
  run: Run,
  input: string,
  doc: DesignDocument,
  commands: readonly Command[],
  others: readonly string[] = [],
): Record<string, unknown> {
  let next = doc;
  if (commands.length > 0) {
    const result = applyCommands(doc, commands);
    if (!result.ok)
      throw new CommandFailure(
        1,
        result.code,
        result.diagnostics?.find((d) => d.severity === 'error')?.message ?? result.message,
      );
    next = result.document;
  }
  const output = run.flags.out ?? defaultOutput(input, DESIGN_EXTENSION, 'updated');
  const kind = kindOf(output);
  if (kind !== 'json' && kind !== 'yaml')
    throw usage('--out must end in .akdesign, .json, .yaml or .yml');
  const written = designToText(next, kind);
  if (!written.ok) throw refused(written.diagnostics);
  return save(run, output, new TextEncoder().encode(written.text), input, others);
}

const list = (value: string | undefined): string[] | undefined =>
  value === undefined
    ? undefined
    : value
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);

function pack(run: Run): Outcome {
  const [input] = run.asked.names as [string];
  const value = (name: string) => run.asked.values.get(name);
  const id = value('--id');
  const release = Number(value('--release'));
  if (id === undefined || !LIBRARY_ID.test(id))
    throw usage('--id is needed: up to 32 letters, digits, "_", "." or "-"');
  if (!Number.isSafeInteger(release) || release < 1)
    throw usage('--release is needed: a whole number of 1 or more');
  const license = Object.fromEntries(
    [
      ['spdx', value('--spdx')],
      ['name', value('--license-name')],
      ['holder', value('--holder')],
      ['url', value('--url')],
    ].filter(([, v]) => v !== undefined),
  );
  const components = list(value('--components'));
  const name = value('--name');
  const packed = packLibrary(loadDesign(input), {
    id,
    release,
    ...(name === undefined ? {} : { name }),
    ...(Object.keys(license).length > 0 ? { license } : {}),
    ...(components ? { components } : {}),
  });
  if (!packed.ok) throw new CommandFailure(1, 'LIBRARY_INVALID', packed.message);
  const { text, library } = readBack(packed.file);
  const output = run.flags.out ?? defaultOutput(input, LIBRARY_EXTENSION, 'library');
  if (!output.toLowerCase().endsWith('.json')) throw usage('--out must end in .json');
  const saved = save(run, output, new TextEncoder().encode(text), input);
  const declared = packed.file.license?.spdx ?? packed.file.license?.name;
  return {
    data: {
      id,
      release,
      sha256: library.sha256,
      components: packed.file.children,
      assets: Object.keys(packed.file.assets ?? {}),
      ...saved,
    },
    lines: [
      wrote(saved),
      `Library ${id} release ${release}: ${packed.file.children.length} component(s)`,
      `Assets: ${some(
        Object.entries(packed.file.assets ?? {}).map(([asset, { family, name }]) =>
          printable((name ?? family) ? `${asset} (${name ?? family})` : asset),
        ),
      )}`,
    ],
    warnings: [
      ...(declared ? [] : ['the library declares no licence; give --spdx or --license-name']),
      ...packed.warnings,
    ],
  };
}

function status(run: Run): Outcome {
  const doc = loadDesign(run.asked.names[0] as string);
  const libraries = (doc.libraries ?? []).map((held) => {
    const edited = [
      ...held.components
        .filter((c) => componentHash(doc.nodes, c.id) !== c.hash)
        .map((c) => `component ${c.id}`),
      ...held.tokens
        .filter((t) => !doc.tokens?.[t.name] || hashOf(doc.tokens[t.name]) !== t.hash)
        .map((t) => `token ${t.name}`),
      ...held.assets
        .filter((a) => !doc.assets?.[a.id] || hashOf(doc.assets[a.id]) !== a.hash)
        .map((a) => `asset ${a.id}`),
    ];
    return {
      id: held.id,
      release: held.release,
      sha256: held.sha256,
      pinned: held.pinned === true,
      license: held.license?.spdx ?? held.license?.name ?? null,
      holder: held.license?.holder ?? null,
      notices: held.notices ?? [],
      components: held.components.length,
      edited,
    };
  });
  const instances = canvasInstances(doc).map((id) => {
    const node = doc.nodes[id] as InstanceNode;
    return {
      id,
      component: node.component,
      variants: Object.fromEntries(axesOf(variantsOf(doc, node.component))),
      orphaned: node.orphaned?.length ?? 0,
    };
  });
  return {
    data: { libraries, instances, mode: doc.mode ?? null },
    lines: [
      ...(libraries.length === 0 ? ['The design uses no library.'] : []),
      ...libraries.map(
        (l) =>
          `${l.id} release ${l.release}${l.pinned ? ' (pinned)' : ''}: ${l.components} component(s), licence ${l.license ?? 'missing'}${l.holder ? `, held by ${l.holder}` : ''}${l.edited.length > 0 ? `, ${l.edited.length} edited here` : ''}`,
      ),
      ...libraries.flatMap((l) => l.notices.map((notice) => noticeLine(l.id, notice))),
      ...instances
        .filter((i) => i.orphaned > 0 || Object.keys(i.variants).length > 0)
        .map((i) => {
          const axes = Object.entries(i.variants).map(([a, v]) => `${a}=${v.join('|')}`);
          const aside = i.orphaned > 0 ? `; ${i.orphaned} override(s) kept aside` : '';
          return `Instance ${i.id} shows ${i.component}${axes.length > 0 ? ` (${axes.join(', ')})` : ''}${aside}`;
        }),
      `Mode: ${doc.mode ?? 'none'}`,
    ],
    warnings: libraries
      .filter((l) => l.license === null)
      .map((l) => `library ${l.id} declares no licence`),
  };
}

const some = (items: readonly string[]): string =>
  items.length === 0
    ? 'none'
    : `${items.length} (${items.slice(0, 8).join(', ')}${items.length > 8 ? ', ...' : ''})`;

const termsText = (terms: Terms): string =>
  [terms.spdx ?? terms.name ?? 'none declared', terms.holder && `held by ${terms.holder}`]
    .filter(Boolean)
    .join(', ');

const noticeLine = (library: string, notice: LibraryNotice): string =>
  `${library} carries content of ${notice.library} release ${notice.release} under its own licence (${termsText(notice.license ?? {})}): ${some(notice.components)}`;

/** What the release does to the design's selected mode. */
function modeLines(p: LibraryPreview): string[] {
  if (p.restoredMode !== undefined) return [`the design goes back to the mode "${p.restoredMode}"`];
  if (p.droppedMode === undefined) return [];
  const tokens = p.fallbackTokens ?? [];
  const lost = tokens.length > 0 ? `: ${tokens.join(', ')} take their base values` : '';
  const cleared = p.modeCleared ? '; the design goes back to no mode' : '';
  return [`the mode "${p.droppedMode}" no longer comes from ${p.id}${lost}${cleared}`];
}

const WHY_INLINED = {
  'alias-cycle': 'its alias would loop through one of yours',
  'token-type': 'yours is of another type',
};

/** Arriving values written out, so the design's own tokens stay as they are. */
const inlinedLines = (p: LibraryPreview, called: (id: string) => string): string[] =>
  p.inlined.map(
    (e) =>
      `${e.token === undefined ? `token ${e.id}` : `${called(e.id)}, token ${e.token},`} takes the release's value: ${WHY_INLINED[e.reason]}`,
  );

const unlinkedLines = (p: LibraryPreview, called: (id: string) => string): string[] =>
  p.unlinked.map(
    ({ definition, layer, target }) =>
      `the link on ${called(layer)}${definition === undefined ? '' : ` in ${called(definition)}`} to ${called(target)} is removed: that layer is not in this release`,
  );

const unreturnedLines = (p: LibraryPreview): string[] =>
  p.unreturned.map(
    (name) =>
      `token ${name} keeps the value it has now: the one you had before the update is not recorded`,
  );

/** Why a rollback will not give back exactly what the design had then. */
const inexactLines = (p: LibraryPreview): string[] =>
  p.inexact.map((why) =>
    why === 'older-than-record'
      ? `release ${p.to} is older than the one update this design records, so it cannot be returned to exactly; this is an ordinary change to it`
      : '--take-tokens replaces your own tokens, so this is not an exact return',
  );

function describe(plan: Plan): Outcome {
  const p = plan.preview;
  const called = (id: string) => (p.names[id] ? `${p.names[id]} [${id}]` : id);
  const entries = (list: typeof p.changed.added) => list.map((e) => `${e.kind} ${called(e.id)}`);
  const refs = (list: typeof p.overrides.kept) =>
    list.map((o) => `${called(o.instance)}: ${called(o.at)}`);
  const lines = [
    `Library ${p.name ? `${p.name} [${p.id}]` : p.id}: ${p.from === undefined ? '' : `release ${p.from} -> `}release ${p.to} (${p.action})`,
    `Licence: ${termsText(p.license)}${p.license.was ? ` (was ${termsText(p.license.was)})` : ''}`,
    ...p.notices.map((notice) => noticeLine(p.id, notice)),
    `Added: ${some(entries(p.changed.added))}`,
    `Changed: ${some(entries(p.changed.modified))}`,
    `Removed: ${some(entries(p.changed.removed))}`,
    `Instances affected: ${some(p.affectedInstances.map(called))}, of ${p.instances}`,
    `Overrides: ${p.overrides.kept.length} kept, ${p.overrides.orphaned.length} orphaned, ${p.overrides.restored.length} restored`,
    ...refs(p.overrides.orphaned).map((o) => `  orphaned, kept aside: ${o}`),
    `Missing: ${some(p.missing.map((m) => `${m.kind} ${called(m.id)}: ${m.reason}`))}`,
    `Edited here: ${some(entries(p.localEdits))}`,
    `Your tokens kept: ${some(p.conflicts)}`,
    ...inexactLines(p),
    ...unreturnedLines(p),
    ...inlinedLines(p, called),
    ...unlinkedLines(p, called),
    ...modeLines(p),
    ...(plan.blocked ? [`Cannot apply: ${plan.blocked.message}`] : []),
  ];
  const warnings = [
    ...inexactLines(p),
    ...unreturnedLines(p),
    ...inlinedLines(p, called),
    ...unlinkedLines(p, called),
    ...p.missing.map((m) => `${m.kind} ${m.id} is missing (${m.reason})`),
    ...(p.license.declared ? [] : [`library ${p.id} declares no licence`]),
    ...(p.license.was ? [`library ${p.id}: the licence or holder changes`] : []),
    ...p.notices.map((notice) => noticeLine(p.id, notice)),
    ...modeLines(p),
    ...p.keptFonts.map((id) => `font ${id} is left out; the design keeps its own for that face`),
  ];
  return { data: { preview: p, blocked: plan.blocked ?? null }, lines, warnings };
}

function plan(run: Run, verb: 'preview' | 'add' | 'update' | 'rollback'): Outcome {
  const [input, path] = run.asked.names as [string, string];
  const doc = loadDesign(input);
  const { library, warnings } = loadLibrary(path);
  const held = doc.libraries?.some((entry) => entry.id === library.id) === true;
  if (verb === 'add' && held)
    throw new CommandFailure(1, 'IN_USE', `the design already uses "${library.id}"; use update`);
  if (verb === 'update' && !held)
    throw new CommandFailure(1, 'NOT_IN_USE', `the design does not use "${library.id}"; use add`);
  const components = list(run.asked.values.get('--components'));
  const options: PlanOptions = {
    ...(components ? { components } : {}),
    discardLocalEdits: run.asked.options.has('--discard-local-edits'),
    takeTokens: run.asked.options.has('--take-tokens'),
    rollback: verb === 'rollback' || run.asked.options.has('--rollback'),
    keepFonts: run.asked.options.has('--keep-fonts'),
  };
  const found = planLibrary(doc, library, options);
  const outcome = describe(found);
  outcome.warnings.unshift(...warnings);
  if (verb === 'preview') return outcome;
  if (found.blocked) {
    const hint = found.blocked.code === 'LOCAL_EDITS' ? ' (--discard-local-edits)' : '';
    throw new CommandFailure(1, found.blocked.code, `${found.blocked.message}${hint}`);
  }
  const unknown = found.preview.missing.filter((m) => m.reason === 'not-in-library');
  if (unknown.length > 0)
    throw new CommandFailure(
      1,
      'NOT_IN_LIBRARY',
      `the library has no component ${unknown.map((m) => `"${m.id}"`).join(', ')}`,
    );
  const saved = saveDesign(run, input, doc, found.commands, [path]);
  return {
    data: { ...outcome.data, ...saved },
    lines: [...outcome.lines, wrote(saved)],
    warnings: outcome.warnings,
  };
}

function pin(run: Run, pinned: boolean): Outcome {
  const [input, id] = run.asked.names as [string, string];
  const doc = loadDesign(input);
  const command = pinCommand(doc, id, pinned);
  if (!command)
    throw new CommandFailure(1, 'NOT_IN_USE', `the design does not use a library "${id}"`);
  const saved = saveDesign(run, input, doc, [command]);
  return {
    data: { id, pinned, ...saved },
    lines: [`${pinned ? 'Pinned' : 'Unpinned'} ${id}`, wrote(saved)],
    warnings: [],
  };
}

function drop(run: Run): Outcome {
  const [input, instance] = run.asked.names as [string, string];
  const doc = loadDesign(input);
  const command = dropOrphaned(doc, instance);
  if (!command)
    throw new CommandFailure(
      1,
      'NOTHING_KEPT',
      `"${instance}" is not an instance that keeps overrides aside; status lists those that do`,
    );
  const dropped = (doc.nodes[instance] as InstanceNode).orphaned?.length ?? 0;
  const saved = saveDesign(run, input, doc, [command]);
  return {
    data: { instance, dropped, ...saved },
    lines: [`Dropped ${dropped} override(s) kept aside by ${instance}`, wrote(saved)],
    warnings: [],
  };
}

function mode(run: Run): Outcome {
  const [input, name] = run.asked.names as [string, string];
  const doc = loadDesign(input);
  const chosen = name === 'none' ? null : name;
  const known = new Set(Object.values(doc.tokens ?? {}).flatMap((t) => Object.keys(t.modes ?? {})));
  if (chosen !== null && !known.has(chosen))
    throw new CommandFailure(
      1,
      'UNKNOWN_MODE',
      `no token has a mode "${chosen}"; known: ${[...known].sort().join(', ') || 'none'}`,
    );
  const saved = saveDesign(run, input, doc, [{ type: 'setMode', mode: chosen }]);
  return { data: { mode: chosen, ...saved }, lines: [wrote(saved)], warnings: [] };
}

function variant(run: Run): Outcome {
  const [input, instance, ...pairs] = run.asked.names as [string, string, ...string[]];
  const wanted = Object.fromEntries(
    pairs.map((pair) => {
      const at = pair.indexOf('=');
      if (at < 1) throw usage('a variant is chosen with axis=value');
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
  const doc = loadDesign(input);
  const found = switchVariant(doc, instance, wanted);
  if (!found.ok) throw new CommandFailure(1, 'NO_VARIANT', found.message);
  const saved = saveDesign(run, input, doc, found.commands);
  const { component, kept, orphaned, restored } = found;
  return {
    data: { instance, component, kept, orphaned, restored, ...saved },
    lines: [
      `${instance} shows ${component}: ${kept.length} override(s) kept, ${orphaned.length} orphaned, ${restored.length} restored`,
      wrote(saved),
    ],
    warnings: orphaned.map((at) => `override ${at} has no layer here; it is kept aside`),
  };
}

/** The first notes, and where the rest are. */
function noted(title: string, list: readonly ScanNote[], file: string): string[] {
  if (list.length === 0) return [];
  return [
    `${title}:`,
    ...list.slice(0, 10).map((n) => `  ${n.path}${n.name ? ` ${n.name}` : ''}: ${n.reason}`),
    ...(list.length > 10 ? [`  ... ${list.length - 10} more, listed in ${file}`] : []),
  ];
}

function scan(run: Run): Outcome {
  const [folder] = run.asked.names as [string];
  let found: ReturnType<typeof scanTokens>;
  const opened: string[] = [];
  try {
    found = scanTokens(folder, opened);
  } catch (error) {
    const why = (error as NodeJS.ErrnoException).code ?? (error as Error).message;
    throw new CommandFailure(1, 'READ_FAILED', `cannot scan ${folder}: ${why}`);
  }
  const output = run.flags.out ?? 'ak-tokens.json';
  if (!output.toLowerCase().endsWith('.json')) throw usage('--out must end in .json');
  const saved = save(
    run,
    output,
    new TextEncoder().encode(`${JSON.stringify(found, null, 2)}\n`),
    folder,
    opened,
  );
  const count = Object.keys(found.tokens).length;
  return {
    data: {
      tokens: count,
      unsupported: found.unsupported,
      converted: found.converted,
      skipped: found.skipped,
      ...saved,
    },
    lines: [
      wrote(saved),
      `${count} token(s), ${found.unsupported.length} unsupported file(s), ${found.skipped.length} entries left out`,
      ...noted('Converted', found.converted, output),
      ...noted('Left out', found.skipped, output),
      'Review the file, then apply it with `canvas library apply-tokens`.',
    ],
    warnings: found.unsupported.map((n) => `${n.path}: ${n.reason}`),
  };
}

function apply(run: Run): Outcome {
  const [input, path] = run.asked.names as [string, string];
  const doc = loadDesign(input);
  const parsed = parseTokenSet(readText(path, DESIGN_LIMITS.sourceLength));
  if (!parsed.ok) throw new CommandFailure(1, 'TOKENS_INVALID', `${path}: ${parsed.message}`);
  const found = applyTokens(doc, parsed.tokens, { replace: run.asked.options.has('--replace') });
  if (!found.ok) throw new CommandFailure(1, 'TOKENS_INVALID', `${path}: ${found.message}`);
  const { commands, added, replaced, kept, unchanged } = found.result;
  const saved = saveDesign(run, input, doc, commands, [path]);
  return {
    data: { added, replaced, kept, unchanged, ...saved },
    lines: [
      `Added: ${some(added)}`,
      `Replaced: ${some(replaced)}`,
      `Unchanged: ${unchanged.length}`,
      wrote(saved),
    ],
    warnings: kept.map(
      (name) => `token ${name} keeps the design's value; --replace takes the file's`,
    ),
  };
}

const RUNNERS: Record<string, (run: Run) => Outcome> = {
  pack,
  status,
  preview: (run) => plan(run, 'preview'),
  add: (run) => plan(run, 'add'),
  update: (run) => plan(run, 'update'),
  rollback: (run) => plan(run, 'rollback'),
  pin: (run) => pin(run, true),
  unpin: (run) => pin(run, false),
  mode,
  variant,
  'drop-orphaned': drop,
  'scan-tokens': scan,
  'apply-tokens': apply,
};

export function runLibrary(args: string[], io: CanvasIoCliIo, flags: CanvasIoCliFlags): number {
  const [name, ...rest] = args;
  const known = name !== undefined && Object.hasOwn(VERBS, name);
  const label = known ? `library ${name}` : 'library';
  try {
    if (!known)
      throw usage(
        `${name === undefined ? 'library needs a subcommand' : `unknown library subcommand "${name}"`}; known: ${Object.keys(VERBS).join(', ')}`,
      );
    const verb = VERBS[name] as Verb;
    const asked = readAsked(rest, verb);
    if (!verb.writes && (flags.out !== undefined || flags.dryRun))
      throw usage(`${name} writes nothing, so it takes no --out or --dry-run`);
    const outcome = (RUNNERS[name] as (run: Run) => Outcome)({ asked, flags });
    if (flags.json) {
      const report = { ok: true, action: name, ...outcome.data, warnings: outcome.warnings };
      io.stdout(`${JSON.stringify(report, null, 2)}\n`);
      return 0;
    }
    for (const warning of outcome.warnings) io.stderr(`warning: ${printable(warning)}\n`);
    io.stdout(`${outcome.lines.map(printable).join('\n')}\n`);
    return 0;
  } catch (error) {
    const known = error instanceof CommandFailure;
    const message = error instanceof Error ? error.message : String(error);
    const code = known ? error.code : 'FAILED';
    if (flags.json)
      io.stdout(
        `${JSON.stringify({ ok: false, error: { code, message }, diagnostics: known ? error.diagnostics : [] }, null, 2)}\n`,
      );
    else io.stderr(`ak-render: canvas ${printable(`${label}: ${message}`)}\n`);
    return known ? error.exit : 1;
  }
}
