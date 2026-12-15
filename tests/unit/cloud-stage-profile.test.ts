import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRequest } from '../../apps/cloud/src/index.js';
import type { StageProfileReport } from '../../src/profile/stage-profile.js';
import { harness, ORIGIN, post, SPEC, TOKEN } from './support/cloud-worker-harness.js';

const MARKER = 'zq-secret-marker-7731';
const SECRET_SPEC = {
  version: 1,
  meta: { title: `${MARKER} title` },
  blocks: [{ type: 'hero', title: `${MARKER} hero`, description: `token sk-${MARKER}` }],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Event = Record<string, unknown>;
type ProfileEvent = StageProfileReport & { event: string; code?: string };

/** Every JSON line the Worker logged, in order. */
function captureLines(): { events: Event[]; raw: string[] } {
  const raw: string[] = [];
  const events: Event[] = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    raw.push(String(line));
    events.push(JSON.parse(String(line)) as Event);
  });
  return { events, raw };
}

function profileOf(events: Event[]): ProfileEvent {
  const lines = events.filter((event) => event['event'] === 'ak-render.stage-profile');
  expect(lines).toHaveLength(1);
  return lines[0] as unknown as ProfileEvent;
}

function profiledHarness(options: Parameters<typeof harness>[0] = {}) {
  const made = harness(options);
  made.env.AK_RENDER_PROFILE = '1';
  return made;
}

let nextId = 1;
function mcpCall(name: string, args: Record<string, unknown>): Request {
  return new Request(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: nextId++,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
}

describe('Worker stage profile', () => {
  it('logs nothing when AK_RENDER_PROFILE is unset', async () => {
    const { events } = captureLines();
    const response = await handleRequest(post('/v1/render', { spec: SECRET_SPEC }), harness().env);
    expect(response.status).toBe(200);
    expect(events).toEqual([]);
  });

  it('keeps the bytes and logs one content-free line per render', async () => {
    const plain = await (
      await handleRequest(post('/v1/render', { spec: SECRET_SPEC }), harness().env)
    ).text();
    const { events, raw } = captureLines();
    const response = await handleRequest(
      post('/v1/render', { spec: SECRET_SPEC }),
      profiledHarness().env,
    );
    expect(await response.text()).toBe(plain);
    const line = profileOf(events);
    expect(raw.join('\n')).not.toContain(MARKER);
    expect(raw.join('\n')).not.toContain(TOKEN);
    expect(line).toMatchObject({ operation: 'render', status: 'ok' });
    expect(line.stages.map((record) => record.stage)).toEqual(
      expect.arrayContaining(['compile', 'compile.body', 'budget']),
    );
  });

  it('shares one requestId across the failure envelope, x-request-id and the profile line', async () => {
    const { events, raw } = captureLines();
    const response = await handleRequest(
      post('/v1/render', {
        spec: { ...SECRET_SPEC, blocks: [{ type: 'nope', title: MARKER }] },
      }),
      profiledHarness().env,
    );
    expect(response.status).toBe(422);
    const body = (await response.json()) as Record<string, unknown>;
    const requestId = response.headers.get('x-request-id');
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(body['requestId']).toBe(requestId);
    const line = profileOf(events);
    expect(line).toMatchObject({
      requestId,
      status: 'failed',
      failedStage: 'compile.normalize',
      code: body['code'],
    });
    const failure = events.find((event) => event['event'] === 'ak-render.failure');
    expect(failure?.['requestId']).toBe(requestId);
    expect(raw.join('\n')).not.toContain(MARKER);
  });

  it('times the share write as share and names it when R2 fails', async () => {
    const ok = profiledHarness();
    const okLog = captureLines();
    expect((await handleRequest(post('/v1/share', { spec: SPEC }), ok.env)).status).toBe(201);
    const shared = profileOf(okLog.events);
    expect(shared).toMatchObject({ operation: 'share', status: 'ok' });
    expect(shared.stages.map((record) => record.stage)).toContain('share');
    vi.restoreAllMocks();

    const { env, r2 } = profiledHarness();
    r2.put = async () => {
      throw new Error(`R2 put failed for ${MARKER}`);
    };
    const { events, raw } = captureLines();
    const response = await handleRequest(post('/v1/share', { spec: SPEC }), env);
    expect(response.status).toBeGreaterThanOrEqual(500);
    const line = profileOf(events);
    expect(line).toMatchObject({
      requestId: response.headers.get('x-request-id'),
      status: 'failed',
      failedStage: 'share',
    });
    expect(raw.join('\n')).not.toContain(MARKER);
  });

  it('times the remote MCP artifact write as store, keyed by the call request id', async () => {
    const { env, r2 } = profiledHarness();
    r2.put = async () => {
      throw new Error('R2 put failed');
    };
    const { events } = captureLines();
    const response = await handleRequest(mcpCall('render', { spec: SECRET_SPEC }), env);
    const body = (await response.json()) as { result: { content: { text: string }[] } };
    const envelope = JSON.parse(body.result.content[0]?.text ?? '{}') as Record<string, unknown>;
    const line = profileOf(events);
    expect(envelope['requestId']).toMatch(/^[0-9a-f-]{36}$/u);
    expect(line).toMatchObject({
      operation: 'render',
      status: 'failed',
      failedStage: 'store',
      requestId: envelope['requestId'],
    });
    const failure = events.find((event) => event['event'] === 'ak-render.failure');
    expect(failure?.['requestId']).toBe(line.requestId);
  });

  it('times a remote MCP shared render as share', async () => {
    const { env } = profiledHarness();
    const { events } = captureLines();
    await handleRequest(mcpCall('render', { spec: SPEC, share: true }), env);
    const line = profileOf(events);
    expect(line.status).toBe('ok');
    expect(line.stages.map((record) => record.stage)).toEqual(
      expect.arrayContaining(['compile', 'budget', 'share']),
    );
  });
});
