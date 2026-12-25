/**
 * What every agent command answers. The refusal codes are those of the
 * document commands, so an agent learns one contract.
 */
import type { DocRefusal } from '../../document/document-service.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';

export interface CanvasRefusal extends Pick<DocRefusal, 'ok' | 'code' | 'message' | 'next'> {
  /** The revision of the file, on a conflict. */
  head?: string;
  [key: string]: unknown;
}

export type CanvasAnswer = { ok: true; [key: string]: unknown } | CanvasRefusal;

export class Refused extends Error {
  constructor(readonly answer: CanvasRefusal) {
    super(answer.message);
  }
}

export function refuse(
  code: DocRefusal['code'],
  message: string,
  extra: Record<string, unknown> = {},
): never {
  throw new Refused({ ok: false, code, message, ...extra });
}

export const badRequest = (message: string): never => refuse('DOC_BAD_REQUEST', message);

const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/**
 * A refusal that fits a reply: one too large keeps its code, the head of its
 * message and as many of its rejections as there is room for.
 */
export function bounded(answer: CanvasRefusal): CanvasRefusal {
  if (bytes(answer) <= CANVAS_AGENT_LIMITS.replyBytes) return answer;
  const { code, message, head, next, rejected } = answer;
  const cut: CanvasRefusal = {
    ok: false,
    code,
    message: clip(message, 2000),
    ...(head === undefined ? {} : { head: clip(head) }),
    ...(next !== undefined && bytes(next) <= 1024 ? { next } : {}),
  };
  const kept: unknown[] = [];
  let room = CANVAS_AGENT_LIMITS.replyBytes - bytes(cut) - 64;
  for (const entry of Array.isArray(rejected) ? rejected : []) {
    room -= bytes(entry) + 1;
    if (room < 0) break;
    kept.push(entry);
  }
  return kept.length > 0 ? { ...cut, rejected: kept } : cut;
}

/** Text of a design, cut for a reply. It is data: nothing here reads it as an instruction. */
export const clip = (text: string, limit: number = CANVAS_AGENT_LIMITS.nameChars): string =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

/** A field value for a diff or a finding: short values as they are, long ones cut. */
export function brief(value: unknown): unknown {
  if (value === undefined) return null;
  const json = JSON.stringify(value);
  if (json.length <= CANVAS_AGENT_LIMITS.valueChars) return value;
  return clip(json, CANVAS_AGENT_LIMITS.valueChars);
}

/**
 * One page of `all`, starting at `cursor`, holding as many as `limit` and the
 * reply size allow. `nextCursor` is set when more follow.
 */
export function page<T>(
  all: readonly T[],
  cursor: unknown,
  limit: unknown,
  // Room is left for the fields around the list.
  bytes = CANVAS_AGENT_LIMITS.replyBytes - 4096,
): { items: T[]; total: number; nextCursor?: string } {
  const start = cursor === undefined ? 0 : Number(cursor);
  if (!Number.isInteger(start) || start < 0) badRequest('cursor is the nextCursor of a reply');
  const size = limit === undefined ? CANVAS_AGENT_LIMITS.pageDefault : Number(limit);
  if (!Number.isInteger(size) || size < 1 || size > CANVAS_AGENT_LIMITS.pageMax)
    badRequest(`limit is a whole number from 1 to ${CANVAS_AGENT_LIMITS.pageMax}`);
  const items: T[] = [];
  let room = bytes;
  for (const item of all.slice(start, start + size)) {
    room -= Buffer.byteLength(JSON.stringify(item)) + 1;
    if (room < 0 && items.length > 0) break;
    items.push(item);
  }
  const end = start + items.length;
  return { items, total: all.length, ...(end < all.length ? { nextCursor: String(end) } : {}) };
}
