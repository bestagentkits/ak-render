/**
 * What the local MCP tools do with a deck: the same `validate`, `render`,
 * `audit-ui` and `compose` names, dispatched on `kind: deck`. Replies carry ids
 * and diagnostics, never HTML.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { stringify } from 'yaml';
import { createLocalAssetCheck } from '../assets/local-asset-check.js';
import { createModelResolver } from '../assets/model-assets.js';
import { createPointCloudResolver } from '../assets/point-cloud-assets.js';
import { auditDeck } from '../deck/agent/deck-audit.js';
import { composeDeckOutline, DECK_OUTLINE_INTENT } from '../deck/agent/outline-compose.js';
import { isDeckSource } from '../deck/html/cli.js';
import { compileDeck } from '../deck/html/compile.js';
import { isDeckDocument, validateDeck } from '../deck/validate.js';
import { failure, type ToolResult, text } from './mcp-protocol.js';

export const isDeckInput = (spec: unknown): boolean =>
  typeof spec === 'string' ? isDeckSource(spec) : isDeckDocument(spec);

export function validateDeckTool(spec: unknown): ToolResult {
  const { ok, diagnostics, deck } = validateDeck(spec);
  const result = { ok, kind: 'deck', slides: deck?.slides.length ?? 0, diagnostics };
  return ok ? text(result) : failure(result);
}

export function auditDeckTool(spec: unknown): ToolResult {
  return text(auditDeck(spec));
}

/** Compile the audience copy of a deck to `out`, which the caller has checked. */
export function renderDeckTool(spec: unknown, cwd: string, out: string): ToolResult {
  const { html, diagnostics, ...summary } = compileDeck(spec, {
    source: '<spec>',
    modelResolver: createModelResolver(cwd),
    pointCloudResolver: createPointCloudResolver(cwd),
    localAssetCheck: createLocalAssetCheck(cwd),
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html, 'utf8');
  return text({ ok: true, out, ...summary, diagnostics: diagnostics.slice(0, 10) });
}

export const isDeckCompose = (args: Record<string, unknown>): boolean =>
  args.intent === DECK_OUTLINE_INTENT;

export function composeDeckTool(args: Record<string, unknown>, outPath: () => string): ToolResult {
  const content = args.content as Record<string, unknown> | undefined;
  const composed = composeDeckOutline(
    args.theme === undefined ? content : { ...content, theme: args.theme },
  );
  if (!composed.ok || composed.spec === undefined) {
    return failure({ ok: false, diagnostics: composed.diagnostics });
  }
  const spec = composed.spec;
  const extras = {
    kind: 'deck',
    slides: (spec.slides as unknown[]).length,
    ...(composed.diagnostics.length > 0 ? { diagnostics: composed.diagnostics } : {}),
    ...(args.dryRun === true || args.returnSpec === true ? { spec: stringify(spec) } : {}),
  };
  if (args.dryRun === true) return text({ ok: true, ...extras });
  const out = outPath();
  const { html } = compileDeck(spec);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html, 'utf8');
  return text({ ok: true, out, ...extras });
}
