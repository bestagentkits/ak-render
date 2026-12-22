/**
 * `ak-render compose` with the `deck-outline` intent and `ak-render audit-ui`
 * on a deck. `render` and `validate` of a deck live in `deck/html/cli.ts`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stringify } from 'yaml';
import { auditDeck } from './deck/agent/deck-audit.js';
import {
  composeDeckOutline,
  DECK_OUTLINE_INTENT,
  outlineRefusal,
} from './deck/agent/outline-compose.js';
import { deckWithTheme } from './deck/agent/theme-override.js';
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
function withReport(content: unknown, dir: string): { content: unknown } | { refused: string } {
  if (!isPlainObject(content) || content.reportFile === undefined) return { content };
  const { reportFile, ...rest } = content;
  if (typeof reportFile !== 'string') return { refused: 'must be a file name' };
  if (content.report !== undefined) return { refused: 'pass report or reportFile, not both' };
  if (/^[/\\]|(^|[/\\])\.\.([/\\]|$)/u.test(reportFile)) {
    return { refused: 'must be a relative path beside the input' };
  }
  try {
    const report = readFileSync(resolve(dir, reportFile), 'utf8');
    return { content: { reportRef: reportFile, ...rest, report } };
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    return {
      refused: `cannot read ${JSON.stringify(reportFile)} beside the input: ${missing ? 'no such file' : 'it is not a readable file'}`,
    };
  }
}

/** Flags that leave no trace in the output, with what each one is when unset. */
const UNSET: Record<string, unknown> = {
  json: false,
  compact: false,
  dryRun: false,
  suggest: false,
  themeDiscovery: true,
  profile: false,
  live: false,
};

/**
 * The refusal for a flag a deck command would drop without a word, or
 * undefined. `--profile` reports on the whole invocation, so it always applies.
 */
export function unusedDeckFlag(flags: object, allowed: readonly string[]): string | undefined {
  for (const [name, value] of Object.entries(flags)) {
    if (value === undefined || value === UNSET[name]) continue;
    if (name === 'profile' || name === 'profiler' || allowed.includes(name)) continue;
    const flag =
      name === 'themeDiscovery'
        ? '--no-theme-discovery'
        : `--${name.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}`;
    return `${flag} has no effect on a deck; run the command without it`;
  }
  return undefined;
}

/** The deck text under `--theme`, or the refusal to print. */
export function themedDeckText(
  text: string,
  theme: string | undefined,
): { text: string } | { refused: string } {
  const result = deckWithTheme(text, theme);
  if (!result.ok) return { refused: result.message };
  return { text: theme === undefined ? text : JSON.stringify(result.spec) };
}

export function composeDeckCommand(
  input: Record<string, unknown>,
  options: DeckComposeOptions,
): number {
  const { io, json } = options;
  const read = withReport(input.content, options.dir);
  const theme = options.theme ?? input.theme;
  const composed =
    'refused' in read
      ? outlineRefusal('content.reportFile', read.refused)
      : composeDeckOutline(
          theme === undefined || !isPlainObject(read.content)
            ? read.content
            : { ...read.content, theme },
        );
  if (!composed.ok || composed.spec === undefined) {
    if (json) {
      io.stdout(`${JSON.stringify({ ok: false, diagnostics: composed.diagnostics }, null, 2)}\n`);
    } else report(io, composed.diagnostics);
    return 1;
  }
  if (!json) report(io, composed.diagnostics);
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
    io.stdout(`${audit.slides} slides, ${audit.seconds} seconds\n${audit.scope}\n`);
    for (const f of audit.findings) {
      io.stdout(`${f.severity}: ${f.rule}: ${f.message}${f.fix ? ` (${f.fix})` : ''}\n`);
    }
  }
  const failed =
    failOn !== 'none' && audit.findings.some((f) => f.severity === 'error' || failOn !== 'error');
  return failed ? 1 : 0;
}
