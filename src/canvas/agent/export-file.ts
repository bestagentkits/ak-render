/**
 * Export through `canvas export`, into a new file of the approved folder. The
 * reply names the file and counts what happened; it never carries the bytes.
 */
import { realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { runExport } from '../cli/export.js';
import { badRequest, clip, refuse } from './answers.js';

const FORMATS = ['package', 'yaml', 'json', 'svg', 'png', 'jpeg', 'pdf', 'html'];

/** A new file inside `root`: relative, nothing hidden, no linked way out. */
function outputPath(root: string, out: unknown): string {
  if (typeof out !== 'string' || out === '' || out.length > 300 || out.includes('\0'))
    badRequest('out is a file name inside the folder');
  const parts = (out as string).split(/[\\/]/u);
  if (parts.some((part) => part === '' || part.startsWith('.')))
    refuse('DOC_FORBIDDEN', 'out must stay inside the folder and may not be hidden');
  const path = resolve(root, ...parts);
  let parent: string;
  try {
    parent = realpathSync(dirname(path));
  } catch {
    return refuse('DOC_NOT_FOUND', 'the folder of out does not exist');
  }
  if (parent !== root && !parent.startsWith(root + sep))
    refuse('DOC_FORBIDDEN', 'a linked folder leaves the approved folder');
  return join(parent, path.slice(dirname(path).length + 1));
}

export async function exportDesign(
  root: string,
  input: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const format = args.format;
  if (typeof format !== 'string' || !FORMATS.includes(format))
    badRequest(`format is one of ${FORMATS.join(', ')}`);
  if (args.frame !== undefined && typeof args.frame !== 'string') badRequest('frame is text');
  const out = outputPath(root, args.out);
  let printed = '';
  const code = await runExport(
    [input],
    {
      stdout: (text) => {
        printed += text;
      },
      stderr: () => {},
    },
    {
      json: true,
      format: format as string,
      out,
      dryRun: args.dryRun === true,
      ...(args.frame === undefined ? {} : { frame: args.frame as string }),
    },
  );
  const report = JSON.parse(printed) as {
    error?: { code: string; message: string };
    bytes?: number;
    frame?: string;
    report?: { layers: Array<{ outcome: string }> };
    warnings?: Array<{ path: string; message: string }>;
  };
  // Neither the folder's place nor the command line's flags belong in a reply.
  const local = (text: string) =>
    clip(text.replaceAll(root + sep, '').replace(/--(out|frame|force)\b/gu, '"$1"'), 400);
  if (code !== 0 || report.error)
    return refuse('DOC_REJECTED', local(report.error?.message ?? 'the export failed'), {
      reason: report.error?.code,
    });
  const layers: Record<string, number> = {};
  for (const layer of report.report?.layers ?? [])
    layers[layer.outcome] = (layers[layer.outcome] ?? 0) + 1;
  const warnings = report.warnings ?? [];
  return {
    out: relative(root, out).split(sep).join('/'),
    format,
    ...(report.bytes === undefined ? {} : { bytes: report.bytes }),
    ...(report.frame === undefined ? {} : { frame: report.frame }),
    ...(report.report ? { layers } : {}),
    warnings: warnings.slice(0, 5).map((w) => local(`${w.path}: ${w.message}`)),
    warningCount: warnings.length,
    ...(args.dryRun === true ? { dryRun: true } : {}),
  };
}
