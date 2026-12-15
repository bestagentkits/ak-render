import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserRenderingBinding } from '../../apps/cloud/src/browser-rendering-audit.js';
import { OFFLINE_CHROMIUM_ARGS } from '../../src/audit/ui-audit-browser.js';

/**
 * A stand-in for the Browser Run binding that `@cloudflare/puppeteer` drives,
 * backed by a local Chromium. It answers the two calls `launch` makes: acquire
 * (`POST /v1/devtools/browser`, which carries the session guardrails) and the
 * websocket upgrade to the session, which it bridges to Chromium's own CDP
 * endpoint. Everything above the binding (puppeteer, the Worker driver, the
 * audit core) is the code the Worker runs.
 *
 * Guardrails that deny all outbound traffic start Chromium with the offline
 * flags the local CLI uses, which is what the hosted policy stands for.
 * Scrollbar, colour-profile and pointer flags match the ones Playwright gives
 * its own headless Chromium, so a report difference can only come from the
 * driver.
 */
export interface LocalBrowserRendering {
  binding: BrowserRenderingBinding;
  /** The guardrails each acquire carried, in order. */
  acquired: unknown[];
  close(): void;
}

const HEADLESS_ARGS = [
  '--headless',
  '--no-sandbox',
  '--no-first-run',
  '--no-default-browser-check',
  '--hide-scrollbars',
  '--mute-audio',
  '--force-color-profile=srgb',
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
];

function startChromium(
  executablePath: string,
  offline: boolean,
): Promise<{ child: ChildProcess; endpoint: string; profile: string }> {
  const profile = mkdtempSync(join(tmpdir(), 'ak-render-browser-run-'));
  const child = spawn(
    executablePath,
    [
      ...HEADLESS_ARGS,
      ...(offline ? OFFLINE_CHROMIUM_ARGS : []),
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  return new Promise((resolve, reject) => {
    let output = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/u.exec(output);
      if (match?.[1] !== undefined) resolve({ child, endpoint: match[1], profile });
    });
    child.once('exit', (code) => reject(new Error(`chromium exited (${code}): ${output}`)));
    child.once('error', reject);
  });
}

/** A Workers-style server websocket over Node's client WebSocket. */
function workersSocket(url: string): Promise<unknown> {
  const socket = new WebSocket(url);
  return new Promise((resolve, reject) => {
    socket.addEventListener('open', () =>
      resolve({
        accept: () => undefined,
        addEventListener: socket.addEventListener.bind(socket),
        send: (message: string) => socket.send(message),
        close: () => socket.close(),
      }),
    );
    socket.addEventListener('error', () => reject(new Error('CDP websocket failed')));
  });
}

export function localBrowserRendering(executablePath: string): LocalBrowserRendering {
  const acquired: unknown[] = [];
  const sessions = new Map<string, { child: ChildProcess; endpoint: string; profile: string }>();
  const binding: BrowserRenderingBinding = {
    quickAction: async () => new Response('not implemented', { status: 501 }),
    fetch: async (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (init?.method === 'POST' && url.pathname === '/v1/devtools/browser') {
        const guardrails = (JSON.parse(String(init.body ?? '{}')) as { guardrails?: unknown })
          .guardrails;
        acquired.push(guardrails);
        const offline =
          (guardrails as { allowedDomains?: unknown[] } | undefined)?.allowedDomains?.length === 0;
        const session = await startChromium(executablePath, offline);
        const sessionId = `local-${sessions.size + 1}`;
        sessions.set(sessionId, session);
        return Response.json({ sessionId });
      }
      const sessionId = /^\/v1\/devtools\/browser\/(.+)$/u.exec(url.pathname)?.[1];
      const session = sessionId === undefined ? undefined : sessions.get(sessionId);
      if (session === undefined) return new Response('no such session', { status: 404 });
      const webSocket = await workersSocket(session.endpoint);
      // Only `webSocket` is read from an upgrade answer.
      return { status: 101, webSocket } as unknown as Response;
    },
  };
  return {
    binding,
    acquired,
    close: () => {
      for (const { child, profile } of sessions.values()) {
        child.kill('SIGTERM');
        rmSync(profile, { recursive: true, force: true });
      }
      sessions.clear();
    },
  };
}
