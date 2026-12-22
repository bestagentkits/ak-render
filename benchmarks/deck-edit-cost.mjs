#!/usr/bin/env node
/**
 * What a deck costs an agent: composing it from a report through the local MCP
 * tool and the command line, then one chart update on the saved deck by the
 * targeted flow (outline, read the chart, patch it), by resending the whole
 * deck, and by composing it again. Tokens are an estimate, UTF-8 bytes of the calls and replies divided
 * by four, not a provider count. No model runs here, so repair loops are not
 * measured.
 *
 * Usage:
 *   pnpm build
 *   node benchmarks/deck-edit-cost.mjs [--json]
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../dist/cli.js';
import { composeDeckOutline } from '../dist/deck/agent/outline-compose.js';
import { createDocumentService } from '../dist/document/document-service.js';
import { createMemoryDocumentStore } from '../dist/document/memory-store.js';
import { handleMcpMessage } from '../dist/mcp-server.js';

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

/** A long report of ordinary shape: prose, bullets and a table per section. */
function longReport() {
  const topics = ['Revenue', 'Retention', 'Support', 'Infrastructure', 'Hiring', 'Sales'];
  const sections = [...topics, ...topics.map((topic) => `${topic} next year`)].map((topic, i) => {
    const paragraph = (n) =>
      Array.from(
        { length: 6 },
        (_, k) =>
          `${topic} moved by ${i + n + k} percent in period ${k + 1}, and the team traced the change to two causes it can act on.`,
      ).join(' ');
    const bullets = Array.from(
      { length: 6 },
      (_, k) => `- ${topic} action ${k + 1}: assign an owner and review the result monthly.`,
    ).join('\n');
    return `## ${topic}\n\n${[1, 2, 3].map(paragraph).join('\n\n')}\n\n${bullets}\n\n| Quarter | Value |\n| --- | --- |\n| Q1 | ${i} |\n| Q2 | ${i + 3} |`;
  });
  return `# Annual review\n\n${sections.join('\n\n')}\n`;
}

/** The real `compose` calls: report inline over MCP, or read from a file. */
async function composing(text) {
  const dir = mkdtempSync(join(tmpdir(), 'deck-cost-'));
  try {
    const mcp = async (extra) => {
      const request = {
        name: 'compose',
        arguments: {
          intent: 'deck-outline',
          content: { report: text, durationMinutes: 20 },
          out: 'deck.html',
          ...extra,
        },
      };
      const reply = await handleMcpMessage(
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: request },
        { cwd: dir, home: dir },
      );
      if (reply.result?.isError !== false && reply.result?.isError !== undefined) {
        throw new Error(JSON.stringify(reply.result));
      }
      return { request: estimate(request), reply: estimate(reply.result) };
    };
    writeFileSync(join(dir, 'report.md'), text);
    const input = 'intent: deck-outline\ncontent: { reportFile: report.md, durationMinutes: 20 }\n';
    writeFileSync(join(dir, 'talk.yaml'), input);
    const cli = async (flags) => {
      let printed = '';
      const print = (chunk) => {
        printed += chunk;
      };
      const argv = ['compose', join(dir, 'talk.yaml'), '--out', join(dir, 'deck.html'), ...flags];
      const code = await run(argv, { stdout: print, stderr: print });
      if (code !== 0) throw new Error(`compose exited ${code}: ${printed}`);
      return { request: estimate(input), reply: estimate(printed) };
    };
    return {
      words: text.split(/\s+/u).filter(Boolean).length,
      report: estimate(text),
      mcp: await mcp({}),
      mcpReturnSpec: await mcp({ returnSpec: true }),
      cliReportFile: await cli([]),
      cliReportFileJson: await cli(['--json']),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const compose = { fixture: await composing(report), long: await composing(longReport()) };

const edit = { targeted: targeted.cost, rewrite: rewrite.cost };
const results = { estimate: 'bytes/4', slides: deck.slides.length, compose, edit };
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(results, null, 2));
} else {
  for (const [name, row] of Object.entries(compose)) {
    console.log(`compose, ${name} report: ${row.words} words, about ${row.report} tokens`);
    for (const path of ['mcp', 'mcpReturnSpec', 'cliReportFile', 'cliReportFileJson']) {
      console.log(`  ${path}: request ${row[path].request}, reply ${row[path].reply}`);
    }
  }
  console.log(`one chart update on a ${deck.slides.length}-slide deck (bytes / 4 estimate):`);
  for (const [name, cost] of Object.entries(edit)) {
    console.log(`  ${name}: ${cost.tokens} tokens in ${cost.roundTrips} calls`);
  }
}
