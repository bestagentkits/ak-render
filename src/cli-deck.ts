/**
 * `ak-render compose` with the `deck-outline` intent and `ak-render audit-ui`
 * on a deck. `render` and `validate` of a deck live in `deck/html/cli.ts`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stringify } from 'yaml';
import { auditDeck } from './deck/agent/deck-audit.js';
import { composeDeckOutline, DECK_OUTLINE_INTENT } from './deck/agent/outline-compose.js';
import { compileDeck } from './deck/html/compile.js';
import type { Diagnostic } from './diagnostics.js';
import { isPlainObject } from './json.js';
import { parseSpec } from './spec/parse.js';

export interface DeckCommandIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** The compose input when the text asks for a deck outline, else undefined. */
export function deckOutlineInput(text: string): Record<string, unknown> | undefined {
  if (!text.includes(DECK_OUTLINE_INTENT)) return undefined;
  try {
    const value = parseSpec(text);
    return isPlainObject(value) && value.intent === DECK_OUTLINE_INTENT ? value : undefined;
  } catch {
    return undefined;
  }
}

export interface DeckComposeOptions {
  /** Where `content.reportFile` is read from. */
  dir: string;
  theme?: string;
  dryRun: boolean;
  json: boolean;
  /** Returns false when the file could not be written. */
  write: (path: string, data: string) => boolean;
  specOut?: string;
  out?: string;
  io: DeckCommandIo;
}

/** `content.reportFile` names a report beside the input file, never above it. */
function withReport(content: unknown, dir: string): unknown {
  if (!isPlainObject(content) || typeof content.reportFile !== 'string') return content;
  const { reportFile, ...rest } = content;
  if (/^[/\\]|(^|[/\\])\.\.([/\\]|$)/u.test(reportFile as string)) {
    throw new TypeError('content.reportFile must be a relative path beside the input');
  }
  return {
    reportRef: reportFile,
    ...rest,
    report: readFileSync(resolve(dir, reportFile as string), 'utf8'),
  };
}

export function composeDeckCommand(
  input: Record<string, unknown>,
  options: DeckComposeOptions,
): number {
  const { io, json } = options;
  let content: unknown;
  try {
    content = withReport(input.content, options.dir);
  } catch (error) {
    io.stderr(`ak-render: ${(error as Error).message}\n`);
    return 2;
  }
  const theme = options.theme ?? input.theme;
  const composed = composeDeckOutline(
    theme === undefined || !isPlainObject(content) ? content : { ...content, theme },
  );
  if (!composed.ok || composed.spec === undefined) {
    if (json) {
      io.stdout(`${JSON.stringify({ ok: false, diagnostics: composed.diagnostics }, null, 2)}\n`);
    } else report(io, composed.diagnostics);
    return 1;
  }
  const specText = stringify(composed.spec);
  if (options.specOut !== undefined && !options.write(options.specOut, specText)) return 2;
  const out = options.dryRun ? undefined : options.out;
  if (out !== undefined && !options.write(out, compileDeck(composed.spec).html)) return 2;
  const slides = (composed.spec.slides as unknown[]).length;
  if (json) {
    const summary = {
      ok: true,
      kind: 'deck',
      slides,
      diagnostics: composed.diagnostics,
      specOut: options.specOut ?? null,
      out: out ?? null,
      ...(options.specOut === undefined ? { spec: composed.spec } : {}),
    };
    io.stdout(`${JSON.stringify(summary, null, 2)}\n`);
  } else if (options.specOut === undefined && out === undefined) io.stdout(specText);
  else io.stdout(`ok: ${slides} slides written to ${out ?? options.specOut}\n`);
  return 0;
}

function report(io: DeckCommandIo, diagnostics: readonly Diagnostic[]): void {
  for (const d of diagnostics) io.stderr(`${d.severity}: ${d.path}: ${d.message}\n`);
}

/** The static deck audit; `failOn` is the severity that fails the command. */
export function auditDeckCommand(
  text: string,
  options: { json: boolean; failOn: string; io: DeckCommandIo },
): number {
  const { io, failOn } = options;
  const audit = auditDeck(text);
  if (options.json) io.stdout(`${JSON.stringify(audit, null, 2)}\n`);
  else {
    io.stdout(`${audit.slides} slides, ${audit.seconds} seconds\n`);
    for (const f of audit.findings) {
      io.stdout(`${f.severity}: ${f.rule}: ${f.message}${f.fix ? ` (${f.fix})` : ''}\n`);
    }
  }
  const failed =
    failOn !== 'none' && audit.findings.some((f) => f.severity === 'error' || failOn !== 'error');
  return failed ? 1 : 0;
}
