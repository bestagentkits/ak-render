/**
 * Cross-cutting verification of the live preview (#106, epic #101): the
 * opt-out precedence on every surface, that the local workflow never reaches a
 * network, what a viewer of a hosted session can and cannot learn, ordering
 * and idempotency invariants under a long random edit sequence, and that the
 * final page stays exactly `compile(spec)` for a page with charts, tables and
 * media. The per-feature suites (`live-session`, `live-registry`,
 * `cloud-live`, `live-media`, …) own the detailed behaviour; this suite checks
 * the guarantees that cut across them.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { compile } from '../../src/index.js';
import type { LiveEvent } from '../../src/live/live-contract.js';
import { resolveLivePreferences } from '../../src/live/live-preferences.js';
import { LiveRegistry } from '../../src/live/live-registry.js';
import { createLocalLiveHost, type LocalLiveHost } from '../../src/mcp/mcp-live-local.js';
import { handleMcpMessage, type McpContext } from '../../src/mcp-server.js';
import {
  call,
  clock,
  defined,
  json,
  ORIGIN,
  OTHER_TOKEN,
  resetClock,
  setup,
  startSession,
  TOKEN,
  view,
} from './support/cloud-live-harness.js';

const dirs: string[] = [];
const hosts: LocalLiveHost[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetClock();
  for (const host of hosts.splice(0)) await host.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ak-live-verify-'));
  dirs.push(dir);
  return dir;
}

const REMOTE = 'https://media.example.test';
/** Content no event, snapshot, log line or error may ever carry. */
const SECRET_TEXT = 'Quarterly margin fell to 3.1 percent in the north region';

/** A page with every kind of content the live path treats specially. */
const RICH_BLOCKS = [
  { type: 'hero', id: 'hero', title: 'Live verification', description: SECRET_TEXT },
  {
    type: 'stats',
    id: 'kpis',
    items: [
      { label: 'Revenue', value: '$4.2M' },
      { label: 'Margin', value: '3.1%' },
    ],
  },
  {
    type: 'chart',
    id: 'trend',
    title: 'Weekly revenue',
    kind: 'line',
    labels: ['W1', 'W2', 'W3', 'W4'],
    series: [{ label: 'Revenue', values: [3.1, 3.4, 3.9, 4.2] }],
  },
  {
    type: 'table',
    id: 'rows',
    columns: ['Region', 'Margin'],
    rows: [
      ['North', '3.1%'],
      ['South', '5.4%'],
    ],
  },
  { type: 'image', id: 'shot', src: `${REMOTE}/shot.webp`, alt: 'Revenue dashboard' },
  {
    type: 'video',
    id: 'demo',
    title: 'Walkthrough',
    src: `${REMOTE}/demo.webm`,
    fallback: { description: 'A short walkthrough of the dashboard.' },
  },
];
const REMOTE_POLICY = { network: { allow: ['images', 'media'] } };

const addOps = (blocks: readonly unknown[]) =>
  blocks.map((value) => ({ op: 'add', path: '/blocks/-', value }));

