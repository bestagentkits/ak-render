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
import { deckWithTheme } from '../deck/agent/theme-override.js';
import { checkDeck, isDeckSource } from '../deck/html/cli.js';
import { compileDeck, cutFirst } from '../deck/html/compile.js';
import { isDeckDocument } from '../deck/validate.js';
import {
  boundedDiagnostics,
  failure,
  ToolArgumentError,
  type ToolResult,
  text,
} from './mcp-protocol.js';
import { checkComposeFlags, optionalBoolean } from './mcp-tool-definitions.js';

const OVERFLOW = 'allowOverflow: true';

export const isDeckInput = (spec: unknown): boolean =>
  typeof spec === 'string' ? isDeckSource(spec) : isDeckDocument(spec);

/** Refuse an argument a deck call would otherwise drop without a word. */
function accept(args: Record<string, unknown>, allowed: readonly string[], next: string): void {
  const extra = Object.keys(args).find((key) => args[key] !== undefined && !allowed.includes(key));
  if (extra !== undefined) {
    throw new ToolArgumentError(`"${extra}" has no effect on a deck; ${next}`);
  }
}

function themed(args: Record<string, unknown>): unknown {
  const result = deckWithTheme(args.spec, args.theme);
  if (!result.ok) throw new ToolArgumentError(result.message);
  return result.spec;
}

export function validateDeckTool(args: Record<string, unknown>, cwd: string): ToolResult {
  if (args.suggest === true) {
    throw new ToolArgumentError('"suggest" has no effect on a deck; call validate without it');
  }
  accept(args, ['spec', 'suggest', 'allowOverflow'], 'call validate with spec and allowOverflow');
  const { ok, diagnostics, deck } = checkDeck(args.spec, {
    source: '<spec>',
    dir: cwd,
    overflowOption: OVERFLOW,
    ...(optionalBoolean(args, 'allowOverflow') ? { allowOverflow: true } : {}),
  });
  const result = {
    ok,
    kind: 'deck',
    slides: deck?.slides.length ?? 0,
    ...boundedDiagnostics(cutFirst(diagnostics)),
  };
  return ok ? text(result) : failure(result);
}

export function auditDeckTool(args: Record<string, unknown>): ToolResult {
  if (args.preset !== undefined && args.preset !== 'quick') {
    throw new ToolArgumentError(
      'a deck has a static audit only; call audit-ui without "preset", then render and review it in a browser',
    );
  }
  accept(args, ['spec', 'theme', 'preset'], 'call audit-ui with spec only');
  return text(auditDeck(themed(args)));
}

/** Compile the audience copy of a deck to `out`, which the caller has checked. */
export function renderDeckTool(
  args: Record<string, unknown>,
  cwd: string,
  out: string,
): ToolResult {
  accept(
    args,
    ['spec', 'out', 'theme', 'allowOverflow'],
    'call render with spec, out, theme and allowOverflow',
  );
  const { html, diagnostics, ...summary } = compileDeck(themed(args), {
    source: '<spec>',
    modelResolver: createModelResolver(cwd),
    pointCloudResolver: createPointCloudResolver(cwd),
    localAssetCheck: createLocalAssetCheck(cwd),
    overflowOption: OVERFLOW,
    ...(optionalBoolean(args, 'allowOverflow') ? { allowOverflow: true } : {}),
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html, 'utf8');
  return text({ ok: true, out, ...summary, ...boundedDiagnostics(cutFirst(diagnostics)) });
}

export const isDeckCompose = (args: Record<string, unknown>): boolean =>
  args.intent === DECK_OUTLINE_INTENT;

export function composeDeckTool(args: Record<string, unknown>, outPath: () => string): ToolResult {
  checkComposeFlags(args);
  accept(
    args,
    ['intent', 'content', 'theme', 'dryRun', 'returnSpec', 'out'],
    'compose a deck with intent, content, theme, dryRun, returnSpec and out',
  );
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
