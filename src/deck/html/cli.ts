/**
 * `ak-render <deck>` and `ak-render validate <deck>`: the command line spots a
 * deck document and hands it here, so no new command or flag is needed.
 */

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createLocalAssetCheck } from '../../assets/local-asset-check.js';
import { createModelResolver } from '../../assets/model-assets.js';
import { createPointCloudResolver } from '../../assets/point-cloud-assets.js';
import type { Diagnostic } from '../../diagnostics.js';
import { isRenderError } from '../../errors.js';
import { printable } from '../../printable.js';
import { parseSpec } from '../../spec/parse.js';
import { isStandardOutput, writeNamed } from '../../write-whole.js';
import { deckEditorOptions } from '../editor/editable-deck.js';
import { compilePresenterDeck } from '../presenter/compile-presenter.js';
import { isDeckDocument, validateDeck } from '../validate.js';
import { type CompileDeckOptions, compileDeck } from './compile.js';

export interface DeckCliContext {
  text: string;
  /** Label for messages. */
  source: string;
  /** Where relative files of the deck live. */
  dir: string;
  out?: string;
  json: boolean;
  /** Downgrade clipped content from an error to a warning. */
  allowOverflow?: boolean;
  /** Fail on content likely to be cut with the fonts of common systems. */
  strict?: boolean;
  /** Write the file that carries its own editor. It holds the private source. */
  editable?: boolean;
  /** Write the presenter console. It holds speaker notes and timing. */
  presenter?: boolean;
  /** A preset named on the command line, used instead of the deck's own theme. */
  theme?: string;
  io: { stdout: (text: string) => void; stderr: (text: string) => void };
}

/** True when the text declares `kind: deck`. Unreadable text is left to the page path. */
export function isDeckSource(text: string): boolean {
  if (!/["']?kind["']?\s*:\s*["']?deck\b/u.test(text)) return false;
  try {
    return isDeckDocument(parseSpec(text));
  } catch {
    return false;
  }
}

function report(context: DeckCliContext, diagnostics: readonly Diagnostic[]): void {
  for (const d of diagnostics) {
    const node = d.nodeId === undefined ? '' : ` [${d.nodeId}]`;
    context.io.stderr(`${d.severity}: ${d.path}${node}: ${d.message}\n`);
  }
}

/** The deck as written, or with the theme the command line asked for. */
function deckInput(context: DeckCliContext): unknown {
  if (context.theme === undefined) return context.text;
  // A deck that is wrong as written is reported as it is written.
  if (!validateDeck(context.text, { source: context.source }).ok) return context.text;
  return { ...(parseSpec(context.text) as object), theme: context.theme };
}

type CheckOptions = Pick<DeckCliContext, 'dir' | 'allowOverflow' | 'strict' | 'editable'> & {
  source: string;
  overflowOption?: string;
};

/** The compile options of a deck in `dir`, as every command that reads one uses them. */
export function deckCompileOptions(context: CheckOptions): CompileDeckOptions {
  return {
    source: context.source,
    modelResolver: createModelResolver(context.dir),
    pointCloudResolver: createPointCloudResolver(context.dir),
    localAssetCheck: createLocalAssetCheck(context.dir),
    ...(context.allowOverflow === true ? { allowOverflow: true } : {}),
    ...(context.strict === true ? { strict: true } : {}),
    ...(context.overflowOption === undefined ? {} : { overflowOption: context.overflowOption }),
  };
}

function compileInput(input: unknown, context: CheckOptions): ReturnType<typeof compileDeck> {
  return compileDeck(input, {
    ...deckCompileOptions(context),
    ...(context.editable === true ? deckEditorOptions() : {}),
  });
}

