/** What `canvas import` and `canvas export` share: flags, bounded input and reports. */
import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { DesignDocument } from '../../design/types.js';
import { DESIGN_EXTENSION } from '../../design/types.js';
import { type CanvasIoDiagnostic, firstError } from './diagnostics.js';
import { CANVAS_IO_LIMITS, SMALLER } from './limits.js';
import { DESIGN_PACKAGE_EXTENSION, type DesignVersion, readDesignPackage } from './package.js';
import { designFromText } from './text-format.js';
import {
  type OutputProblem,
  outputProblem,
  placeStaged,
  probeFolder,
  sameFile,
  writeOutput,
} from './write-file.js';

export interface CanvasIoCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export interface CanvasIoCliFlags {
  json: boolean;
  dryRun?: boolean | undefined;
  out?: string | undefined;
  format?: string | undefined;
  /** Read by the visual formats. */
  frame?: string | undefined;
  scale?: string | undefined;
  timeout?: string | undefined;
  chromium?: string | undefined;
}

export type InputKind = 'package' | 'yaml' | 'json';

/** A failure of the command: 2 for how it was asked, 1 for what happened. */
export class CommandFailure extends Error {
  constructor(
    readonly exit: 1 | 2,
    readonly code: string,
    message: string,
    readonly diagnostics: readonly CanvasIoDiagnostic[] = [],
    /** More of the error for a JSON answer. */
    readonly details: Readonly<Record<string, unknown>> = {},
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

const ENDINGS = [
  [DESIGN_PACKAGE_EXTENSION, 'package'],
  [DESIGN_EXTENSION, 'json'],
  ['.zip', 'package'],
  ['.yaml', 'yaml'],
  ['.yml', 'yaml'],
  ['.json', 'json'],
] as const;

/** What a file name says the file holds. */
export function endingOf(path: string): { ending: string; kind: InputKind } | undefined {
  const lower = path.toLowerCase();
  const found = ENDINGS.find(([ending]) => lower.endsWith(ending));
  return found && { ending: path.slice(path.length - found[0].length), kind: found[1] };
}

/**
 * The name an output gets when none is given: the input's with another ending,
 * and never the input itself.
 */
export function defaultOutput(input: string, ending: string, instead: string): string {
  const found = endingOf(input)?.ending ?? '';
  const base =
    basename(input).length > found.length ? input.slice(0, -found.length || undefined) : input;
  const named = (path: string) => {
    // What a filesystem takes: NTFS counts UTF-16 units, the others bytes.
    const name = basename(path);
    if ((process.platform === 'win32' ? name.length : Buffer.byteLength(name)) > 255)
      throw new CommandFailure(
        1,
        'OUTPUT_NAME_TOO_LONG',
        'the output name made from the input name is too long; name one with --out',
      );
    return path;
  };
  const output = named(`${base}${ending}`);
  return resolve(output) === resolve(input) || sameFile(output, input)
    ? named(`${base}.${instead}${ending}`)
    : output;
}

const PROBLEMS: Record<OutputProblem, [string, (path: string) => string]> = {
  'is-input': [
    'OUTPUT_IS_INPUT',
    (path) =>
      `${path} is the input file, which is never written over; name another file with --out`,
  ],
  exists: ['OUTPUT_EXISTS', (path) => `${path} already exists; name another file with --out`],
  'not-a-file': [
    'OUTPUT_NOT_A_FILE',
    (path) => `${path} is a link, folder or device; name a plain file with --out`,
  ],
  'no-folder': [
    'OUTPUT_NO_FOLDER',
    (path) => `there is no folder to write ${path} in; make it or name another with --out`,
  ],
};

/** Run a step that writes `output`, and say why when it cannot. */
function writing(output: string, step: () => OutputProblem | undefined): void {
  let problem: OutputProblem | undefined;
  try {
    problem = step();
  } catch (error) {
    // The system's message names the temporary file, so only its code is shown.
    const why = (error as NodeJS.ErrnoException).code ?? 'the write failed';
    throw new CommandFailure(
      1,
      'OUTPUT_NOT_WRITTEN',
      `cannot write ${output} (${why}); name a file in a folder you can write to with --out`,
    );
  }
  if (problem) {
    const [code, message] = PROBLEMS[problem];
    throw new CommandFailure(1, code, message(output));
  }
}

/** Write the output, or in a dry run find out whether it could be written. */
export function deliver(
  output: string,
  bytes: Uint8Array,
  options: { input: string; force: boolean; dryRun: boolean },
): void {
  const { input, force, dryRun } = options;
  writing(output, () => {
    if (!dryRun) return writeOutput(output, bytes, force, input);
    const problem = outputProblem(output, force, input);
    if (!problem) probeFolder(output);
    return problem;
  });
}

/** Move a finished file made beside `output` into place, by the rules of `deliver`. */
export function deliverStaged(
  staged: string,
  output: string,
  options: { input: string; force: boolean },
): void {
  const { input, force } = options;
  writing(output, () => outputProblem(output, force, input) ?? placeStaged(staged, output, force));
}

/** A package may be over the limit only because of its history, which can be left out. */
const PACKAGE_STEP =
  'export it again from the design without --include-history, or split the design into several designs';

/** The bytes of a regular file of at most `limit`, decided before reading. */
function readBounded(path: string, limit: number, step: string): Buffer {
  const cannot = (why: string) =>
    new CommandFailure(1, 'READ_FAILED', `cannot read ${path}: ${why}`);
  try {
    // Opening a pipe would wait for a writer, so look first.
    if (!statSync(path).isFile()) throw cannot('it is not a file');
    const descriptor = openSync(path, 'r');
    try {
      const { size } = fstatSync(descriptor);
      if (size > limit)
        throw new CommandFailure(
          1,
          'TOO_LARGE',
          `${path} is larger than the ${limit} bytes this command reads; ${step}`,
        );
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
  history: DesignVersion[];
  diagnostics: CanvasIoDiagnostic[];
}

export function loadInput(path: string, kind: InputKind): LoadedDesign {
  const limit = kind === 'package' ? CANVAS_IO_LIMITS.packageBytes : CANVAS_IO_LIMITS.documentBytes;
  const bytes = readBounded(path, limit, kind === 'package' ? PACKAGE_STEP : SMALLER);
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
  format: 'package' | 'json' | 'yaml' | 'akdesign' | 'editable-html';
  bytes: number;
  dryRun: boolean;
  history: { included: number; leftOut: number };
  warnings: CanvasIoDiagnostic[];
}

/** Print why a command failed and give its exit code. */
export function reportFailure(
  name: string,
  io: CanvasIoCliIo,
  flags: CanvasIoCliFlags,
  error: unknown,
): number {
  const known = error instanceof CommandFailure;
  const message = error instanceof Error ? error.message : String(error);
  const code = known ? error.code : 'FAILED';
  if (flags.json)
    io.stdout(
      `${JSON.stringify({ ok: false, error: { code, message, ...(known ? error.details : {}) }, diagnostics: known ? error.diagnostics : [] }, null, 2)}\n`,
    );
  else io.stderr(`ak-render: canvas ${name}: ${message}\n`);
  return known ? error.exit : 1;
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
    return reportFailure(name, io, flags, error);
  }
}
