/**
 * `ak-render canvas <subcommand>`: the commands over design files. Each
 * subcommand is one entry here.
 */
import { AGENT_COMMANDS, AGENT_NOTES } from './agent.js';
import { CLOUD_USAGE, cloudCommand } from './cloud.js';
import { EXPORT_USAGE, runExport } from './export.js';
import { FRAME_USAGE, runFrame } from './frame.js';
import { IMPORT_USAGE, runImport } from './import.js';
import { LIBRARY_USAGE, runLibrary } from './library.js';
import { PROTOTYPE_USAGE, prototypeCommand } from './prototype.js';
import { studioCommand } from './studio.js';

export interface CanvasCliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** The flags of the command line that canvas subcommands read. */
export interface CanvasCliFlags {
  given?: readonly string[];
  json: boolean;
  port?: string | undefined;
  dryRun?: boolean | undefined;
  out?: string | undefined;
  format?: string | undefined;
  frame?: string | undefined;
  idempotencyKey?: string | undefined;
  limit?: string | undefined;
}

export interface CanvasCommand {
  usage: string;
  summary: string;
  run(args: string[], io: CanvasCliIo, flags: CanvasCliFlags): number | Promise<number>;
}

export const CANVAS_COMMANDS: Record<string, CanvasCommand> = {
  studio: {
    usage: 'ak-render canvas studio <file.akdesign|folder> [--port <n>] [--json]',
    summary: 'Edit the design files of a folder in the browser, on this machine only.',
    run: studioCommand,
  },
  import: {
    usage: IMPORT_USAGE,
    summary: 'Turn a design package, YAML or JSON file into a design file.',
    run: runImport,
  },
  export: {
    usage: EXPORT_USAGE,
    summary:
      'Write a design as a package, YAML or JSON, or one frame as SVG, PNG, JPEG, PDF or HTML.',
    run: runExport,
  },
  frame: {
    usage: FRAME_USAGE,
    summary: 'Pin a design frame in a page, and refresh or recover it when asked.',
    run: runFrame,
  },
  library: {
    usage: LIBRARY_USAGE,
    summary: 'Share components and tokens between designs, at a chosen release.',
    run: runLibrary,
  },
  prototype: {
    usage: PROTOTYPE_USAGE,
    summary: 'Preview connected screens in a standalone offline HTML file.',
    run: prototypeCommand,
  },
  ...AGENT_COMMANDS,
  cloud: {
    usage: CLOUD_USAGE,
    summary: 'Explicitly upload and collaborate on a design through a local Studio.',
    run: cloudCommand,
  },
};

export const CANVAS_USAGE = [...Object.values(CANVAS_COMMANDS).map((c) => c.usage), AGENT_NOTES]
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
