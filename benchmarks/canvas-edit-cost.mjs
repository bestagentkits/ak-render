#!/usr/bin/env node
/**
 * What a change to a design costs an agent: the scoped flow (outline, read the
 * layer, preview, apply) against regenerating the whole design (read it all,
 * write it all back). Tokens are an estimate, UTF-8 bytes of the calls and
 * replies divided by four, not a provider count. No model runs here, so model
 * latency is not measured; the times are those of the local commands alone.
 * For a live measurement use `pnpm bench:agent` with a model credential.
 *
 * The scoped flow also has a fixed cost that regenerating does not: the
 * `canvas` tool's listing and instructions sit in the model's context while
 * the tool is enabled. It is reported on its own and added to each scoped
 * total, once, as for a session with one edit.
 *
 * Usage:
 *   pnpm build
 *   node benchmarks/canvas-edit-cost.mjs [--json]
 */

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGrant } from '../dist/canvas/agent/grants.js';
import { createCanvasService } from '../dist/canvas/agent/service.js';
import { createAgentState } from '../dist/canvas/agent/state.js';
import { parseDesign } from '../dist/design/parse.js';
import { serializeDesign } from '../dist/design/serialize.js';
import { CANVAS_INSTRUCTIONS, LOCAL_CANVAS_TOOL } from '../dist/mcp/mcp-canvas-tool.js';

const CARDS = [1, 12, 48];
const RUNS = 5;
const estimate = (value) =>
  Math.ceil(
    Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8') / 4,
  );

/** One artboard of cards, each a frame with a title and two lines of text. */
function design(cards) {
  const nodes = {};
  const board = [];
  for (let at = 0; at < cards; at += 1) {
    const children = ['title', 'body', 'price'].map((part) => `${part}-${at}`);
    for (const [row, id] of children.entries())
      nodes[id] = {
        id,
        type: 'text',
        text: ['Spring sale', 'Everything for the garden', 'From 9 euros'][row],
        textStyle: { fontSize: 16, color: '#111827' },
        x: 16,
        y: 16 + row * 40,
        width: 240,
        height: 32,
      };
    nodes[`card-${at}`] = {
      id: `card-${at}`,
      type: 'frame',
      x: (at % 6) * 320,
      y: Math.floor(at / 6) * 200,
      width: 280,
      height: 160,
      fills: [{ kind: 'solid', color: '#ffffff' }],
      children,
    };
    board.push(`card-${at}`);
  }
  nodes.board = {
    id: 'board',
    type: 'artboard',
    x: 0,
    y: 0,
    width: 1920,
    height: 2000,
    children: board,
  };
  return { format: 'akdesign', version: 1, id: 'design-bench', children: ['board'], nodes };
}

const SCENARIOS = {
  'retitle one card': async (call, revision) => {
    await call({ action: 'inspect', under: 'card-0' });
    await call({ action: 'inspect', ids: ['title-0'] });
    return call({
      action: 'preview',
      baseRevision: revision,
      ops: [{ type: 'set', id: 'title-0', props: { text: 'Summer sale' } }],
    });
  },
  'three variants of one card': async (call, revision) => {
    await call({ action: 'inspect', under: 'card-0' });
    return call({
      action: 'variants',
      objectId: 'card-0',
      baseRevision: revision,
      variants: ['Summer', 'Autumn', 'Winter'].map((season) => ({
        edits: [{ id: 'title-0', props: { text: `${season} sale` } }],
      })),
    });
  },
};

async function once(cards, scenario) {
  const root = mkdtempSync(join(tmpdir(), 'ak-canvas-cost-'));
  try {
    const path = join(root, 'cards.akdesign');
    writeFileSync(path, serializeDesign(design(cards)));
    const before = readFileSync(path, 'utf8');
    const service = createCanvasService({ root, home: join(root, '.home') });
    const cost = { roundTrips: 0, tokens: 0, ms: 0 };
    const call = async (args) => {
      const request = { file: 'cards.akdesign', ...args };
      const started = performance.now();
      const reply = await service.run(request);
      cost.ms += performance.now() - started;
      if (!reply.ok) throw new Error(reply.message);
      cost.roundTrips += 1;
      cost.tokens += estimate(request) + estimate(reply);
      return reply;
    };
    const { document } = parseDesign(before);
    const { revision } = await service.run({ action: 'inspect', file: 'cards.akdesign' });
    createGrant(createAgentState(join(root, '.home')), {
      file: realpathSync(path),
      document,
      objectIds: ['card-0'],
      classes: [],
      sharedDefinitions: [],
      once: false,
    });
    const preview = await SCENARIOS[scenario](call, revision);
    await call({
      action: 'apply',
      proposalId: preview.proposalId,
      baseRevision: revision,
      confirm: true,
    });
    // Regenerating: the whole design is read, and the whole result written back.
    const full = { roundTrips: 2, tokens: estimate(before) + estimate(readFileSync(path, 'utf8')) };
    return { scoped: cost, full };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const { name, description, inputSchema, annotations } = LOCAL_CANVAS_TOOL;
const listing =
  estimate({ name, description, inputSchema, annotations }) + estimate(CANVAS_INSTRUCTIONS);

const results = [];
for (const scenario of Object.keys(SCENARIOS))
  for (const cards of CARDS) {
    const runs = [];
    for (let run = 0; run < RUNS; run += 1) runs.push(await once(cards, scenario));
    const times = runs.map((run) => run.scoped.ms).sort((a, b) => a - b);
    const { scoped, full } = runs[0];
    results.push({
      scenario,
      cards,
      scoped: {
        roundTrips: scoped.roundTrips,
        estimatedTokens: scoped.tokens,
        estimatedTokensWithListing: scoped.tokens + listing,
        localMsMedian: Math.round(times[Math.floor(RUNS / 2)]),
      },
      full: { roundTrips: full.roundTrips, estimatedTokens: full.tokens },
    });
  }

if (process.argv.includes('--json')) {
  console.log(
    JSON.stringify({ tokens: 'estimate: bytes / 4', listingTokens: listing, results }, null, 2),
  );
} else {
  console.log('Estimated tokens (bytes / 4). Times are local commands only; no model runs.');
  console.log(`canvas tool listing and instructions: ${listing}, once per session`);
  for (const r of results)
    console.log(
      `${r.scenario}, ${r.cards} card(s): scoped ${r.scoped.estimatedTokens} in ${r.scoped.roundTrips} calls (${r.scoped.localMsMedian} ms local), ${r.scoped.estimatedTokensWithListing} with the listing, full regeneration ${r.full.estimatedTokens}`,
    );
}
