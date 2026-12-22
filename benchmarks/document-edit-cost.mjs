#!/usr/bin/env node
/**
 * What one small edit of a saved document costs an agent: the targeted flow
 * (outline, read the block, patch it) against rewriting the whole spec (read
 * the spec, send it back). Tokens are an estimate, UTF-8 bytes of the calls
 * and replies divided by four, not a provider count; no model runs here. Use
 * `agent-ab-harness.mjs` for measured numbers.
 *
 * Usage:
 *   pnpm build
 *   node benchmarks/document-edit-cost.mjs [--json]
 */

import { readFileSync } from 'node:fs';
import { createDocumentService } from '../dist/document/document-service.js';
import { createMemoryDocumentStore } from '../dist/document/memory-store.js';

const FIXTURES = ['research-report', 'benchmark-report', 'incident-report'];
const estimate = (value) => Math.ceil(Buffer.byteLength(JSON.stringify(value), 'utf8') / 4);

/** A service that records what each call and its reply would cost. */
async function session(spec) {
  const service = createDocumentService({
    store: createMemoryDocumentStore({ clock: () => '2026-01-01T00:00:00Z' }),
    actor: { kind: 'agent' },
  });
  const created = await service.create({ spec, documentId: 'bench' });
  if (!created.ok) throw new Error(created.message);
  const cost = { roundTrips: 0, tokens: 0 };
  const call = async (action, args) => {
    const request = { action, documentId: 'bench', ...args };
    const reply = await service[action](request);
    if (!reply.ok) throw new Error(reply.message);
    cost.roundTrips += 1;
    cost.tokens += estimate(request) + estimate(reply);
    return reply;
  };
  return { call, cost };
}

/** Retitle the last top-level block that has a title. */
async function measure(name) {
  const spec = readFileSync(new URL(`../fixtures/pages/${name}.yaml`, import.meta.url), 'utf8');

  const targeted = await session(spec);
  const { outline } = await targeted.call('get', {});
  const block = outline.filter((entry) => entry.in === undefined && entry.text).at(-1);
  await targeted.call('get', { blocks: [block.key] });
  await targeted.call('patch', {
    baseRevision: 1,
    ops: [{ op: 'replace', path: `/blocks/@${block.key}/title`, value: 'Updated title' }],
  });

  const rewrite = await session(spec);
  const full = await rewrite.call('get', { includeSpec: true });
  const next = structuredClone(full.spec);
  next.blocks.find((entry) => entry.id === block.key).title = 'Updated title';
  await rewrite.call('patch', { baseRevision: 1, spec: next });

  return { fixture: name, targeted: targeted.cost, rewrite: rewrite.cost };
}

const results = [];
for (const name of FIXTURES) results.push(await measure(name));
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ estimate: 'bytes/4', results }, null, 2));
} else {
  console.log('Estimated tokens (bytes / 4) and round trips for one title change:');
  for (const { fixture, targeted, rewrite } of results) {
    console.log(
      `${fixture}: targeted ${targeted.tokens} tokens in ${targeted.roundTrips} calls; full rewrite ${rewrite.tokens} tokens in ${rewrite.roundTrips} calls`,
    );
  }
}
