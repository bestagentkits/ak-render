#!/usr/bin/env node
/**
 * What one chart update on a saved deck costs an agent: the targeted flow
 * (outline, read the chart, patch it) against reading and resending the whole
 * deck. Tokens are an estimate, UTF-8 bytes of the calls and replies divided
 * by four, not a provider count. No model runs here, so repair loops are not
 * measured; `agent-ab-harness.mjs` is the live harness.
 *
 * Usage:
 *   pnpm build
 *   node benchmarks/deck-edit-cost.mjs [--json]
 */

import { readFileSync } from 'node:fs';
import { composeDeckOutline } from '../dist/deck/agent/outline-compose.js';
import { createDocumentService } from '../dist/document/document-service.js';
import { createMemoryDocumentStore } from '../dist/document/memory-store.js';

const report = readFileSync(new URL('../fixtures/decks/long-report.md', import.meta.url), 'utf8');
const estimate = (value) => Math.ceil(Buffer.byteLength(JSON.stringify(value), 'utf8') / 4);

const composed = composeDeckOutline({ report, durationMinutes: 20 });
if (!composed.ok) throw new Error(JSON.stringify(composed.diagnostics));
const series = [{ name: 'Revenue', values: [3, 4] }];
const deck = structuredClone(composed.spec);
deck.slides.splice(-1, 0, {
  id: 'revenue',
  layout: 'chart',
  objects: [
    { id: 'revenue-title', type: 'text', slot: 'title', text: 'Revenue' },
    {
      id: 'revenue-chart',
      type: 'chart',
      slot: 'chart',
      chart: 'column',
      categories: ['Q1', 'Q2'],
      series: [{ name: 'Revenue', values: [1, 2] }],
      alt: 'Revenue by quarter.',
    },
  ],
});

/** A service that records what each call and its reply would cost. */
async function session() {
  const service = createDocumentService({
    store: createMemoryDocumentStore({ clock: () => '2026-01-01T00:00:00Z' }),
    actor: { kind: 'agent' },
  });
  const created = await service.create({ spec: deck, documentId: 'bench' });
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

const targeted = await session();
await targeted.call('get', {});
await targeted.call('get', { blocks: ['revenue-chart'] });
await targeted.call('patch', {
  baseRevision: 1,
  ops: [{ op: 'replace', path: '/slides/@revenue/objects/@revenue-chart/series', value: series }],
});

const rewrite = await session();
const full = await rewrite.call('get', { includeSpec: true });
const next = structuredClone(full.spec);
next.slides.find((slide) => slide.id === 'revenue').objects[1].series = series;
await rewrite.call('patch', { baseRevision: 1, spec: next, confirm: true });

// Composing again from the report resends it and discards every manual edit.
const regenerate = {
  roundTrips: 1,
  tokens: estimate({ intent: 'deck-outline', content: { report } }) + estimate(composed.spec),
};

const results = { targeted: targeted.cost, rewrite: rewrite.cost, regenerate };
if (process.argv.includes('--json')) {
  console.log(
    JSON.stringify({ estimate: 'bytes/4', slides: deck.slides.length, results }, null, 2),
  );
} else {
  console.log(`One chart update on a ${deck.slides.length}-slide deck (bytes / 4 estimate):`);
  for (const [name, cost] of Object.entries(results)) {
    console.log(`${name}: ${cost.tokens} tokens in ${cost.roundTrips} calls`);
  }
}
