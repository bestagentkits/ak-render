/** Internal replies of the document Durable Object, and argument checks its handlers share. */

import { type DocRefusal, docRefusal, refusalStatus } from './document-contract.js';

export function reply(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function refuse(value: DocRefusal): Response {
  return reply(value, refusalStatus(value));
}

export const unavailable = () =>
  docRefusal('DOC_UNAVAILABLE', 'document storage is unavailable; retry shortly');

export function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}
