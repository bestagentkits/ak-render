import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { FAILURE_CLASSES, FAILURE_CODES } from '../../apps/cloud/src/failure.js';
import {
  composeSpec,
  createFileStore,
  MAX_PUBLISH_STORE_ATTEMPTS,
  PUBLISH_FAILURE_CLASSES,
  PUBLISH_FAILURE_CODES,
  type PublishArtifact,
  type PublishReceipt,
  type PublishStore,
  publish,
  type RecalledPublication,
  render,
  type StoredPublication,
} from '../../src/index.js';

const INPUT = parse(
  readFileSync(
    fileURLToPath(new URL('../../fixtures/compose/investment-report.input.yaml', import.meta.url)),
    'utf8',
  ),
) as { intent: string; content: Record<string, unknown> };

const SPEC = {
  version: 1,
  meta: { title: 'Publish' },
  blocks: [
    { type: 'hero', title: 'Publish' },
    { type: 'text', text: 'One call from content to a verified page.' },
  ],
};

const ENVELOPE = 'version: 1\nmeta:\n  title: Repair\nblocks:\n';
/** A badge tone in the wrong case: the one safe fix is `enum/case`. */
const REPAIRABLE = `${ENVELOPE}  - type: badge\n    text: x\n    tone: DANGER\n`;
/** An unknown block type: every suggestion is a guess. */
const AMBIGUOUS = `${ENVELOPE}  - type: calout\n    title: Note\n`;

const sha256 = (text: string) =>
  `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

interface MemoryStoreOptions {
  /** Make `put` throw on these attempt numbers (1-based). */
  failPuts?: number[];
  /** Make every `put` hang. */
  hang?: boolean;
  /** Bytes `read` returns instead of what was stored. */
  tamper?: string;
  remembers?: boolean;
  shares?: boolean;
  /** Make every `commit` throw, leaving the record `pending`. */
  failCommit?: boolean;
}

/** An in-memory store with idempotency records, failure injection and a call log. */
function memoryStore(options: MemoryStoreOptions = {}) {
  const pages = new Map<string, string>();
  const records = new Map<string, RecalledPublication & { location?: string }>();
  let puts = 0;
  let next = 0;
  const store: PublishStore = {
    shares: options.shares ?? true,
    remembers: options.remembers ?? true,
    async recall(key) {
      return records.get(key);
    },
    async put(artifact: PublishArtifact): Promise<StoredPublication> {
      puts += 1;
      if (options.hang) return new Promise<never>(() => {});
      const key = artifact.idempotencyKey;
      const earlier = key === undefined ? undefined : records.get(key)?.location;
      if (earlier === undefined) next += 1;
      const location = earlier ?? `page-${next}`;
      if (key !== undefined) {
        records.set(key, { state: 'pending', fingerprint: artifact.fingerprint, location });
      }
      if (options.failPuts?.includes(puts)) throw new Error('bucket offline');
      pages.set(location, artifact.html);
      return {
        location,
        url: `https://render.example.test/v1/artifact/${location}`,
        expiresAt: '2026-12-14T15:00:00.000Z',
        shared: artifact.visibility === 'share',
      };
    },
    async read(stored) {
      return options.tamper ?? pages.get(stored.location);
    },
    async commit(artifact, stored, receipt) {
      if (options.failCommit) throw new Error('record write failed');
      if (artifact.idempotencyKey === undefined) return;
      records.set(artifact.idempotencyKey, {
        state: 'committed',
        fingerprint: artifact.fingerprint,
        receipt,
        stored,
        location: stored.location,
      });
    },
  };
  return { store, pages, puts: () => puts };
}

