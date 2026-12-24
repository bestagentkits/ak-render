/**
 * `ak-render canvas frame`: pin a design frame in a page, compare it with its
 * source, refresh it, or write it back out as a design file.
 */

import { shellNote } from '../../shell-quote.js';
import { embedFrame, frameStatus, recoverFrame, refreshFrame } from '../bridge/refresh.js';
import { BridgeError } from '../bridge/snapshot.js';
import { printable } from '../library/printable.js';
import type { CanvasCliFlags, CanvasCliIo } from './index.js';

export const FRAME_USAGE = [
  'ak-render canvas frame embed <spec> <design> --frame <id> --alt <text> [--caption <text>] [--block <id>] [--dry-run] [--json]',
  'ak-render canvas frame status <spec> [--block <id>] [--source <design>] [--json]',
  'ak-render canvas frame refresh <spec> [--block <id>] [--source <design>] [--dry-run] [--json]',
  'ak-render canvas frame recover <spec> [--block <id>] --out <new.akdesign> [--dry-run] [--json]',
].join('\n  ');

const VERBS: Record<string, { names: number; values: string[] }> = {
  embed: { names: 2, values: ['--alt', '--caption', '--block'] },
  status: { names: 1, values: ['--block', '--source'] },
  refresh: { names: 1, values: ['--block', '--source'] },
  recover: { names: 1, values: ['--block'] },
};

class Usage extends Error {}

function asked(args: readonly string[], values: readonly string[]) {
  const names: string[] = [];
  const given = new Map<string, string>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (!arg.startsWith('-')) names.push(arg);
    else if (values.includes(arg)) {
      const value = args[i + 1];
      if (value === undefined) throw new Usage(`${arg} needs a value`);
      given.set(arg, value);
      i += 1;
    } else throw new Usage(`unknown option ${arg}`);
  }
  return { names, given };
}

export function runFrame(args: string[], io: CanvasCliIo, flags: CanvasCliFlags): number {
  const [verb = '', ...rest] = args;
  const say = (report: Record<string, unknown>, lines: string[]) =>
    io.stdout(
      flags.json
        ? `${JSON.stringify({ ok: true, action: verb, ...report }, null, 2)}\n`
        : // A line can hold names and paths from the page and the design.
          `${lines.map(printable).join('\n')}\n`,
    );
  /** The drawing's warnings, as `canvas export` prints them. */
  const warn = (warnings: ReadonlyArray<{ path: string; message: string }>) => {
    if (!flags.json)
      for (const { path, message } of warnings)
        io.stderr(`warning: ${printable(path)}: ${printable(message)}\n`);
  };
  try {
    const known = Object.hasOwn(VERBS, verb) ? VERBS[verb] : undefined;
    if (!known) throw new Usage(`canvas frame needs one of ${Object.keys(VERBS).join(', ')}`);
    const { names, given } = asked(rest, known.values);
    const [spec, design] = names;
    if (spec === undefined || names.length !== known.names)
      throw new Usage('wrong number of files');
    const block = given.get('--block');
    const source = given.get('--source');
    const dryRun = flags.dryRun === true;

    if (verb === 'embed') {
      const alt = given.get('--alt');
      if (!flags.frame || !alt || design === undefined)
        throw new Usage('embed needs --frame <id> and --alt <text>');
      const done = embedFrame(spec, {
        design,
        frame: flags.frame,
        alt,
        caption: given.get('--caption'),
        block,
        dryRun,
      });
      warn(done.warnings);
      say(done, [
        `${dryRun ? 'Would add' : 'Added'} block "${done.block}" to ${spec}`,
        ...(done.recorded
          ? []
          : [
              `note: ${design} is outside the spec's folder, so its path was not recorded; name it with --source to compare or refresh`,
            ]),
      ]);
      return 0;
    }
    if (verb === 'status') {
      const frames = frameStatus(spec, { block, source });
      say(
        { frames },
        frames.length === 0
          ? [`${spec} has no canvas-frame block`]
          : frames.flatMap((f) => [
              `${f.block}: ${f.status}: ${f.message}`,
              ...(f.next ? [`  next${shellNote(f.next)}: ${f.next}`] : []),
            ]),
      );
      return frames.every((f) => f.status === 'current' || f.status === 'changed') ? 0 : 1;
    }
    if (verb === 'refresh') {
      const done = refreshFrame(spec, { block, source, dryRun });
      warn(done.warnings);
      say(done, [
        done.changed
          ? `${dryRun ? 'Would refresh' : 'Refreshed'} block "${done.block}" in ${spec}${done.layers.length ? `; layers changed: ${done.layers.join(', ')}` : ''}`
          : `Block "${done.block}" is already current`,
      ]);
      return 0;
    }
    if (!flags.out) throw new Usage('recover needs --out <new.akdesign>');
    const done = recoverFrame(spec, { block, out: flags.out, dryRun });
    say(done, [`${dryRun ? 'Would write' : 'Wrote'} ${done.output} from block "${done.block}"`]);
    return 0;
  } catch (error) {
    const usage = error instanceof Usage;
    const code = usage ? 'USAGE' : error instanceof BridgeError ? error.code : 'FAILED';
    const message = error instanceof Error ? error.message : String(error);
    if (flags.json)
      io.stdout(`${JSON.stringify({ ok: false, error: { code, message } }, null, 2)}\n`);
    else
      io.stderr(
        `ak-render: canvas frame: ${printable(message)}${usage ? `\n  ${FRAME_USAGE}` : ''}\n`,
      );
    return usage ? 2 : 1;
  }
}
