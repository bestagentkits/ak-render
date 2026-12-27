/**
 * The per-document audit chain (ADR 0006): append-only events in the
 * document's Durable Object, each hashing the one before, so a gap or an edit
 * is visible. Events carry ids only, never a spec, title, summary, token or
 * share capability.
 *
 *   audit-head    { seq, hash }
 *   audit:<seq>   AuditEvent
 *   audit-readers { total, day, seen }
 *
 * Events that only reading causes (`export`, `share.open`) are bounded, since
 * a reader could otherwise grow the chain without limit: one per user, action
 * and target each UTC day, and `readerAuditEvents` in the document's life,
 * after which one `audit.capped` event says that they are no longer recorded.
 */

import { sha256Hex } from '../../../src/hash.js';
import { canonicalStringify, type JsonValue } from '../../../src/json.js';
import type { DurableObjectStorage } from './bindings.js';
import { DOCUMENT_LIMITS } from './document-contract.js';

export type AuditAction =
  | 'create'
  | 'import'
  | 'write'
  | 'restore'
  | 'review'
  | 'export'
  | 'delete'
  | 'undelete'
  | 'transfer'
  | 'visibility'
  | 'grant'
  | 'grant.revoke'
  | 'share.create'
  | 'share.confirm'
  | 'share.revoke'
  | 'share.open'
  | 'manager.appoint'
  | 'audit.capped';

export interface AuditEvent {
  seq: number;
  at: string;
  actor: { userId: string; via: 'user' | 'agent' };
  action: AuditAction;
  target: string;
  prevHash: string;
  hash: string;
}

const HEAD_KEY = 'audit-head';
const READERS_KEY = 'audit-readers';
/** `delete` takes at most this many keys. */
const DELETE_BATCH = 128;
const auditKey = (seq: number) => `audit:${seq}`;

export function auditHash(event: Omit<AuditEvent, 'hash'>): Promise<string> {
  return sha256Hex(canonicalStringify(event as unknown as JsonValue));
}

type NewEvent = Omit<AuditEvent, 'seq' | 'prevHash' | 'hash'>;

/**
 * Append `events` and write `state` with them in one put (at most 128 keys),
 * so a change and its event commit together or not at all, and with them the
 * `alarm` that finishes what the change leaves to do.
 */
async function append(
  storage: DurableObjectStorage,
  events: NewEvent[],
  state: Record<string, unknown>,
  alarm?: number,
): Promise<void> {
  let head = (await storage.get<{ seq: number; hash: string }>(HEAD_KEY)) ?? { seq: 0, hash: '' };
  const entries: Record<string, unknown> = { ...state };
  for (const event of events) {
    const body = { seq: head.seq + 1, prevHash: head.hash, ...event };
    head = { seq: body.seq, hash: await auditHash(body) };
    entries[auditKey(body.seq)] = { ...body, hash: head.hash };
  }
  // Issued with no await between them, so the platform commits both or neither.
  await Promise.all([
    alarm === undefined ? undefined : storage.setAlarm(alarm),
    storage.put({ ...entries, [HEAD_KEY]: head }),
  ]);
}

const READER_ACTIONS: ReadonlySet<AuditAction> = new Set(['export', 'share.open']);

/**
 * Record one event, committing `state` (the change it records) with it. A
 * reader's event, which changes nothing, is recorded only within the bounds
 * above.
 */
export async function appendAudit(
  storage: DurableObjectStorage,
  event: NewEvent,
  state: Record<string, unknown> = {},
  alarm?: number,
): Promise<void> {
  if (!READER_ACTIONS.has(event.action)) return append(storage, [event], state, alarm);
  return appendReader(storage, event);
}

async function appendReader(storage: DurableObjectStorage, event: NewEvent): Promise<void> {
  const stored = await storage.get<{ total: number; day: string; seen: string[] }>(READERS_KEY);
  const total = stored?.total ?? 0;
  if (total >= DOCUMENT_LIMITS.readerAuditEvents) return;
  const day = event.at.slice(0, 10);
  const seen = stored?.day === day ? stored.seen : [];
  const mark = (
    await sha256Hex(`${event.actor.userId}\u0000${event.action}\u0000${event.target}`)
  ).slice(0, 23);
  if (seen.includes(mark)) return;
  const events: NewEvent[] = [event];
  if (total + 1 === DOCUMENT_LIMITS.readerAuditEvents) {
    events.push({ ...event, action: 'audit.capped', target: 'reader-events' });
  }
  await append(storage, events, {
    [READERS_KEY]: { total: total + 1, day, seen: [...seen, mark] },
  });
}

/** Delete any number of keys, a batch at a time. */
export async function deleteKeys(storage: DurableObjectStorage, keys: string[]): Promise<void> {
  for (let start = 0; start < keys.length; start += DELETE_BATCH) {
    await storage.delete(keys.slice(start, start + DELETE_BATCH));
  }
}

/** Newest first, at most `limit`, below `before` when given. */
export async function readAudit(
  storage: DurableObjectStorage,
  limit: number,
  before?: number,
): Promise<{ events: AuditEvent[]; nextCursor?: string }> {
  const head = (await storage.get<{ seq: number }>(HEAD_KEY))?.seq ?? 0;
  const events: AuditEvent[] = [];
  let seq = Math.min(before === undefined ? head : before - 1, head);
  for (; seq >= 1 && events.length < limit; seq -= 1) {
    const event = await storage.get<AuditEvent>(auditKey(seq));
    if (event !== undefined) events.push(event);
  }
  return { events, ...(seq >= 1 ? { nextCursor: String(seq + 1) } : {}) };
}

export async function deleteAudit(storage: DurableObjectStorage): Promise<void> {
  const head = (await storage.get<{ seq: number }>(HEAD_KEY))?.seq ?? 0;
  const events = Array.from({ length: head }, (_, index) => auditKey(index + 1));
  await deleteKeys(storage, [...events, READERS_KEY, HEAD_KEY]);
}
