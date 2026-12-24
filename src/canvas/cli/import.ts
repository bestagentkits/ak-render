/** `ak-render canvas import`: turn a package, YAML or JSON file into a design file. */
import { DESIGN_EXTENSION } from '../../design/types.js';
import {
  type CanvasIoCliFlags,
  type CanvasIoCliIo,
  CommandFailure,
  defaultOutput,
  deliver,
  kindOf,
  loadInput,
  readArgs,
  refused,
  runCommand,
  usage,
} from '../io/command.js';
import { warning } from '../io/diagnostics.js';
import { designToText } from '../io/text-format.js';

export const IMPORT_USAGE =
  'ak-render canvas import <package.akdesign.zip|design.yaml|design.json> [--out <file.akdesign>] [--force] [--dry-run] [--json]';

/** Sources the restricted image import will read, once it exists. */
const NOT_YET = /\.(svg|png|jpe?g|webp)$/i;

export function runImport(args: string[], io: CanvasIoCliIo, flags: CanvasIoCliFlags): number {
  return runCommand('import', io, flags, () => {
    const { input, options } = readArgs(args, ['--force']);
    if (flags.format !== undefined)
      throw usage('canvas import takes no --format; the input name says what it is');
    if (flags.frame !== undefined) throw usage('canvas import takes no --frame');
    if (NOT_YET.test(input))
      throw new CommandFailure(
        2,
        'FORMAT_UNAVAILABLE',
        'importing SVG, PNG, JPEG and WebP files is not available in this version',
      );
    const kind = kindOf(input);
    if (!kind) throw usage('the input must be a .zip, .yaml, .yml, .json or .akdesign file');
    const output = flags.out ?? defaultOutput(input, DESIGN_EXTENSION, 'imported');
    if (!output.endsWith(DESIGN_EXTENSION)) throw usage(`--out must end in ${DESIGN_EXTENSION}`);
    const loaded = loadInput(input, kind);
    const written = designToText(loaded.document, 'json');
    if (!written.ok) throw refused(written.diagnostics);
    const bytes = new TextEncoder().encode(written.text);
    const dryRun = flags.dryRun === true;
    deliver(output, bytes, { input, force: options.has('--force'), dryRun });
    const warnings = [...loaded.diagnostics];
    const leftOut = loaded.history.length;
    if (leftOut > 0)
      warnings.push(
        warning(
          'PACKAGE_HISTORY',
          'history',
          `${leftOut} earlier version(s) in the package are not imported; a design file holds no history`,
        ),
      );
    return {
      action: 'import',
      input,
      output,
      format: 'akdesign',
      bytes: bytes.length,
      dryRun,
      history: { included: 0, leftOut },
      warnings,
    };
  });
}
