/** `ak-render canvas export`: write a design as a package, YAML or JSON. */
import {
  type CanvasIoCliFlags,
  type CanvasIoCliIo,
  CommandFailure,
  type CommandReport,
  kindOf,
  loadInput,
  readArgs,
  refused,
  runCommand,
  stem,
  usage,
} from '../io/command.js';
import { warning } from '../io/diagnostics.js';
import { DESIGN_PACKAGE_EXTENSION, writeDesignPackage } from '../io/package.js';
import { designToText } from '../io/text-format.js';
import { outputProblem, writeOutput } from '../io/write-file.js';
import { refusal } from './import.js';

export const EXPORT_USAGE =
  'ak-render canvas export <design.akdesign> [--format package|yaml|json] [--out <file>] [--include-history] [--force] [--dry-run] [--json]';

/** Visual formats, which need the renderer. */
const NOT_YET = ['svg', 'png', 'jpeg', 'jpg', 'webp', 'pdf', 'html', 'htm'];

const ENDINGS = { package: DESIGN_PACKAGE_EXTENSION, yaml: '.yaml', json: '.json' } as const;
type Format = keyof typeof ENDINGS;

function formatOf(flags: CanvasIoCliFlags): Format {
  const ending = flags.out?.toLowerCase().split('.').pop();
  const named = flags.format?.toLowerCase();
  const asked = named ?? (ending !== undefined && NOT_YET.includes(ending) ? ending : undefined);
  if (asked !== undefined && NOT_YET.includes(asked))
    throw new CommandFailure(
      2,
      'FORMAT_UNAVAILABLE',
      `${asked} export is not available in this version; package, yaml and json are`,
    );
  if (named !== undefined) {
    if (named !== 'package' && named !== 'yaml' && named !== 'json')
      throw usage('--format must be package, yaml or json');
    return named;
  }
  if (ending === 'yaml' || ending === 'yml') return 'yaml';
  return ending === 'json' || ending === 'akdesign' ? 'json' : 'package';
}

export function runExport(args: string[], io: CanvasIoCliIo, flags: CanvasIoCliFlags): number {
  return runCommand('export', io, flags, (): CommandReport => {
    const { input, options } = readArgs(args, ['--force', '--include-history']);
    const format = formatOf(flags);
    const includeHistory = options.has('--include-history');
    if (includeHistory && format !== 'package')
      throw usage('--include-history needs --format package');
    const kind = kindOf(input);
    if (!kind) throw usage('the input must be a .akdesign, .zip, .yaml, .yml or .json file');
    const output = flags.out ?? `${stem(input)}${ENDINGS[format]}`;
    const loaded = loadInput(input, kind);
    const warnings = [...loaded.diagnostics];
    let bytes: Uint8Array;
    let included = 0;
    if (format === 'package') {
      const written = writeDesignPackage(loaded.document, {
        history: loaded.history,
        includeHistory,
      });
      if (!written.ok) throw refused(written.diagnostics);
      bytes = written.bytes;
      included = written.revisions;
      // The writer's warnings repeat those of reading.
      const seen = new Set(warnings.map((w) => `${w.path}|${w.message}`));
      warnings.push(...written.diagnostics.filter((w) => !seen.has(`${w.path}|${w.message}`)));
      if (includeHistory && included === 0)
        warnings.push(
          warning('PACKAGE_HISTORY', 'history', 'the input carries no earlier version to include'),
        );
    } else {
      const written = designToText(loaded.document, format);
      if (!written.ok) throw refused(written.diagnostics);
      bytes = new TextEncoder().encode(written.text);
    }
    const force = options.has('--force');
    const problem = flags.dryRun ? outputProblem(output, force) : writeOutput(output, bytes, force);
    if (problem) throw refusal(output, problem);
    return {
      action: 'export',
      input,
      output,
      format,
      bytes: bytes.length,
      dryRun: flags.dryRun === true,
      history: { included, leftOut: loaded.history.length - included },
      warnings,
    };
  });
}
