/**
 * The end of a deleted document: the restore window, a purge that fails part
 * way, the writes a request may cause while waiting for it, and the staged
 * bodies the alarm may remove.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  call,
  clock,
  create,
  later,
  resetWorld,
  setup,
  spec,
  type User,
} from './support/cloud-document-world.js';

beforeEach(resetWorld);
afterEach(() => {
  vi.unstubAllGlobals();
});

const DAY = 86_400_000;
const HOUR = 3_600_000;
const at = (id: string, rest = '') => `/v1/documents/${id}${rest}`;

async function document() {
  const world = setup();
  const { env, documents, bodies } = world;
  const id = await create(env, 'alice');
  const entry = documents.objects.get(id);
  if (entry === undefined) throw new Error('no document object');
  const { storage } = entry;
  const as = (user: User, method: string, rest = '', body?: unknown) =>
    call(env, user, method, at(id, rest), body);
  return { id, documents, bodies, storage, as };
}

/** A deleted document whose purge removed the bodies and then failed. */
async function halfPurged() {
  const made = await document();
  const { id, documents, bodies, as } = made;
  await as('alice', 'DELETE');
  later(31 * DAY);
  const real = bodies.delete.bind(bodies);
  bodies.delete = async (keys) => {
    bodies.delete = real;
    await real(keys);
    throw new Error('injected delete failure');
  };
  await documents.fire(id);
  return { ...made, retryAt: clock.now.getTime() + HOUR };
}

describe('undelete after the restore window', () => {
  it('is refused before the purge has run', async () => {
    const { storage, as } = await document();
    await as('alice', 'DELETE');
    later(30 * DAY);
    const answer = await as('alice', 'POST', '/undelete', {});
    expect([answer.status, answer.body.code]).toEqual([404, 'DOC_NOT_FOUND']);
    expect(storage.data.get('meta')).toHaveProperty('deletedAt');
  });

  it('is refused while a purge that failed part way waits, and the retry completes', async () => {
    const { id, documents, storage, as } = await halfPurged();
    expect((await as('alice', 'POST', '/undelete', {})).status).toBe(404);
    later(HOUR);
    await documents.fire(id);
    expect(storage.data.get('meta')).toBeUndefined();
  });
});

describe('what a request writes', () => {
  it('is nothing for a caller without access, with or without an alarm set', async () => {
    const { storage, as } = await document();
    await as('alice', 'DELETE');
    const setAlarm = vi.spyOn(storage, 'setAlarm');
    const put = vi.spyOn(storage, 'put');
    expect((await as('mallory', 'GET')).status).toBe(404);
    storage.alarm = undefined;
    expect((await as('mallory', 'GET')).status).toBe(404);
    expect(setAlarm).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('is no alarm when the one set is early enough', async () => {
    const { storage, as } = await document();
    await as('alice', 'DELETE');
    const setAlarm = vi.spyOn(storage, 'setAlarm');
    expect((await as('alice', 'DELETE')).status).toBe(404);
    expect(setAlarm).not.toHaveBeenCalled();
  });

  it('does not pull forward a purge retry that is backing off', async () => {
    const { storage, as, retryAt } = await halfPurged();
    expect(storage.alarm).toBe(retryAt);
    await as('alice', 'DELETE');
    await as('alice', 'POST', '/undelete', {});
    expect(storage.alarm).toBe(retryAt);
  });

  it('puts back a lost alarm for a document the older build deleted', async () => {
    const { id, documents, storage, as } = await document();
    await as('alice', 'DELETE');
    // What that build stored: the deleted head, and no pending record.
    storage.data.delete('index-pending');
    storage.alarm = undefined;
    later(31 * DAY);
    expect((await as('alice', 'DELETE')).status).toBe(404);
    expect(storage.alarm).toBeDefined();
    await documents.fire(id);
    expect(storage.data.get('meta')).toBeUndefined();
  });
});

describe('a staged body that a committed revision names', () => {
  // The two things that remove staged bodies: the alarm, and the next write.
  for (const trigger of ['the alarm', 'the next write'] as const) {
    it(`survives ${trigger}`, async () => {
      const { id, documents, bodies, storage, as } = await document();
      const revise = async (baseRevision: number, title: string) =>
        (await as('alice', 'POST', '/revisions', { baseRevision, spec: spec(title) })).status;
      expect(await revise(1, 'A second draft, longer than the first')).toBe(201);
      const { specHash } = storage.data.get('rev:2') as { specHash: string };
      // Left by a write interrupted here, whose revision the older build then committed.
      storage.data.set('index-pending', { documentId: id, forget: [], staged: [specHash] });
      later(60_000);
      if (trigger === 'the alarm') await documents.fire(id);
      else expect(await revise(2, 'A third draft, longer again than the second')).toBe(201);
      expect(bodies.objects.size).toBe(trigger === 'the alarm' ? 2 : 3);
      expect(storage.data.has('index-pending')).toBe(false);
      // The head is read back from its body.
      expect((await as('alice', 'GET')).status).toBe(200);
    });
  }
});