/** Validation includes what only rendering can tell: whether everything fits. */
export function checkDeck(input: unknown, context: CheckOptions) {
  const checked = validateDeck(input, { source: context.source });
  const { deck } = checked;
  let { ok, diagnostics } = checked;
  if (ok) {
    try {
      diagnostics = compileInput(input, context).diagnostics;
    } catch (error) {
      if (!isRenderError(error)) throw error;
      ok = false;
      const found = error.details?.diagnostics;
      diagnostics = Array.isArray(found)
        ? (found as Diagnostic[])
        : [
            {
              code: error.code,
              severity: 'error',
              message: error.message,
              path: error.path ?? '$',
            },
          ];
    }
  }
  return { ok, deck, diagnostics };
}

/** The page a deck command works from; a refusal is thrown as a `RenderError`. */
export function compileDeckContext(context: DeckCliContext): ReturnType<typeof compileDeck> {
  return compileInput(deckInput(context), { ...context, overflowOption: '--allow-overflow' });
}

/** The presenter console of a deck, as `--presenter` writes it. */
export function compilePresenter(
  input: unknown,
  context: CheckOptions,
): ReturnType<typeof compileDeck> {
  return compilePresenterDeck(input, {
    source: context.source,
    modelResolver: createModelResolver(context.dir),
    pointCloudResolver: createPointCloudResolver(context.dir),
    localAssetCheck: createLocalAssetCheck(context.dir),
    allowOverflow: context.allowOverflow === true,
    strict: context.strict === true,
    overflowOption: '--allow-overflow',
  });
}

/** What the person is told about a file that must not be handed out. */
const PRIVATE_FILE =
  'note: this file holds speaker notes and timing; keep it to yourself and publish the deck without --presenter\n';

export function validateDeckCommand(context: DeckCliContext): number {
  const { ok, deck, diagnostics } = checkDeck(deckInput(context), {
    ...context,
    overflowOption: '--allow-overflow',
  });
  if (context.json) {
    context.io.stdout(
      `${JSON.stringify({ ok, kind: 'deck', slides: deck?.slides.length ?? 0, diagnostics }, null, 2)}\n`,
    );
  } else {
    if (ok)
      context.io.stdout(
        printable(
          `ok: ${context.source}\n  title: ${deck?.meta.title}\n  slides: ${deck?.slides.length}\n`,
        ),
      );
    report(context, diagnostics);
  }
  return ok ? 0 : 1;
}

export function renderDeckCommand(context: DeckCliContext): number {
  let result: ReturnType<typeof compileDeck>;
  try {
    result =
      context.presenter === true
        ? compilePresenter(deckInput(context), context)
        : compileDeckContext(context);
  } catch (error) {
    if (!isRenderError(error)) throw error;
    context.io.stderr(`ak-render: ${error.message} (${error.path ?? '$'})\n`);
    const diagnostics = error.details?.diagnostics;
    if (Array.isArray(diagnostics)) report(context, diagnostics as Diagnostic[]);
    return 1;
  }
  const { html, diagnostics, ...summary } = result;
  // When the page goes to standard output, the receipt does not. Asked before
  // the write, which may replace the file standard output is.
  const say =
    context.out === undefined || isStandardOutput(context.out)
      ? context.io.stderr
      : context.io.stdout;
  if (context.out !== undefined) {
    try {
      mkdirSync(dirname(resolve(context.out)), { recursive: true });
      writeNamed(context.out, html);
    } catch (error) {
      context.io.stderr(
        `ak-render: cannot write ${context.out}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 2;
    }
  } else context.io.stdout(html);
  if (context.json) {
    say(
      `${JSON.stringify(
        {
          source: context.source,
          out: context.out ?? null,
          kind: 'deck',
          ...(context.presenter === true ? { presenter: true, private: true } : {}),
          ...summary,
          warnings: diagnostics,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    const line = `${summary.slides} slides, ${summary.bytes} bytes, hash ${summary.hash}`;
    if (context.out === undefined) say(`ak-render: ${line}\n`);
    else say(`wrote ${line} to ${context.out}\n`);
    report(context, diagnostics);
  }
  if (context.presenter === true && !context.json) context.io.stderr(PRIVATE_FILE);
  return 0;
}