describe('opt-out precedence', () => {
  const values = [undefined, true, false] as const;

  /** The documented rule: policy, then any opt-out, then any opt-in, then the default. */
  function expected(
    saved: boolean | undefined,
    requested: boolean | undefined,
    policy: boolean,
  ): { enabled: boolean; source: string } {
    if (policy) return { enabled: false, source: 'policy' };
    if (requested === false) return { enabled: false, source: 'request' };
    if (saved === false) return { enabled: false, source: 'saved' };
    if (requested === true) return { enabled: true, source: 'request' };
    if (saved === true) return { enabled: true, source: 'saved' };
    return { enabled: true, source: 'default' };
  }

  it('resolves every combination of saved, requested and policy for both switches', () => {
    for (const toggle of ['live', 'motion'] as const) {
      for (const saved of values) {
        for (const requested of values) {
          for (const policy of [false, true]) {
            const effective = resolveLivePreferences({
              ...(saved === undefined ? {} : { saved: { [toggle]: saved } }),
              ...(requested === undefined ? {} : { requested: { [toggle]: requested } }),
              policy: toggle === 'live' ? { networkDenied: policy } : { motionDenied: policy },
            });
            expect(effective[toggle], JSON.stringify({ toggle, saved, requested, policy })).toEqual(
              expected(saved, requested, policy),
            );
            // The two switches are independent: one never moves the other.
            const other = toggle === 'live' ? 'motion' : 'live';
            expect(effective[other]).toEqual({ enabled: true, source: 'default' });
          }
        }
      }
    }
  });

  it('applies the same table on the local registry: a decline allocates nothing', async () => {
    for (const saved of values) {
      for (const requested of values) {
        for (const policy of [false, true]) {
          const registry = new LiveRegistry({
            signingKey: 'local-verification-key-0123456789abcdef',
            origin: () => 'http://127.0.0.1:1',
            savedPreferences: () => (saved === undefined ? undefined : { live: saved }),
            policy: { networkDenied: policy },
          });
          const outcome = await registry.start('local', {
            ...(requested === undefined ? {} : { live: requested }),
          });
          const want = expected(saved, requested, policy);
          const label = JSON.stringify({ saved, requested, policy });
          if (want.enabled) {
            expect(outcome, label).toMatchObject({ live: true, revision: 0 });
          } else {
            expect(outcome, label).toEqual({
              live: false,
              source: want.source,
              next: expect.any(String),
            });
            expect('previewUrl' in outcome, label).toBe(false);
          }
        }
      }
    }
  });

  it('carries the motion switch into the session on the local registry, policy included', async () => {
    for (const saved of values) {
      for (const requested of values) {
        for (const policy of [false, true]) {
          const registry = new LiveRegistry({
            signingKey: 'local-verification-key-0123456789abcdef',
            origin: () => 'http://127.0.0.1:1',
            savedPreferences: () => (saved === undefined ? undefined : { motion: saved }),
            policy: { motionDenied: policy },
          });
          const outcome = await registry.start('local', {
            ...(requested === undefined ? {} : { motion: requested }),
          });
          expect(outcome, JSON.stringify({ saved, requested, policy })).toMatchObject({
            live: true,
            motion: expected(saved, requested, policy).enabled,
          });
        }
      }
    }
  });

  it('applies the same table on the hosted routes, with saved preferences from the store', async () => {
    for (const toggle of ['live', 'motion'] as const) {
      for (const saved of values) {
        for (const requested of values) {
          const { env, namespace } = setup();
          if (saved !== undefined) {
            const put = await call(env, 'PUT', '/v1/live/preferences', { [toggle]: saved });
            expect(put.status).toBe(200);
          }
          const response = await call(env, 'POST', '/v1/live', {
            ...(requested === undefined ? {} : { [toggle]: requested }),
          });
          const body = await json(response);
          const want = expected(saved, requested, false);
          const label = JSON.stringify({ toggle, saved, requested });
          if (toggle === 'live' && !want.enabled) {
            expect(body, label).toMatchObject({ live: false, source: want.source });
            expect(body.previewUrl, label).toBeUndefined();
            expect(namespace.objects.size, label).toBe(0);
          } else {
            expect(body, label).toMatchObject({ live: true });
            if (toggle === 'motion') expect(body.motion, label).toBe(want.enabled);
          }
          vi.unstubAllGlobals();
        }
      }
    }
  });
});

/** Every way Node code could reach another host during a call. */
function watchNetwork() {
  const attempts: string[] = [];
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    attempts.push(`fetch ${String(input)}`);
    throw new Error('network is not allowed in this test');
  });
  vi.stubGlobal('fetch', fetchSpy);
  const original = net.Socket.prototype.connect;
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    attempts.push(`socket ${JSON.stringify(args[0])}`);
    return (original as (...a: unknown[]) => net.Socket).apply(this, args);
  });
  vi.spyOn(http, 'request').mockImplementation(((...args: unknown[]) => {
    attempts.push(`http ${JSON.stringify(args[0])}`);
    throw new Error('network is not allowed in this test');
  }) as typeof http.request);
  vi.spyOn(https, 'request').mockImplementation(((...args: unknown[]) => {
    attempts.push(`https ${JSON.stringify(args[0])}`);
    throw new Error('network is not allowed in this test');
  }) as typeof https.request);
  return attempts;
}

async function mcp(ctx: McpContext, name: string, args: Record<string, unknown>) {
  const response = (await handleMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    ctx,
  )) as { result?: { isError?: boolean; content?: { text: string }[] } };
  const text = response.result?.content?.[0]?.text ?? '{}';
  return {
    isError: response.result?.isError === true,
    body: JSON.parse(text) as Record<string, unknown>,
  };
}

