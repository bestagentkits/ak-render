/**
 * `ak-render canvas export`: write a design as a package, YAML or JSON, or one
 * of its frames as SVG, PNG, JPEG, PDF or HTML.
 */
import {
  type CanvasIoCliFlags,
  type CanvasIoCliIo,
  CommandFailure,
  type CommandReport,
  defaultOutput,
  deliver,
  deliverStaged,
  endingOf,
  kindOf,
  loadInput,
  readArgs,
  refused,
  reportFailure,
  runCommand,
  usage,
} from '../io/command.js';
import { warning } from '../io/diagnostics.js';
import type { VisualFormat } from '../io/export-frame.js';
import { DESIGN_PACKAGE_EXTENSION, writeDesignPackage } from '../io/package.js';
import { designToText } from '../io/text-format.js';
import { unusedWarning, withoutUnusedAssets } from '../io/unused-assets.js';

export const EXPORT_USAGE =
  'ak-render canvas export <design.akdesign|package.zip|design.yaml|design.json> [--format package|yaml|json] [--out <file>] [--include-history] [--force] [--dry-run] [--json]\n  ak-render canvas export <design> --format editable-html [--out <file.html>] [--force] [--dry-run] [--json]\n  ak-render canvas export <design> --format svg|png|jpeg|pdf|html [--frame <id|name>] [--out <file>] [--scale <1-3>] [--timeout <ms>] [--chromium <path>] [--force] [--dry-run] [--json]';

const PICTURES: Record<string, VisualFormat> = {
  svg: 'svg',
  png: 'png',
  jpeg: 'jpeg',
  jpg: 'jpeg',
  pdf: 'pdf',
  html: 'html',
  htm: 'html',
};

const ENDINGS = { package: DESIGN_PACKAGE_EXTENSION, yaml: '.yaml', json: '.json' } as const;
type Format = keyof typeof ENDINGS;

const FORMATS = 'package, yaml, json, svg, png, jpeg, pdf, html or editable-html';

const ending = (path: string | undefined) => /\.([^./\\]*)$/.exec(path?.toLowerCase() ?? '')?.[1];

/** The visual format asked for by `--format`, by the ending of `--out`, or by both alike. */
function pictureOf(flags: CanvasIoCliFlags): VisualFormat | undefined {
  const named = flags.format?.toLowerCase();
  const out = ending(flags.out);
  if (named === 'webp' || (named === undefined && out === 'webp'))
    throw new CommandFailure(
      2,
      'FORMAT_UNAVAILABLE',
      'webp export is not available; export png or jpeg',
    );
  const asked = named !== undefined && Object.hasOwn(PICTURES, named) ? PICTURES[named] : undefined;
  const told = out !== undefined && Object.hasOwn(PICTURES, out) ? PICTURES[out] : undefined;
  if (named === undefined) return told;
  if (asked === undefined && !['package', 'yaml', 'json'].includes(named))
    throw usage(`--format must be ${FORMATS}`);
  if (flags.out !== undefined && (asked !== undefined || told !== undefined) && asked !== told)
    throw usage(
      `--out must end in the format --format names; give --out a .${asked ?? named} name or leave one of the two out`,
    );
  return asked;
}

/** The package or text format asked for. */
function formatOf(flags: CanvasIoCliFlags): Format {
  const named = flags.format?.toLowerCase();
  if (named !== undefined && named !== 'package' && named !== 'yaml' && named !== 'json')
    throw usage(`--format must be ${FORMATS}`);
  if (flags.out === undefined) return named ?? 'package';
  const told = endingOf(flags.out)?.kind;
  if (!told)
    throw usage(
      '--out must end in .akdesign.zip, .zip, .yaml, .yml, .json, .akdesign, .svg, .png, .jpg, .jpeg, .pdf or .html',
    );
  if (named !== undefined && named !== told)
    throw usage(`--out names a ${told} file and --format says ${named}`);
  return told;
}

function numberFlag(
  value: string | undefined,
  name: string,
  range: { min: number; max: number; whole: boolean },
): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  const { min, max, whole } = range;
  const grain = whole ? 1 : 1000;
  if (
    !(number >= min && number <= max) ||
    Math.abs(number * grain - Math.round(number * grain)) > 1e-9
  )
    throw usage(
      `${name} must be a ${whole ? 'whole number' : 'number with at most three decimals'} from ${min} to ${max}`,
    );
  return number;
}

