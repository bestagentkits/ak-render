/** `ak-render canvas import`: turn a package, YAML or JSON file into a design file. */
import { resolve } from 'node:path';
import { DESIGN_EXTENSION } from '../../design/types.js';
import {
  type CanvasIoCliFlags,
  type CanvasIoCliIo,
  CommandFailure,
  kindOf,
  loadInput,
  readArgs,
  refused,
  runCommand,
  stem,
  usage,
} from '../io/command.js';
import { warning } from '../io/diagnostics.js';
import { designToText } from '../io/text-format.js';
import { type OutputProblem, outputProblem, writeOutput } from '../io/write-file.js';

export const IMPORT_USAGE =
  'ak-render canvas import <package.akdesign.zip|design.yaml|design.json> [--out <file.akdesign>] [--force] [--dry-run] [--json]';

/** Sources the restricted image import will read, once it exists. */
const NOT_YET = /\.(svg|png|jpe?g|webp)$/i;

export function refusal(path: string, problem: OutputProblem): CommandFailure {
  const [code, message] = {
    exists: ['OUTPUT_EXISTS', `${path} exists; pass --force to replace it`],
    'not-a-file': ['OUTPUT_NOT_A_FILE', `${path} is a link, folder or device`],
    'no-folder': ['OUTPUT_NO_FOLDER', `there is no folder to write ${path} in`],
  }[problem] as [string, string];
  return new CommandFailure(1, code, message);
}

export function runImport(args: string[], io: CanvasIoCliIo, flags: CanvasIoCliFlags): number {
  return runCommand('import', io, flags, () => {
    const { input, options } = readArgs(args, ['--force']);
    if (flags.format !== undefined)
      throw usage('canvas import takes no --format; the input name says what it is');
    if (NOT_YET.test(input))
      throw new CommandFailure(
        2,
        'FORMAT_UNAVAILABLE',
        'importing SVG, PNG, JPEG and WebP files is not available in this version',
      );
    const kind = kindOf(input);
    if (!kind) throw usage('the input must be a .zip, .yaml, .yml, .json or .akdesign file');
    const output = flags.out ?? `${stem(input)}${DESIGN_EXTENSION}`;
    if (!output.endsWith(DESIGN_EXTENSION)) throw usage(`--out must end in ${DESIGN_EXTENSION}`);
    if (flags.out === undefined && resolve(output) === resolve(input))
      throw usage('the input is already a design file; name another one with --out');
    const loaded = loadInput(input, kind);
    const written = designToText(loaded.document, 'json');
    if (!written.ok) throw refused(written.diagnostics);
    const bytes = new TextEncoder().encode(written.text);
    const force = options.has('--force');
    const problem = flags.dryRun ? outputProblem(output, force) : writeOutput(output, bytes, force);
    if (problem) throw refusal(output, problem);
    const warnings = [...loaded.diagnostics];
    if (loaded.history.length > 0)
      warnings.push(
        warning(
          'PACKAGE_HISTORY',
          'history',
          `${loaded.history.length} earlier version(s) in the package are not imported; a design file holds no history`,
        ),
      );
    return {
      action: 'import',
      input,
      output,
      format: 'akdesign',
      bytes: bytes.length,
      dryRun: flags.dryRun === true,
      history: { included: 0, leftOut: loaded.history.length },
      warnings,
    };
  });
}