describe('the local workflow never reaches a network', () => {
  it('the CLI compiles a page with allowlisted remote media without a single outbound connection', () => {
    const dir = scratch();
    const spec = join(dir, 'page.json');
    writeFileSync(
      spec,
      JSON.stringify({
        version: 1,
        meta: { title: 'Offline' },
        policy: REMOTE_POLICY,
        blocks: RICH_BLOCKS,
      }),
    );
    // A preload that records every outbound attempt of the CLI process.
    const hook = join(dir, 'hook.mjs');
    const log = join(dir, 'net.log');
    writeFileSync(
      hook,
      [
        "import net from 'node:net';",
        "import { appendFileSync } from 'node:fs';",
        `const log = ${JSON.stringify(log)};`,
        'const connect = net.Socket.prototype.connect;',
        "net.Socket.prototype.connect = function (...args) { appendFileSync(log, 'socket\\n'); return connect.apply(this, args); };",
        "globalThis.fetch = async () => { appendFileSync(log, 'fetch\\n'); throw new Error('offline'); };",
      ].join('\n'),
    );
    const out = join(dir, 'page.html');
    execFileSync(
      process.execPath,
      ['--import', pathToFileURL(hook).href, resolve('dist/cli.js'), spec, '--out', out],
      {
        stdio: 'pipe',
      },
    );
    expect(readFileSync(out, 'utf8')).toMatch(/^<!doctype html>/iu);
    const recorded = () => {
      try {
        return readFileSync(log, 'utf8');
      } catch {
        return '';
      }
    };
    expect(recorded()).toBe('');
    // The guard itself sees a dial, so the empty log above is not vacuous.
    execFileSync(process.execPath, [
      '--import',
      pathToFileURL(hook).href,
      '-e',
      "fetch('https://example.test/').catch(() => {}); require('node:net').connect(9, '127.0.0.1').on('error', () => {});",
    ]);
    expect(recorded()).toBe('fetch\nsocket\n');
  });

  it('the default MCP server renders without live and without any connection', async () => {
    const cwd = scratch();
    const attempts = watchNetwork();
    const ctx: McpContext = { cwd, home: cwd };
    const list = (await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      ctx,
    )) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((tool) => tool.name)).not.toContain('live');
    const rendered = await mcp(ctx, 'render', {
      spec: { version: 1, meta: { title: 'Offline' }, policy: REMOTE_POLICY, blocks: RICH_BLOCKS },
      out: 'page.html',
    });
    expect(rendered.isError, JSON.stringify(rendered.body)).toBe(false);
    expect(attempts).toEqual([]);
  });

  it('a --live session with remote media commits, reports media and finishes with no outbound request', async () => {
    const cwd = scratch();
    const host = createLocalLiveHost(cwd, cwd);
    hosts.push(host);
    const ctx: McpContext = { cwd, home: cwd, live: host };
    const attempts = watchNetwork();
    const start = await mcp(ctx, 'live', { action: 'start', title: 'Offline live' });
    expect(start.body).toMatchObject({ live: true });
    const sessionId = String(start.body.sessionId);
    const update = await mcp(ctx, 'live', {
      action: 'update',
      sessionId,
      baseRevision: 0,
      ops: [{ op: 'add', path: '/policy', value: REMOTE_POLICY }, ...addOps(RICH_BLOCKS)],
      media: [
        { key: 'shot', state: 'processing', stage: 'generating' },
        { key: 'demo', state: 'pending', width: 1280, height: 720 },
      ],
      idempotencyKey: 'all',
    });
    expect(update.isError, JSON.stringify(update.body)).toBe(false);
    const ready = await mcp(ctx, 'live', {
      action: 'update',
      sessionId,
      baseRevision: 1,
      ops: [],
      media: [{ key: 'shot', state: 'ready' }],
      idempotencyKey: 'ready',
    });
    expect(ready.isError, JSON.stringify(ready.body)).toBe(false);
    const finish = await mcp(ctx, 'live', { action: 'finish', sessionId, out: 'page.html' });
    expect(finish.body).toMatchObject({ ok: true, stored: { verified: true } });
    // The preview server listens on loopback; nothing in the process dialled out.
    expect(attempts).toEqual([]);
  });
});

