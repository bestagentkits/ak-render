/** `ak-render canvas export`: write a design as a package, YAML or JSON. */
import {
  type CanvasIoCliFlags,
  type CanvasIoCliIo,
  CommandFailure,
  type CommandReport,
  defaultOutput,
  deliver,
  endingOf,
  kindOf,
  loadInput,
  readArgs,
  refused,
  runCommand,
  usage,
} from '../io/command.js';
import { warning } from '../io/diagnostics.js';
import { DESIGN_PACKAGE_EXTENSION, writeDesignPackage } from '../io/package.js';
import { designToText } from '../io/text-format.js';
import { unusedWarning, withoutUnusedAssets } from '../io/unused-assets.js';

export const EXPORT_USAGE =
  'ak-render canvas export <design.akdesign|package.zip|design.yaml|design.json> [--format package|yaml|json] [--out <file>] [--include-history] [--force] [--dry-run] [--json]';

/** Visual formats, which need the renderer. */
const NOT_YET = ['svg', 'png', 'jpeg', 'jpg', 'webp', 'pdf', 'html', 'htm'];

const ENDINGS = { package: DESIGN_PACKAGE_EXTENSION, yaml: '.yaml', json: '.json' } as const;
type Format = keyof typeof ENDINGS;

function unavailable(format: string): CommandFailure {
  return new CommandFailure(
    2,
    'FORMAT_UNAVAILABLE',
    `${format} export is not available in this version; package, yaml and json are`,
  );
}

/** The format asked for by `--format`, by the ending of `--out`, or by both alike. */
function formatOf(flags: CanvasIoCliFlags): Format {
  const named = flags.format?.toLowerCase();
  const ending = flags.out?.toLowerCase().split('.').pop();
  for (const asked of [named, ending])
    if (asked !== undefined && NOT_YET.includes(asked)) throw unavailable(asked);
  if (named !== undefined && named !== 'package' && named !== 'yaml' && named !== 'json')
    throw usage('--format must be package, yaml or json');
  if (flags.out === undefined) return named ?? 'package';
  const told = endingOf(flags.out)?.kind;
  if (!told) throw usage('--out must end in .akdesign.zip, .zip, .yaml, .yml, .json or .akdesign');
  if (named !== undefined && named !== told)
    throw usage(`--out names a ${told} file and --format says ${named}`);
  return told;
}

export function runExport(args: string[], io: CanvasIoCliIo, flags: CanvasIoCliFlags): number {
  return runCommand('export', io, flags, (): CommandReport => {
    const { input, options } = readArgs(args, ['--force', '--include-history']);
    const format = formatOf(flags);
    const includeHistory = options.has('--include-history');
    if (includeHistory && format !== 'package') throw usage('history can only go into a package');
    const kind = kindOf(input);
    if (!kind) throw usage('the input must be a .akdesign, .zip, .yaml, .yml or .json file');
    const output = flags.out ?? defaultOutput(input, ENDINGS[format], 'export');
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
      const { document, left } = withoutUnusedAssets(loaded.document);
      const written = designToText(document, format);
      if (!written.ok) throw refused(written.diagnostics);
      bytes = new TextEncoder().encode(written.text);
      if (left > 0) warnings.push(unusedWarning(left));
    }
    const leftOut = loaded.history.length - included;
    if (leftOut > 0)
      warnings.push(
        warning('PACKAGE_HISTORY', 'history', `${leftOut} earlier version(s) are left out`),
      );
    const dryRun = flags.dryRun === true;
    deliver(output, bytes, { input, force: options.has('--force'), dryRun });
    return {
      action: 'export',
      input,
      output,
      format,
      bytes: bytes.length,
      dryRun,
      history: { included, leftOut },
      warnings,
    };
  });
}
