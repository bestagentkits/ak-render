import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { CliIo } from './cli.js';
import { deckCompileOptions, isDeckSource } from './deck/html/cli.js';
import { privateAddress, startBridge } from './deck/phone/server.js';
import { isRenderError } from './errors.js';

export const PRESENT_USAGE =
  'ak-render present <deck> --lan <private-ipv4> --cert <chain.pem> --key <key.pem> [--port <n>] [--json]';

export async function runPresentCommand(args: string[], io: CliIo): Promise<number> {
  const fail = (message: string) => {
    if (args.includes('--json')) io.stdout(`${JSON.stringify({ ok: false, message })}\n`);
    else io.stderr(`ak-render: ${message}\n`);
    return 2;
  };
  const parse = () =>
    parseArgs({
      args,
      allowPositionals: true,
      options: {
        lan: { type: 'string' },
        cert: { type: 'string' },
        key: { type: 'string' },
        port: { type: 'string' },
        json: { type: 'boolean' },
      },
    });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse();
  } catch {
    return fail(PRESENT_USAGE);
  }
  const { values, positionals } = parsed;
  const [file] = positionals;
  const { lan, cert, key, port = '0' } = values;
  if (
    !file ||
    file === '-' ||
    positionals.length !== 1 ||
    !lan ||
    !privateAddress(lan) ||
    !cert ||
    !key ||
    !/^\d{1,5}$/u.test(port) ||
    Number(port) > 65535
  ) {
    return fail(PRESENT_USAGE);
  }
  try {
    const text = readFileSync(file, 'utf8');
    if (!isDeckSource(text)) return fail('present requires a deck file');
    const bridge = await startBridge({
      input: text,
      options: deckCompileOptions({ source: file, dir: dirname(resolve(file)) }),
      address: lan,
      cert: readFileSync(cert),
      key: readFileSync(key),
      port: Number(port),
    });
    io.stdout(
      values.json
        ? `${JSON.stringify({ ok: true, private: true, url: bridge.url, controller: bridge.controller })}\n`
        : `Open this private launcher once on the presenting computer:\n  ${bridge.url}\nKeep it private. Pair a phone from the console. Press Ctrl-C to stop.\n`,
    );
    const stop = () => {
      void bridge.close();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return 0;
  } catch (error) {
    return fail(
      isRenderError(error)
        ? error.message
        : 'Cannot start the phone link. Check the deck, LAN address, port, certificate chain and key. Use --presenter for offline playback.',
    );
  }
}