/** Read an event stream until `until` matches or the stream ends. */
async function readStream(response: Response, until: RegExp): Promise<string> {
  const reader = defined(response.body).getReader();
  let text = '';
  while (!until.test(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  await reader.cancel().catch(() => {});
  return text;
}

describe('what a hosted viewer can learn', () => {
  it('events, the viewer snapshot, refusals and logs never carry content, tokens or the owner', async () => {
    const consoleLines: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        consoleLines.push(args.map(String).join(' '));
      });
    }
    const { env } = setup();
    const { sessionId, token, body: started } = await startSession(env);
    const fetchCalls = vi.mocked(globalThis.fetch).mock.calls.length;
    const update = await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 0,
      ops: [{ op: 'add', path: '/policy', value: REMOTE_POLICY }, ...addOps(RICH_BLOCKS)],
      media: [{ key: 'shot', state: 'failed', reason: 'timeout' }],
      idempotencyKey: 'all',
    });
    expect(update.status, JSON.stringify(await update.clone().json())).toBe(200);
    // Frame and patch compile the page with its remote references; none is fetched.
    expect((await view(env, `/v1/live/${sessionId}/frame?live=1`, token)).status).toBe(200);
    expect((await view(env, `/v1/live/${sessionId}/patch`, token)).status).toBe(200);
    const receipt = await json(await call(env, 'POST', `/v1/live/${sessionId}/finish`, {}));
    expect(receipt).toMatchObject({ ok: true, status: 'completed' });
    const urls = vi
      .mocked(globalThis.fetch)
      .mock.calls.slice(fetchCalls)
      .map(([input]) => String(input));
    // Only the bearer's entitlement lookup ever leaves the Worker, never a page reference.
    for (const url of urls) expect(url).not.toContain('media.example.test');

    const events = await readStream(
      await view(env, `/v1/live/${sessionId}/events`, token),
      /event: session\.completed/u,
    );
    expect(events).toContain('event: media.status');
    const snapshot = await (await view(env, `/v1/live/${sessionId}/snapshot`, token)).text();
    const refusals = [
      await (await view(env, `/v1/live/${sessionId}/snapshot`, `${token}x`)).text(),
      await (await view(env, `/v1/live/${sessionId}/events?t=${token}`, '')).text(),
      await (
        await call(env, 'POST', `/v1/live/${sessionId}/update`, { ops: [] }, OTHER_TOKEN)
      ).text(),
    ];
    const leaks = [
      SECRET_TEXT,
      'Revenue dashboard',
      'media.example.test',
      TOKEN,
      token,
      'user-1',
      String(started.previewUrl),
    ];
    for (const text of [events, snapshot, ...refusals, ...consoleLines]) {
      for (const leak of leaks) expect(text).not.toContain(leak);
    }
  });

  it('a viewer token opens only its own session, by header or by cookie', async () => {
    const { env } = setup();
    const first = await startSession(env, { idempotencyKey: 'one' });
    const second = await startSession(env, { idempotencyKey: 'two' });
    expect(first.sessionId).not.toBe(second.sessionId);
    for (const route of ['snapshot', 'events', 'frame', 'patch']) {
      const crossed = await view(env, `/v1/live/${second.sessionId}/${route}`, first.token);
      expect(crossed.status, route).toBe(404);
    }
    const access = await view(env, `/v1/live/${first.sessionId}/access`, first.token, {
      method: 'POST',
    });
    const cookie = defined(access.headers.get('set-cookie'));
    // The cookie is scoped to its own session's path, and its value alone opens nothing else.
    expect(cookie).toContain(`Path=/v1/live/${first.sessionId};`);
    const value = defined(cookie.split(';')[0]);
    const other = await view(env, `/v1/live/${second.sessionId}/snapshot`, '', {
      headers: { cookie: value },
    });
    expect(other.status).toBe(404);
  });

  it('the shell and frame keep their isolation headers, and the final page keeps connect-src none', async () => {
    const { env } = setup();
    const { sessionId, token } = await startSession(env);
    await call(env, 'POST', `/v1/live/${sessionId}/update`, {
      baseRevision: 0,
      ops: [{ op: 'add', path: '/policy', value: REMOTE_POLICY }, ...addOps(RICH_BLOCKS)],
      idempotencyKey: 'all',
    });
    const shell = await call(env, 'GET', `/v1/live/${sessionId}`, undefined, null);
    const shellCsp = defined(shell.headers.get('content-security-policy'));
    expect(shellCsp).toContain("default-src 'none'");
    expect(shellCsp).toContain("frame-ancestors 'none'");
    expect(shellCsp).not.toContain('unsafe-inline');
    const frame = await view(env, `/v1/live/${sessionId}/frame`, token);
    const frameCsp = defined(frame.headers.get('content-security-policy'));
    expect(frameCsp).toMatch(/^sandbox /u);
    // An opaque origin: no allow-same-origin, ever.
    expect(frameCsp).not.toContain('allow-same-origin');
    expect(frame.headers.get('x-content-type-options')).toBe('nosniff');
    expect(frame.headers.get('referrer-policy')).toBe('no-referrer');
    const html = await frame.text();
    const pageCsp = defined(
      /http-equiv="Content-Security-Policy" content="([^"]+)"/u.exec(html)?.[1],
    ).replaceAll('&#39;', "'");
    expect(pageCsp).toContain("connect-src 'none'");
    expect(pageCsp).not.toContain('unsafe-eval');
    const receipt = await json(await call(env, 'POST', `/v1/live/${sessionId}/finish`, {}));
    const stored = await call(
      env,
      'GET',
      new URL((receipt.stored as { location: string }).location).pathname,
      undefined,
      null,
    );
    const final = await stored.text();
    expect(final.replaceAll('&#39;', "'")).toContain("connect-src 'none'");
    expect(final).not.toContain('/v1/live/');
    expect(final).not.toContain(ORIGIN);
  });
});

