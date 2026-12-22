/**
 * `ak-render canvas <subcommand>`: the commands over design files. Each
 * subcommand is one entry here.
 */
import { studioCommand } from './studio.js';

export interface CanvasCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** The flags of the command line that canvas subcommands read. */
export interface CanvasCliFlags {
  json: boolean;
  port?: string | undefined;
  dryRun?: boolean | undefined;
  out?: string | undefined;
  format?: string | undefined;
}

export interface CanvasCommand {
  usage: string;
  summary: string;
  run(args: string[], io: CanvasCliIo, flags: CanvasCliFlags): number | Promise<number>;
}

/** A subcommand whose entry is reserved; it says so instead of looking unknown. */
const notYet = (name: string): CanvasCommand => ({
  usage: '',
  summary: '',
  run: (_args, io) => {
    io.stderr(`ak-render: canvas ${name} is not available in this version\n`);
    return 2;
  },
});

export const CANVAS_COMMANDS: Record<string, CanvasCommand> = {
  studio: {
    usage: 'ak-render canvas studio <file.akdesign|folder> [--port <n>] [--json]',
    summary: 'Edit the design files of a folder in the browser, on this machine only.',
    run: studioCommand,
  },
  import: notYet('import'),
  export: notYet('export'),
};

export const CANVAS_USAGE = Object.values(CANVAS_COMMANDS)
  .map((command) => command.usage)
  .filter(Boolean)
  .join('\n  ');

export function canvasCommand(
  args: string[],
  io: CanvasCliIo,
  flags: CanvasCliFlags,
): number | Promise<number> {
  const [name, ...rest] = args;
  const command =
    name !== undefined && Object.hasOwn(CANVAS_COMMANDS, name) ? CANVAS_COMMANDS[name] : undefined;
  if (command) return command.run(rest, io, flags);
  const known = Object.keys(CANVAS_COMMANDS)
    .filter((key) => CANVAS_COMMANDS[key]?.usage)
    .join(', ');
  io.stderr(
    `ak-render: ${name === undefined ? 'canvas needs a subcommand' : `unknown canvas subcommand "${name}"`}; known: ${known}\n  ${CANVAS_USAGE}\n`,
  );
  return 2;
}
