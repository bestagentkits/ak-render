/** What `canvas import` and `canvas export` share: flags, bounded input and reports. */
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import type { DesignDocument } from '../../design/types.js';
import { DESIGN_EXTENSION } from '../../design/types.js';
import { type CanvasIoDiagnostic, firstError } from './diagnostics.js';
import { CANVAS_IO_LIMITS } from './limits.js';
import { DESIGN_PACKAGE_EXTENSION, type DesignHistoryEntry, readDesignPackage } from './package.js';
import { designFromText } from './text-format.js';

export interface CanvasIoCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export interface CanvasIoCliFlags {
  json: boolean;
  dryRun?: boolean | undefined;
  out?: string | undefined;
  format?: string | undefined;
}

export type InputKind = 'package' | 'yaml' | 'json';

/** A failure of the command: 2 for how it was asked, 1 for what happened. */
export class CommandFailure extends Error {
  constructor(
    readonly exit: 1 | 2,
    readonly code: string,
    message: string,
    readonly diagnostics: readonly CanvasIoDiagnostic[] = [],
  ) {
    super(message);
    this.name = 'CommandFailure';
  }
}

export const usage = (message: string) => new CommandFailure(2, 'USAGE', message);

/** A design that could not be written, with the diagnostic that says why. */
export function refused(diagnostics: readonly CanvasIoDiagnostic[]): CommandFailure {
  const first = firstError(diagnostics);
  return new CommandFailure(
    1,
    first?.code ?? 'DESIGN_INVALID',
    `${first?.path}: ${first?.message}`,
    diagnostics,
  );
}

/** The arguments the command line did not already take as flags. */
export function readArgs(args: readonly string[], allowed: readonly string[]) {
  const options = new Set<string>();
  const paths: string[] = [];
  for (const arg of args) {
    if (!arg.startsWith('-')) paths.push(arg);
    else if (allowed.includes(arg)) options.add(arg);
    else throw usage(`unknown option ${arg}`);
  }
  const [input, ...extra] = paths;
  if (input === undefined || extra.length > 0) throw usage('exactly one input file is needed');
  return { input, options };
}

export function kindOf(path: string): InputKind | undefined {
  const name = basename(path).toLowerCase();
  if (name.endsWith('.zip')) return 'package';
  if (name.endsWith('.yaml') || name.endsWith('.yml')) return 'yaml';
  if (name.endsWith('.json') || name.endsWith(DESIGN_EXTENSION)) return 'json';
  return undefined;
}

/** The input's name without its design or package ending, to name an output after. */
export function stem(path: string): string {
  const lower = path.toLowerCase();
  for (const ending of [
    DESIGN_PACKAGE_EXTENSION,
    DESIGN_EXTENSION,
    '.zip',
    '.yaml',
    '.yml',
    '.json',
  ])
    if (lower.endsWith(ending) && basename(path).length > ending.length)
      return path.slice(0, -ending.length);
  return path;
}

/** The bytes of a regular file of at most `limit`, decided before reading. */
function readBounded(path: string, limit: number): Buffer {
  const cannot = (why: string) =>
    new CommandFailure(1, 'READ_FAILED', `cannot read ${path}: ${why}`);
  try {
    // Opening a pipe would wait for a writer, so look first.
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
      return bytes.subarray(0, length);
    } finally {
      closeSync(descriptor);
    }
  } catch (error) {
    if (error instanceof CommandFailure) throw error;
    throw cannot(error instanceof Error ? error.message : String(error));
  }
}

export interface LoadedDesign {
  document: DesignDocument;
  history: DesignHistoryEntry[];
  diagnostics: CanvasIoDiagnostic[];
}

export function loadInput(path: string, kind: InputKind): LoadedDesign {
  const limit = kind === 'package' ? CANVAS_IO_LIMITS.packageBytes : CANVAS_IO_LIMITS.documentBytes;
  const bytes = readBounded(path, limit);
  const invalid = (diagnostics: readonly CanvasIoDiagnostic[]) => {
    const first = firstError(diagnostics);
    return new CommandFailure(
      1,
      first?.code ?? 'DESIGN_INVALID',
      `${path} was not read: ${first?.path}: ${first?.message}`,
      diagnostics,
    );
  };
  if (kind === 'package') {
    const read = readDesignPackage(bytes);
    if (!read.ok) throw invalid(read.diagnostics);
    return read;
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new CommandFailure(1, 'DESIGN_PARSE', `${path} is not UTF-8 text`);
  }
  const parsed = designFromText(text, kind);
  if (!parsed.ok) throw invalid(parsed.diagnostics);
  return { document: parsed.document, history: [], diagnostics: parsed.diagnostics };
}

export interface CommandReport {
  action: 'import' | 'export';
  input: string;
  output: string;
  format: 'package' | 'json' | 'yaml' | 'akdesign';
  bytes: number;
  dryRun: boolean;
  history: { included: number; leftOut: number };
  warnings: CanvasIoDiagnostic[];
}

/** Run a command body and print what it did, or why not. */
export function runCommand(
  name: string,
  io: CanvasIoCliIo,
  flags: CanvasIoCliFlags,
  body: () => CommandReport,
): number {
  try {
    const report = body();
    if (flags.json) {
      io.stdout(`${JSON.stringify({ ok: true, ...report }, null, 2)}\n`);
      return 0;
    }
    for (const { path, message } of report.warnings) io.stderr(`warning: ${path}: ${message}\n`);
    io.stdout(
      `${report.dryRun ? 'Would write' : 'Wrote'} ${report.output} (${report.format}, ${report.bytes} bytes)\n`,
    );
    return 0;
  } catch (error) {
    const known = error instanceof CommandFailure;
    const message = error instanceof Error ? error.message : String(error);
    const code = known ? error.code : 'FAILED';
    if (flags.json)
      io.stdout(
        `${JSON.stringify({ ok: false, error: { code, message }, diagnostics: known ? error.diagnostics : [] }, null, 2)}\n`,
      );
    else io.stderr(`ak-render: canvas ${name}: ${message}\n`);
    return known ? error.exit : 1;
  }
}
