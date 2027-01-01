/**
 * Separate listeners. The console and the speaker's credential travel over
 * loopback only. The selected Wi-Fi interface serves one controller over TLS.
 * Neither listener serves files, accepts a path to one or forwards a request.
 */
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import {
  createServer as httpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { type AddressInfo, isIPv4 } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import qrcode from 'qrcode-generator';
import { type Chrome, chromeFor } from '../../render/chrome-strings.js';
import type { CompileDeckOptions } from '../html/compile.js';
import { compileConsole } from '../presenter/compile-presenter.js';
import { validateDeck } from '../validate.js';
import { controller } from './controller.js';
import { hostControls } from './host.js';
import { PhoneSession, Refused, ticket } from './session.js';

export interface BridgeOptions {
  address: string;
  port: number;
  cert: Buffer;
  key: Buffer;
  input: unknown;
  options: CompileDeckOptions;
}

export function privateAddress(address: string): boolean {
  return isIPv4(address) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(address);
}

const listen = async (server: Server, address: string, port: number): Promise<number> => {
  server.requestTimeout = 10_000;
  server.headersTimeout = 8_000;
  server.maxConnections = 32;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, address, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return (server.address() as AddressInfo).port;
};

const close = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });

async function read(request: IncomingMessage, max: number): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > max) throw new Refused(413);
    parts.push(chunk);
  }
  return Buffer.concat(parts).toString('utf8');
}

async function input(request: IncomingMessage, max: number) {
  if (request.headers['content-type'] !== 'application/json') throw new Refused(415);
  const body = JSON.parse(await read(request, max)) as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Refused(400);
  return body as Record<string, unknown>;
}

function authorize(request: IncomingMessage, origin: URL): string {
  if (request.method !== 'POST' || request.headers.origin !== origin.origin) throw new Refused(403);
  const key = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(request.headers.authorization ?? '')?.[1];
  if (key === undefined) throw new Refused(403);
  return key;
}

function headers(request: IncomingMessage, response: ServerResponse, origin: URL) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  if (request.headers.host !== origin.host) throw new Refused(403);
}

function refuse(response: ServerResponse, error: unknown, chrome: Chrome) {
  response.writeHead(error instanceof Refused ? error.status : 400, {
    'Content-Type': 'text/plain; charset=utf-8',
  });
  response.end(chrome('Request refused. Open the presenter and make a new invitation.'));
}

function json(response: ServerResponse, value: unknown) {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

function qrCode(link: string) {
  const qr = qrcode(0, 'M');
  qr.addData(link);
  qr.make();
  return qr.createDataURL(6, 24);
}

/** An owner-only, one-use launcher. The terminal, URLs and audience get no secret. */
function launcher(origin: URL, secret: string, lang: string | undefined) {
  const label = chromeFor(lang)('Open private presenter');
  // The language of the words: one without a table reads in English.
  const pageLang = label === 'Open private presenter' ? 'en' : lang;
  const dir = mkdtempSync(join(tmpdir(), 'ak-render-present-'));
  const path = join(dir, 'presenter.html');
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    writeFileSync(
      path,
      `<!doctype html><html lang="${pageLang}"><meta charset="utf-8">
<title>${label}</title><meta name="referrer" content="no-referrer">
<form method="post" action="${origin.origin}/presenter">
<input type="hidden" name="open" value="${secret}">
<button type="submit">${label}</button></form>
<script>document.forms[0].submit()</script></html>`,
      { mode: 0o600 },
    );
  } catch (error) {
    remove();
    throw error;
  }
  return { url: pathToFileURL(path).href, remove };
}

/** The command accepts private LAN addresses only. Loopback also works in integration tests. */
export async function startBridge({
  address,
  port,
  cert,
  key,
  input: deck,
  options,
}: BridgeOptions) {
  if (!privateAddress(address) && address !== '127.0.0.1')
    throw new Error('Choose a private IPv4 address');
  const certificate = new X509Certificate(cert);
  if (
    !certificate.checkIP(address) ||
    Date.parse(certificate.validFrom) > Date.now() ||
    Date.parse(certificate.validTo) <= Date.now()
  ) {
    throw new Error('Use a current TLS certificate for the exact IP address');
  }
  const open = ticket();
  const access = ticket();
  const session = new PhoneSession();
  // The phone's pages speak the deck's language. A broken deck is reported below.
  const lang = validateDeck(deck, { ...options, strict: false }).deck?.meta.lang;
  const chrome = chromeFor(lang);
  const consoleHtml = compileConsole(deck, options, hostControls(access, chrome)).html;
  const remote = httpsServer({ cert, key, minVersion: 'TLSv1.2' });
  const local = httpServer();
  let launch: ReturnType<typeof launcher> | undefined;
  async function stop() {
    launch?.remove();
    await Promise.all([close(remote), close(local)]);
  }
  try {
    const outside = new URL(`https://${address}:${await listen(remote, address, port)}`);
    const inside = new URL(`http://127.0.0.1:${await listen(local, '127.0.0.1', 0)}`);
    launch = launcher(inside, open, lang);
    let opened = false;
    async function laptop(request: IncomingMessage, response: ServerResponse) {
      headers(request, response, inside);
      if (request.url === '/presenter' && request.method === 'POST') {
        const body = await read(request, 256);
        if (opened || body !== `open=${open}`) throw new Refused(403);
        opened = true;
        launch?.remove();
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return response.end(consoleHtml);
      }
      if (!opened || request.url !== '/host' || authorize(request, inside) !== access)
        throw new Refused(403);
      const result = session.host(await input(request, 1024 * 1024));
      if (result.invite) {
        const { invite, ...rest } = result;
        return json(response, { ...rest, qr: qrCode(`${outside.href}#${invite}`) });
      }
      return json(response, result);
    }
    async function phone(request: IncomingMessage, response: ServerResponse) {
      headers(request, response, outside);
      if (request.url === '/' && request.method === 'GET') {
        const nonce = ticket();
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'`,
        });
        return response.end(controller(nonce, lang));
      }
      const credential = authorize(request, outside);
      const body = await input(request, 1024);
      if (request.url === '/pair') return json(response, session.join(credential));
      if (request.url === '/phone') return json(response, session.phone(credential, body));
      throw new Refused(404);
    }
    local.on('request', (req, res) => {
      void laptop(req, res).catch((e) => refuse(res, e, chrome));
    });
    remote.on('request', (req, res) => {
      void phone(req, res).catch((e) => refuse(res, e, chrome));
    });
    return { url: launch.url, controller: outside.origin, close: stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