/** A small deterministic PRNG, so a failure reproduces from its seed. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('ordering and idempotency under a long random edit sequence', () => {
  it.each([7, 1106])(
    'seed %i: every revision is announced once, in order, keyed by stable ids',
    async (seed) => {
      const random = prng(seed);
      // One step a second keeps a long sequence inside the per-owner update rate.
      let now = new Date('2026-12-15T12:00:00.000Z');
      const registry = new LiveRegistry({
        signingKey: 'local-verification-key-0123456789abcdef',
        origin: () => 'http://127.0.0.1:1',
        clock: () => now,
      });
      const started = await registry.start('owner', { title: 'Random edits' });
      if (!('sessionId' in started)) throw new Error('no session');
      const { sessionId } = started;
      let ids: string[] = [];
      let next = 0;
      let revision = 0;
      let rejected = 0;
      for (let step = 0; step < 120; step += 1) {
        now = new Date(now.getTime() + 1000);
        const roll = random();
        let ops: unknown[];
        if (ids.length === 0 || roll < 0.35) {
          const id = `b${next++}`;
          const at = Math.floor(random() * (ids.length + 1));
          ops = [
            { op: 'add', path: `/blocks/${at}`, value: { type: 'text', id, text: `Text ${id}` } },
          ];
        } else if (roll < 0.6) {
          const id = defined(ids[Math.floor(random() * ids.length)]);
          ops = [{ op: 'replace', path: `/blocks/@${id}/text`, value: `Edited ${step}` }];
        } else if (roll < 0.75) {
          const id = defined(ids[Math.floor(random() * ids.length)]);
          ops = [{ op: 'remove', path: `/blocks/@${id}` }];
        } else if (roll < 0.88 && ids.length > 1) {
          const from = Math.floor(random() * ids.length);
          const to = Math.floor(random() * ids.length);
          ops = [{ op: 'move', from: `/blocks/${from}`, path: `/blocks/${to}` }];
        } else {
          // An invalid commit (a block without its required field) must change nothing.
          ops = [{ op: 'add', path: '/blocks/-', value: { type: 'text', id: `bad${step}` } }];
        }
        const key = `k${step}`;
        const outcome = registry.update('owner', {
          sessionId,
          baseRevision: revision,
          ops,
          idempotencyKey: key,
        });
        // A retry with the same key replays the first outcome and adds no event.
        const before = defined(registry.viewerSession(sessionId)).session.events.since(0);
        const retry = registry.update('owner', {
          sessionId,
          baseRevision: revision,
          ops,
          idempotencyKey: key,
        });
        const after = defined(registry.viewerSession(sessionId)).session.events.since(0);
        expect(retry).toEqual(outcome.ok ? { ...outcome, replayed: true } : outcome);
        expect(after).toEqual(before);
        if (!outcome.ok) {
          rejected += 1;
          expect(['LIVE_REJECTED', 'LIVE_BAD_REQUEST']).toContain(outcome.code);
          continue;
        }
        revision = outcome.revision;
        const snapshot = registry.snapshot('owner', sessionId);
        if (!('spec' in snapshot)) throw new Error('no spec');
        ids = ((snapshot.spec as { blocks: { id: string }[] }).blocks ?? []).map(
          (entry) => entry.id,
        );
        // A stale base revision is refused and names the revision to rebase on.
        if (revision > 1) {
          const stale = registry.update('owner', {
            sessionId,
            baseRevision: revision - 1,
            ops: [],
            idempotencyKey: `stale${step}`,
          });
          expect(stale).toMatchObject({ ok: false, code: 'LIVE_CONFLICT', revision });
        }
      }
      expect(rejected).toBeGreaterThan(0);
      const log = defined(registry.viewerSession(sessionId)).session.events.since(0);
      if (log.kind !== 'events') throw new Error('the buffer should hold this session');
      const events: LiveEvent[] = log.events;
      // seq rises by exactly one; revisions never go back.
      events.forEach((event, index) => {
        if (index > 0) expect(event.seq).toBe(defined(events[index - 1]).seq + 1);
        if (index > 0)
          expect(event.revision).toBeGreaterThanOrEqual(defined(events[index - 1]).revision);
      });
      // Replaying the block events over the planned outlines rebuilds the final order.
      let outline: string[] = [];
      for (const event of events) {
        if (event.type === 'layout.planned')
          outline = (event.outline ?? []).map((entry) => entry.key);
        if (event.type === 'block.committed' || event.type === 'block.replaced') {
          expect(outline[event.index ?? -1]).toBe(event.key);
        }
        if (event.type === 'block.removed') expect(outline).not.toContain(event.key);
        // No content ever rides on an event.
        expect(JSON.stringify(event)).not.toMatch(/Text b\d|Edited \d/u);
      }
      expect(outline).toEqual(ids);
    },
  );
});

describe('the final page is the compile, whatever the live path did', () => {
  it('a rich page finished from a live session equals compile(spec) byte for byte on both surfaces', async () => {
    const registry = new LiveRegistry({
      signingKey: 'local-verification-key-0123456789abcdef',
      origin: () => 'http://127.0.0.1:1',
    });
    const started = await registry.start('owner', { title: 'Rich', theme: 'swiss-clean' });
    if (!('sessionId' in started)) throw new Error('no session');
    let revision = 0;
    // Commit block by block with media reports, like an agent would.
    for (const [index, value] of RICH_BLOCKS.entries()) {
      const outcome = registry.update('owner', {
        sessionId: started.sessionId,
        baseRevision: revision,
        ops: [
          ...(index === 0 ? [{ op: 'add', path: '/policy', value: REMOTE_POLICY }] : []),
          { op: 'add', path: '/blocks/-', value },
        ],
        ...(value.type === 'image'
          ? { media: [{ key: value.id, state: 'pending', width: 1200, height: 800 }] }
          : {}),
        idempotencyKey: `b${index}`,
      });
      if (!outcome.ok) throw new Error(JSON.stringify(outcome));
      revision = outcome.revision;
    }
    const snapshot = registry.snapshot('owner', started.sessionId);
    if (!('spec' in snapshot)) throw new Error('no spec');
    let stored = '';
    const receipt = await registry.finish('owner', started.sessionId, {
      put: async (_id, page) => {
        stored = page;
        return { location: 'memory' };
      },
      read: async () => stored,
    });
    const plain = compile(snapshot.spec);
    expect(receipt).toMatchObject({ ok: true, hash: plain.hash });
    expect(stored).toBe(plain.html);
    expect(compile(structuredClone(snapshot.spec)).html).toBe(plain.html);

    // The hosted surface reaches the same bytes for the same spec.
    const { env } = setup();
    const hosted = await startSession(env, { theme: 'swiss-clean', title: 'Rich' });
    await call(env, 'POST', `/v1/live/${hosted.sessionId}/update`, {
      baseRevision: 0,
      ops: [{ op: 'replace', path: '', value: snapshot.spec }],
      idempotencyKey: 'whole',
    });
    const hostedSpec = (await json(await call(env, 'GET', `/v1/live/${hosted.sessionId}/snapshot`)))
      .spec;
    const hostedReceipt = await json(
      await call(env, 'POST', `/v1/live/${hosted.sessionId}/finish`, {}),
    );
    expect(hostedSpec).toEqual(snapshot.spec);
    expect(hostedReceipt).toMatchObject({ ok: true, hash: plain.hash });
    const location = (hostedReceipt.stored as { location?: unknown } | undefined)?.location;
    expect(typeof location).toBe('string');
    const hostedPage = await handleRequest(new Request(String(location)), env, clock.now);
    expect(hostedPage.status).toBe(200);
    expect(await hostedPage.text()).toBe(plain.html);
  });
});