const workspace = mkdtempSync(join(tmpdir(), 'ak-render-publish-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

describe('publish: success', () => {
  it('publishes typed report content in one call with a verified receipt', async () => {
    const { store, pages } = memoryStore();
    const receipt = await publish(INPUT, { store });
    const spec = composeSpec(INPUT).spec;
    const html = render(spec);
    expect(receipt).toMatchObject({
      ok: true,
      status: 'saved-private',
      phase: 'verify',
      quality: 'standard',
      visibility: 'private',
      shared: false,
      artifactHash: sha256(html),
      artifactUrl: 'https://render.example.test/v1/artifact/page-1',
      expiresAt: '2026-12-14T15:00:00.000Z',
      attempts: { store: 1 },
      auditSummary: { preset: 'quick', gate: 'error' },
    });
    expect(receipt.failure).toBeUndefined();
    expect(receipt.specHash).toMatch(/^s-/u);
    // The stored bytes are exactly what render(spec) emits: render is unchanged,
    // and the page keeps its no-JS and print behaviour.
    expect(pages.get('page-1')).toBe(html);
    expect(html).toContain('@media print');
  });

  it('publishes an existing spec byte-identical to render(spec)', async () => {
    const { store, pages } = memoryStore();
    const receipt = await publish({ spec: SPEC }, { store });
    expect(receipt.ok).toBe(true);
    expect(pages.get('page-1')).toBe(render(SPEC));
    expect(receipt.repairs).toBeUndefined();
  });

  it('reports a share as published only when shared', async () => {
    const { store } = memoryStore();
    const receipt = await publish({ spec: SPEC }, { store, visibility: 'share' });
    expect(receipt).toMatchObject({ ok: true, status: 'published', shared: true });
  });

  it('applies only the safe repair and logs it', async () => {
    const { store, pages } = memoryStore();
    const receipt = await publish({ spec: REPAIRABLE }, { store });
    expect(receipt).toMatchObject({ ok: true, repairs: { count: 1, rules: ['enum/case'] } });
    expect(pages.get('page-1')).toContain('x');
  });
});

describe('publish: refusals before storage', () => {
  it('refuses an ambiguous spec with its suggested fixes and stores nothing', async () => {
    const { store, puts } = memoryStore();
    const receipt = await publish({ spec: AMBIGUOUS }, { store });
    expect(receipt).toMatchObject({
      ok: false,
      status: 'failed',
      phase: 'repair',
      shared: false,
      failure: {
        code: 'SPEC_INVALID',
        failure: 'SPEC_INVALID',
        phase: 'compile',
        retryable: false,
      },
    });
    const unknown = receipt.diagnostics.find((item) => item.code === 'SPEC_UNKNOWN_BLOCK');
    expect(unknown?.fixes?.every((fix) => fix.classification === 'ambiguous')).toBe(true);
    expect(receipt.artifactUrl).toBeUndefined();
    expect(puts()).toBe(0);
  });

  it('strict never repairs', async () => {
    const { store } = memoryStore();
    const receipt = await publish({ spec: REPAIRABLE }, { store, quality: 'strict' });
    expect(receipt).toMatchObject({
      ok: false,
      phase: 'validate',
      failure: { code: 'SPEC_INVALID' },
    });
  });

  it('refuses content that does not fit the intent at compose', async () => {
    const { store } = memoryStore();
    const receipt = await publish(
      { intent: 'investment-report', content: { title: 'No thesis' } },
      { store },
    );
    expect(receipt).toMatchObject({
      ok: false,
      phase: 'compose',
      failure: { code: 'SPEC_INVALID' },
    });
    expect(receipt.diagnostics.length).toBeGreaterThan(0);
  });

  it.each([
    ['an empty object', {}],
    ['both intent and spec', { intent: 'investment-report', content: {}, spec: SPEC }],
    ['an unknown field', { spec: SPEC, share: true }],
    ['a non-object', 'hello'],
  ])('refuses the wrong input shape: %s', async (_, input) => {
    const receipt = await publish(input, { store: memoryStore().store });
    expect(receipt).toMatchObject({ ok: false, phase: 'input', failure: { code: 'BAD_REQUEST' } });
  });

  it('names a spec for a newer contract', async () => {
    const receipt = await publish(
      { spec: { ...SPEC, version: 99 } },
      { store: memoryStore().store },
    );
    expect(receipt.failure?.code).toBe('CONTRACT_MISMATCH');
  });

  it.each([
    ['quality', { quality: 'perfect' }],
    ['visibility', { visibility: 'everyone' }],
    ['idempotencyKey', { idempotencyKey: 'has space' }],
    ['storeAttempts', { storeAttempts: MAX_PUBLISH_STORE_ATTEMPTS + 1 }],
    ['timeouts', { timeouts: { store: 0 } }],
  ])('refuses a bad %s option', async (_, extra) => {
    const receipt = await publish(
      { spec: SPEC },
      { store: memoryStore().store, ...(extra as object) },
    );
    expect(receipt).toMatchObject({ ok: false, phase: 'input', failure: { code: 'BAD_REQUEST' } });
  });

  it('refuses a share on a store that keeps private pages only', async () => {
    const { store, puts } = memoryStore({ shares: false });
    const receipt = await publish({ spec: SPEC }, { store, visibility: 'share' });
    expect(receipt).toMatchObject({ ok: false, failure: { code: 'SHARE_UNAVAILABLE' } });
    expect(puts()).toBe(0);
  });

  it('gates on the quick audit: strict refuses a warning, standard keeps it', async () => {
    const wide = {
      version: 1,
      meta: { title: 'Wide' },
      blocks: [
        {
          type: 'table',
          title: 'Wide',
          columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
          rows: [['1', '2', '3', '4', '5', '6', '7', '8']],
        },
      ],
    };
    const strict = await publish({ spec: wide }, { store: memoryStore().store, quality: 'strict' });
    expect(strict).toMatchObject({
      ok: false,
      phase: 'audit',
      failure: { code: 'AUDIT_FAILED', phase: 'audit' },
      auditSummary: { gate: 'warning', counts: { warning: 1 } },
    });
    expect(strict.auditSummary?.findings[0]?.rule).toBe('ui/wide-table');
    const standard = await publish({ spec: wide }, { store: memoryStore().store });
    expect(standard.ok).toBe(true);
    const draft = await publish({ spec: wide }, { store: memoryStore().store, quality: 'draft' });
    expect(draft.auditSummary).toMatchObject({ preset: 'skipped', gate: 'none' });
  });
});

describe('publish: storage, verification and bounds', () => {
  it('never claims success when storage is unavailable after compile', async () => {
    const { store, puts } = memoryStore({ failPuts: [1, 2, 3] });
    const receipt = await publish({ spec: SPEC }, { store });
    expect(receipt).toMatchObject({
      ok: false,
      status: 'failed',
      phase: 'store',
      shared: false,
      attempts: { store: 2 },
      failure: { code: 'STORAGE_UNAVAILABLE', retryable: true },
    });
    expect(receipt.artifactUrl).toBeUndefined();
    expect(receipt.expiresAt).toBeUndefined();
    expect(receipt.artifactHash).toBeUndefined();
    // The compiled identity is still reported, so a retry can be compared.
    expect(receipt.specHash).toMatch(/^s-/u);
    expect(puts()).toBe(2);
  });

  it('retries a transient store failure within the cap', async () => {
    const { store } = memoryStore({ failPuts: [1] });
    const receipt = await publish({ spec: SPEC }, { store });
    expect(receipt).toMatchObject({ ok: true, attempts: { store: 2 } });
  });

  it('caps retries hard at MAX_PUBLISH_STORE_ATTEMPTS', async () => {
    const { store, puts } = memoryStore({ failPuts: [1, 2, 3, 4, 5] });
    const receipt = await publish(
      { spec: SPEC },
      { store, storeAttempts: MAX_PUBLISH_STORE_ATTEMPTS },
    );
    expect(receipt.attempts.store).toBe(MAX_PUBLISH_STORE_ATTEMPTS);
    expect(puts()).toBe(MAX_PUBLISH_STORE_ATTEMPTS);
  });

  it('fails verification when the stored bytes differ', async () => {
    const { store } = memoryStore({ tamper: '<!doctype html><p>other</p>' });
    const receipt = await publish({ spec: SPEC }, { store });
    expect(receipt).toMatchObject({
      ok: false,
      phase: 'verify',
      failure: { code: 'VERIFY_FAILED', phase: 'verify' },
    });
    expect(receipt.artifactUrl).toBeUndefined();
  });

  it('times out a store that never answers', async () => {
    const { store } = memoryStore({ hang: true });
    const receipt = await publish(
      { spec: SPEC },
      { store, storeAttempts: 1, timeouts: { store: 20 } },
    );
    expect(receipt).toMatchObject({ ok: false, phase: 'store', failure: { code: 'TIMEOUT' } });
  });

  it('times out a compile that runs past its ceiling and stores nothing', async () => {
    const { store, puts } = memoryStore();
    let now = 0;
    const receipt = await publish(
      { spec: SPEC },
      {
        store,
        timeouts: { compile: 1_000 },
        clock: () => {
          now += 1_100;
          return now;
        },
      },
    );
    expect(receipt).toMatchObject({
      ok: false,
      phase: 'compile',
      failure: { code: 'TIMEOUT', retryable: false },
    });
    expect(puts()).toBe(0);
  });
});

describe('publish: idempotency', () => {
  it('replays the first receipt without storing again', async () => {
    const { store, puts } = memoryStore();
    const first = await publish(INPUT, { store, idempotencyKey: 'report-1' });
    const second = await publish(INPUT, { store, idempotencyKey: 'report-1' });
    expect(first.ok).toBe(true);
    expect(second).toEqual({ ...first, replayed: true });
    expect(puts()).toBe(1);
  });

  it('refuses a key reused for different content', async () => {
    const { store, puts } = memoryStore();
    await publish({ spec: SPEC }, { store, idempotencyKey: 'k' });
    const other = await publish(
      { spec: { ...SPEC, meta: { title: 'Other' } } },
      { store, idempotencyKey: 'k' },
    );
    expect(other).toMatchObject({ ok: false, failure: { code: 'IDEMPOTENCY_CONFLICT' } });
    expect(puts()).toBe(1);
  });

  it('refuses a different request under a key whose record is still pending', async () => {
    // The page is stored and verified, but the commit that records it fails.
    const { store, pages } = memoryStore({ failCommit: true });
    const first = await publish({ spec: SPEC }, { store, idempotencyKey: 'k' });
    expect(first).toMatchObject({
      ok: true,
      artifactUrl: 'https://render.example.test/v1/artifact/page-1',
    });
    const other = await publish(
      { spec: { ...SPEC, meta: { title: 'Other' } } },
      { store, idempotencyKey: 'k' },
    );
    expect(other).toMatchObject({ ok: false, failure: { code: 'IDEMPOTENCY_CONFLICT' } });
    expect(pages.get('page-1')).toBe(render(SPEC));
    // The very same request is a retry and still succeeds at the same URL.
    const retried = await publish({ spec: SPEC }, { store, idempotencyKey: 'k' });
    expect(retried).toMatchObject({ ok: true, artifactUrl: first.artifactUrl });
    expect([...pages.keys()]).toEqual(['page-1']);
  });

  it('a retry after a failed store reuses the same location', async () => {
    const { store, pages } = memoryStore({ failPuts: [1] });
    const failed = await publish({ spec: SPEC }, { store, idempotencyKey: 'k', storeAttempts: 1 });
    expect(failed.ok).toBe(false);
    const retried = await publish({ spec: SPEC }, { store, idempotencyKey: 'k' });
    expect(retried).toMatchObject({
      ok: true,
      artifactUrl: 'https://render.example.test/v1/artifact/page-1',
    });
    expect([...pages.keys()]).toEqual(['page-1']);
  });
});

describe('publish: local file store', () => {
  it('writes the page, reads it back, and replays without rewriting', async () => {
    const out = join(workspace, 'report.html');
    const store = createFileStore({ out });
    const first = await publish(INPUT, { store, retainSpec: true });
    expect(first).toMatchObject({ ok: true, status: 'saved-private', out, shared: false });
    expect(first.artifactUrl).toBeUndefined();
    expect(first.artifactHash).toBe(sha256(readFileSync(out, 'utf8')));
    expect(first.spec).toBe(join(workspace, 'report.spec.yaml'));
    expect(parse(readFileSync(join(workspace, 'report.spec.yaml'), 'utf8'))).toEqual(
      composeSpec(INPUT).spec,
    );
    const second = await publish(INPUT, { store });
    expect(second).toMatchObject({ ok: true, replayed: true, artifactHash: first.artifactHash });
  });

  it('replaces a stale file and refuses a share', async () => {
    const out = join(workspace, 'stale.html');
    writeFileSync(out, 'old', 'utf8');
    const store = createFileStore({ out });
    const receipt: PublishReceipt = await publish({ spec: SPEC }, { store });
    expect(receipt.replayed).toBeUndefined();
    expect(readFileSync(out, 'utf8')).toBe(render(SPEC));
    const shared = await publish({ spec: SPEC }, { store, visibility: 'share' });
    expect(shared.failure?.code).toBe('SHARE_UNAVAILABLE');
  });

  it('refuses a non-HTML output path and a non-spec specOut', () => {
    expect(() => createFileStore({ out: join(workspace, 'page.yaml') })).toThrow(/\.html/u);
    expect(() =>
      createFileStore({ out: join(workspace, 'page.html'), specOut: join(workspace, 'x.sh') }),
    ).toThrow(/specOut/u);
  });

  it('never replaces a different file at the default spec path', async () => {
    const out = join(workspace, 'source.html');
    const source = join(workspace, 'source.spec.yaml');
    const authored = '# my notes\nversion: 1\nmeta:\n  title: Mine\nblocks: []\n';
    writeFileSync(source, authored, 'utf8');
    const refused = await publish(
      { spec: SPEC },
      { store: createFileStore({ out }), retainSpec: true },
    );
    expect(refused).toMatchObject({
      ok: false,
      status: 'failed',
      phase: 'store',
      failure: { code: 'BAD_REQUEST', retryable: false },
    });
    expect(refused.failure?.message).toContain(source);
    expect(refused.failure?.remediation).toMatch(/specOut/u);
    expect(readFileSync(source, 'utf8')).toBe(authored);
    expect(() => readFileSync(out, 'utf8')).toThrow();
    // An explicit specOut is the caller's choice: it replaces that file.
    const explicit = await publish(
      { spec: SPEC },
      { store: createFileStore({ out, specOut: source }), retainSpec: true },
    );
    expect(explicit).toMatchObject({ ok: true, spec: source });
    expect(parse(readFileSync(source, 'utf8'))).toEqual(SPEC);
  });

  it('remembers a key: a replay returns the receipt, a different request conflicts', async () => {
    const out = join(workspace, 'keyed.html');
    const store = createFileStore({ out });
    const first = await publish({ spec: SPEC }, { store, idempotencyKey: 'weekly' });
    expect(first.ok).toBe(true);
    const record = readFileSync(join(workspace, 'keyed.publish.json'), 'utf8');
    expect(JSON.parse(record)).toMatchObject({
      version: 1,
      key: expect.stringMatching(/^sha256:[0-9a-f]{64}$/u),
      state: 'committed',
    });
    const replay = await publish({ spec: SPEC }, { store, idempotencyKey: 'weekly' });
    expect(replay).toEqual({ ...first, replayed: true });
    const other = await publish(
      { spec: { ...SPEC, meta: { title: 'Other' } } },
      { store: createFileStore({ out }), idempotencyKey: 'weekly' },
    );
    expect(other).toMatchObject({
      ok: false,
      failure: { code: 'IDEMPOTENCY_CONFLICT', failure: 'IDEMPOTENCY_CONFLICT' },
    });
    expect(readFileSync(out, 'utf8')).toBe(render(SPEC));
    // A new key is a new publication of this file.
    const fresh = await publish(
      { spec: { ...SPEC, meta: { title: 'Other' } } },
      { store, idempotencyKey: 'weekly-2' },
    );
    expect(fresh.ok).toBe(true);
  });
});

describe('publish: local file store, files it does not own', () => {
  it.each([
    ['a JSON file that is not a record', '{"a":1}\n'],
    ['a file that is not JSON', 'not json at all\n'],
  ])('refuses %s at <name>.publish.json and writes nothing', async (_label, foreign) => {
    const name = `foreign-${foreign.length}`;
    const out = join(workspace, `${name}.html`);
    const recordPath = join(workspace, `${name}.publish.json`);
    writeFileSync(recordPath, foreign, 'utf8');
    const refused = await publish(
      { spec: SPEC },
      { store: createFileStore({ out }), idempotencyKey: 'k' },
    );
    expect(refused).toMatchObject({
      ok: false,
      phase: 'store',
      failure: { code: 'BAD_REQUEST', retryable: false },
    });
    expect(refused.failure?.message).toContain(recordPath);
    expect(refused.failure?.remediation).toMatch(/out/u);
    expect(readFileSync(recordPath, 'utf8')).toBe(foreign);
    expect(() => readFileSync(out, 'utf8')).toThrow();
  });

  it('refuses a specOut that is the page record, even with no record yet', async () => {
    const out = join(workspace, 'self.html');
    const refused = await publish(
      { spec: SPEC },
      {
        store: createFileStore({ out, specOut: join(workspace, 'SELF.publish.json') }),
        retainSpec: true,
      },
    );
    expect(refused).toMatchObject({ ok: false, failure: { code: 'BAD_REQUEST' } });
    expect(() => readFileSync(out, 'utf8')).toThrow();
  });
});

describe('publish failure taxonomy', () => {
  it('matches the hosted failure classes for every code the Worker can return', () => {
    for (const code of PUBLISH_FAILURE_CODES) {
      if (code === 'SHARE_UNAVAILABLE' || code === 'MIRROR_FAILED' || code === 'STORE_MISMATCH')
        continue;
      expect(FAILURE_CODES as readonly string[], code).toContain(code);
      const hosted = FAILURE_CLASSES[code as (typeof FAILURE_CODES)[number]];
      expect(hosted.phase, code).toBe(PUBLISH_FAILURE_CLASSES[code].phase);
      expect(hosted.retryable, code).toBe(PUBLISH_FAILURE_CLASSES[code].retryable);
      expect(hosted.remediation, code).toBe(PUBLISH_FAILURE_CLASSES[code].remediation);
    }
  });
});