async function exportPicture(
  args: string[],
  io: CanvasIoCliIo,
  flags: CanvasIoCliFlags,
  format: VisualFormat,
): Promise<number> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  try {
    const { input, options } = readArgs(args, ['--force', '--include-history']);
    if (options.has('--include-history')) throw usage('--include-history goes with a package only');
    const raster = format === 'png' || format === 'jpeg';
    const browser = raster || format === 'pdf';
    if (flags.scale !== undefined && !raster) throw usage('--scale goes with png and jpeg');
    if ((flags.timeout !== undefined || flags.chromium !== undefined) && !browser)
      throw usage('--timeout and --chromium go with png, jpeg and pdf');
    const scale = numberFlag(flags.scale, '--scale', { min: 1, max: 3, whole: false });
    const timeoutMs = numberFlag(flags.timeout, '--timeout', {
      min: 1,
      max: 600_000,
      whole: true,
    });
    const kind = kindOf(input);
    if (!kind) throw usage('the input must be a .akdesign, .zip, .yaml, .yml or .json file');
    const output =
      flags.out ?? defaultOutput(input, `.${format === 'jpeg' ? 'jpg' : format}`, 'export');
    const loaded = loadInput(input, kind);
    const force = options.has('--force');
    const dryRun = flags.dryRun === true;
    // The renderer and its fonts are only loaded for the formats that draw.
    const [{ exportFrame }, { ExportRefusal }] = await Promise.all([
      import('../io/export-visual.js'),
      import('../io/export-frame.js'),
    ]);
    for (const signal of signals) process.on(signal, stop);
    let done: Awaited<ReturnType<typeof exportFrame>>;
    try {
      done = await exportFrame(
        {
          document: loaded.document,
          frame: flags.frame,
          format,
          ...(scale === undefined ? {} : { scale }),
          timeoutMs,
          executablePath: flags.chromium,
          signal: controller.signal,
        },
        output,
        {
          check: (path) => deliver(path, new Uint8Array(), { input, force, dryRun: true }),
          place: (staged, path) => deliverStaged(staged, path, { input, force }),
        },
        dryRun,
      );
    } catch (error) {
      if (error instanceof ExportRefusal) {
        // Which frame was meant is for whoever asked to say.
        const asked = ['FRAME_NEEDED', 'FRAME_NOT_FOUND', 'FRAME_AMBIGUOUS'].includes(error.code);
        throw new CommandFailure(
          asked ? 2 : 1,
          error.code,
          error.message,
          [],
          error.frames ? { frames: error.frames } : {},
        );
      }
      throw error;
    }
    const warnings = [...loaded.diagnostics, ...done.warnings];
    const counts = { editable: 0, converted: 0, rasterized: 0, omitted: 0 };
    for (const layer of done.report.layers) counts[layer.outcome] += 1;
    if (flags.json) {
      io.stdout(
        `${JSON.stringify(
          {
            ok: true,
            action: 'export',
            input,
            output,
            format,
            frame: done.frameId,
            ...(done.bytes === undefined ? {} : { bytes: done.bytes }),
            ...(done.picture ? { picture: done.picture } : {}),
            dryRun,
            reportFile: done.reportFile,
            report: done.report,
            warnings,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    for (const { path, message } of warnings) io.stderr(`warning: ${path}: ${message}\n`);
    const size = done.bytes === undefined ? '' : `, ${done.bytes} bytes`;
    const layers = Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(([outcome, count]) => `${count} ${outcome}`)
      .join(', ');
    io.stdout(
      `${dryRun ? 'Would write' : 'Wrote'} ${output} (${format}${size})\n${dryRun ? 'Would write' : 'Wrote'} ${done.reportFile} (layers: ${layers})\n`,
    );
    return 0;
  } catch (error) {
    return reportFailure('export', io, flags, error);
  } finally {
    for (const signal of signals) process.removeListener(signal, stop);
  }
}

/** A private copy must always be an explicit choice. An .html extension
 * alone continues to mean a clean published frame. */
async function exportEditable(args: string[], io: CanvasIoCliIo, flags: CanvasIoCliFlags) {
  const { compileEditableCanvas } = await import('../offline/compile.js');
  return runCommand('export', io, flags, () => {
    const { input, options } = readArgs(args, ['--force']);
    if (
      flags.frame !== undefined ||
      flags.scale !== undefined ||
      flags.timeout !== undefined ||
      flags.chromium !== undefined
    )
      throw usage(
        'editable-html carries the whole design. Omit --frame, --scale, --timeout and --chromium.',
      );
    const kind = kindOf(input);
    if (!kind) throw usage('the input must be a .akdesign, .zip, .yaml, .yml or .json file');
    const output = flags.out ?? defaultOutput(input, '.editable.html', 'export');
    if (!/\.html?$/iu.test(output)) throw usage('give --out a .html name');
    const loaded = loadInput(input, kind);
    let copy: ReturnType<typeof compileEditableCanvas>;
    try {
      copy = compileEditableCanvas(loaded.document);
    } catch (error) {
      throw new CommandFailure(
        1,
        'EDITABLE_HTML',
        error instanceof Error ? error.message : 'Cannot prepare this editable copy.',
      );
    }
    const warnings = [
      ...loaded.diagnostics,
      warning(
        'EDITABLE_HTML',
        '$',
        'Private editable copy includes all layers and assets. Use --format html to publish a frame.',
      ),
      ...copy.warnings.map((message) => warning('EDITABLE_HTML', '$', message)),
    ];
    const leftOut = loaded.history.length;
    if (leftOut)
      warnings.push(
        warning('PACKAGE_HISTORY', 'history', `${leftOut} earlier version(s) are left out`),
      );
    const dryRun = flags.dryRun === true;
    deliver(output, new TextEncoder().encode(copy.html), {
      input,
      force: options.has('--force'),
      dryRun,
    });
    return {
      action: 'export',
      input,
      output,
      format: 'editable-html',
      bytes: copy.bytes,
      dryRun,
      history: { included: 0, leftOut },
      warnings,
    };
  });
}

export function runExport(
  args: string[],
  io: CanvasIoCliIo,
  flags: CanvasIoCliFlags,
): number | Promise<number> {
  if (flags.format?.toLowerCase() === 'editable-html') return exportEditable(args, io, flags);
  let picture: VisualFormat | undefined;
  try {
    picture = pictureOf(flags);
  } catch (error) {
    return reportFailure('export', io, flags, error);
  }
  if (picture) return exportPicture(args, io, flags, picture);
  return runCommand('export', io, flags, (): CommandReport => {
    if (flags.frame !== undefined) throw usage('--frame goes with svg, png, jpeg, pdf and html');
    if (flags.scale !== undefined) throw usage('--scale goes with png and jpeg');
    for (const [flag, value] of Object.entries({
      '--timeout': flags.timeout,
      '--chromium': flags.chromium,
    }))
      if (value !== undefined) throw usage(`${flag} goes with png, jpeg and pdf`);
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
