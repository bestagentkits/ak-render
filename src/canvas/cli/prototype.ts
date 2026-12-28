/** Explicit handoff only. Ordinary pages, frame exports and Studio never load the player. */
import {
  CommandFailure,
  deliver,
  loadInput,
  readArgs,
  reportFailure,
  usage,
} from '../io/command.js';
import type { CanvasCommand } from './index.js';

export const PROTOTYPE_USAGE =
  'ak-render canvas prototype <file.akdesign> --frame <start-id> --out <new.html> [--dry-run] [--json]';

export const prototypeCommand: CanvasCommand['run'] = async (args, io, flags) => {
  try {
    const { input } = readArgs(args, []);
    const { frame, out } = flags;
    if (
      !input.endsWith('.akdesign') ||
      !frame ||
      !out?.endsWith('.html') ||
      flags.given?.some((name) => !['--frame', '--out', '--json', '--dry-run'].includes(name))
    )
      throw usage(PROTOTYPE_USAGE);
    const { document, diagnostics } = loadInput(input, 'json');
    const [{ compilePrototype }, { ExportRefusal }] = await Promise.all([
      import('../prototype/compile.js'),
      import('../io/export-frame.js'),
    ]);
    const dryRun = flags.dryRun === true;
    let built: ReturnType<typeof compilePrototype>;
    try {
      built = compilePrototype(document, frame);
    } catch (error) {
      if (error instanceof ExportRefusal) throw new CommandFailure(1, error.code, error.message);
      throw error;
    }
    const bytes = Buffer.from(built.html);
    deliver(out, bytes, { input, force: false, dryRun });
    const warnings = [...diagnostics, ...built.warnings];
    const screens = built.screens;
    if (flags.json)
      io.stdout(
        `${JSON.stringify({ ok: true, action: 'prototype', output: out, bytes: bytes.length, dryRun, screens, warnings })}\n`,
      );
    else {
      for (const { path, message } of warnings) io.stderr(`warning: ${path}: ${message}\n`);
      io.stdout(`${dryRun ? 'Would write' : 'Wrote'} ${out} (${screens.length} screens)\n`);
    }
    return 0;
  } catch (error) {
    return reportFailure('prototype', io, flags, error);
  }
};
