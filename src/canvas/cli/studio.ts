/**
 * Start the loopback Canvas Studio for a design file or a folder of them. The
 * server keeps the process alive until it is interrupted.
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { stableHash } from '../../hash.js';
import { DESIGN_EXTENSION } from '../studio/model/protocol.js';
import { type CanvasStudio, startCanvasStudio } from '../studio/studio-server.js';
import type { CanvasCliFlags, CanvasCliIo } from './index.js';

/**
 * The port a folder is served on unless another is asked for. Browsers keep
 * drafts per origin, so the same folder must come back on the same port.
 */
export function defaultPort(root: string): number {
  // The hash is base 36.
  return 41_000 + (Number.parseInt(stableHash(root).slice(-6), 36) % 8000);
}

export async function studioCommand(
  args: string[],
  io: CanvasCliIo,
  flags: CanvasCliFlags,
): Promise<number> {
  const [target, ...extra] = args;
  const fail = (message: string) => {
    io.stderr(`ak-render: ${message}\n`);
    return 2;
  };
  if (target === undefined || extra.length > 0)
    return fail('canvas studio takes one design file or folder');
  if (flags.port !== undefined && (!/^\d{1,5}$/u.test(flags.port) || Number(flags.port) > 65_535))
    return fail('--port must be an integer from 0 to 65535');
  const path = resolve(target);
  if (!existsSync(path)) return fail(`cannot open ${target}: no such file or folder`);
  const folder = statSync(path).isDirectory();
  if (!folder && !path.endsWith(DESIGN_EXTENSION))
    return fail(`${target} is not a design file (${DESIGN_EXTENSION})`);
  // By its real path, so that a link to a folder is served on the folder's port.
  const root = realpathSync(folder ? path : dirname(path));
  const options = folder ? { root } : { root, file: basename(path) };

  let studio: CanvasStudio;
  try {
    if (flags.port !== undefined)
      studio = await startCanvasStudio({ ...options, port: Number(flags.port) });
    else {
      try {
        studio = await startCanvasStudio({ ...options, port: defaultPort(root) });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
        studio = await startCanvasStudio(options);
        io.stderr(
          `warning: port ${defaultPort(root)} is in use, so this Studio runs on ${studio.port}; drafts kept by an earlier Studio are offered only on the port that kept them\n`,
        );
      }
    }
  } catch (error) {
    io.stderr(
      `ak-render: canvas studio failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 1;
  }
  io.stdout(
    flags.json
      ? `${JSON.stringify({ url: studio.url, port: studio.port, path })}\n`
      : `Canvas Studio for ${path}\n  ${studio.url}\nPress Ctrl-C to stop.\n`,
  );
  const stop = () => {
    void studio.close().then(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return 0;
}
