/**
 * `ak-render design`: three looks of one deck, an approved brand kit brought in
 * from local files, and bounded repairs. Review is `audit-ui` on the deck.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { createLocalAssetCheck } from './assets/local-asset-check.js';
import { createModelResolver } from './assets/model-assets.js';
import { createPointCloudResolver } from './assets/point-cloud-assets.js';
import type { DeckCommandIo } from './cli-deck.js';
import { overwritesInput } from './cli-output-guard.js';
import { importBrand } from './deck/design/brand-import.js';
import { repairDeck } from './deck/design/repair.js';
import { deckVariants } from './deck/design/variants.js';
import type { DeckDocument } from './deck/types.js';
import { printable } from './printable.js';

export const DESIGN_USAGE = [
  'ak-render design variants <deck> --out <folder> [--json]',
  'ak-render design brand <deck> <kit.yaml> --out <deck.yaml> [--json]',
  'ak-render design repair <deck> --out <deck.yaml> [--json]',
].join('\n  ');

export interface DesignContext {
  io: DeckCommandIo;
  json: boolean;
  out?: string;
  /** The deck's path as given, `-` for standard input. */
  input: string;
  /** The deck text and the folder its relative files live in. */
  text: string;
  dir: string;
  /** Returns false when the file could not be written. */
  write: (path: string, data: string) => boolean;
}

const yaml = (deck: DeckDocument): string => stringify(deck, { lineWidth: 0 });

function say(context: DesignContext, report: object, lines: string[]): void {
  context.io.stdout(
    context.json ? `${JSON.stringify(report, null, 2)}\n` : printable(`${lines.join('\n')}\n`),
  );
}

function refuse(context: DesignContext, message: string, code = 1): number {
  if (context.json) say(context, { ok: false, message }, []);
  else context.io.stderr(`ak-render: ${message}\n`);
  return code;
}

/** The refusal for the first output that would replace a file that was read. */
function replaced(outputs: readonly string[], read: readonly string[]): string | undefined {
  for (const out of outputs) {
    // `new/../kit.yaml` is the kit once the new folder has been made.
    const source = read.find((file) =>
      [out, resolve(out)].some((path) => overwritesInput(path, file)),
    );
    if (source !== undefined) {
      const what = source === '-' ? 'the input' : source;
      return `writing ${out} would replace ${what}; choose another --out`;
    }
  }
  return undefined;
}

function variants(context: DesignContext, out: string): number {
  const result = deckVariants(context.text, {
    modelResolver: createModelResolver(context.dir),
    pointCloudResolver: createPointCloudResolver(context.dir),
    localAssetCheck: createLocalAssetCheck(context.dir),
  });
  if (!result.ok) {
    const first = result.diagnostics.find((d) => d.severity === 'error');
    return refuse(context, `the deck is not valid: ${first?.path}: ${first?.message}`);
  }
  const written = result.variants.map((variant) => ({
    name: variant.name,
    summary: variant.summary,
    file: join(out, `${variant.name}.yaml`),
    changed: variant.changed.length,
    deck: variant.deck,
  }));
  const clash = replaced(
    written.map((v) => v.file),
    [context.input],
  );
  if (clash !== undefined) return refuse(context, clash, 2);
  for (const { file, deck } of written) {
    if (!context.write(file, yaml(deck))) return 2;
  }
  say(
    context,
    { ok: true, variants: written.map(({ deck: _deck, ...rest }) => rest) },
    written.map((v) => `${v.file}: ${v.summary} (${v.changed} slides recomposed)`),
  );
  return 0;
}

function brand(context: DesignContext, out: string, kit: string | undefined): number {
  if (kit === undefined) return refuse(context, 'design brand needs the kit file');
  let text: string;
  try {
    text = readFileSync(kit, 'utf8');
  } catch {
    return refuse(context, `cannot read ${kit}`);
  }
  const result = importBrand(context.text, text, dirname(resolve(kit)));
  if (!result.ok) return refuse(context, result.message);
  const clash = replaced([out], [context.input, kit, ...result.files]);
  if (clash !== undefined) return refuse(context, clash, 2);
  if (!context.write(out, yaml(result.deck))) return 2;
  say(context, { ok: true, out, brand: result.deck.brand?.name }, [
    `wrote ${out} with the brand "${result.deck.brand?.name}"`,
  ]);
  return 0;
}

function repair(context: DesignContext, out: string): number {
  const result = repairDeck(context.text);
  if (result.deck === undefined) {
    const first = result.diagnostics.find((d) => d.severity === 'error');
    return refuse(context, `the deck is not valid: ${first?.path}: ${first?.message}`);
  }
  const clash = replaced([out], [context.input]);
  if (clash !== undefined) return refuse(context, clash, 2);
  if (!context.write(out, yaml(result.deck))) return 2;
  const { passes, applied, unresolved } = result;
  say(context, { ok: true, out, passes, applied, unresolved }, [
    `wrote ${out}: ${applied.length} repairs in ${passes} passes, ${unresolved.length} findings unresolved`,
    ...applied.map((a) => `  repaired "${a.object}": ${a.change} (${a.rule})`),
    ...unresolved.map(
      (u) =>
        `  unresolved ${u.rule}: ${u.message}${u.reason === undefined ? '' : ` (${u.reason})`}`,
    ),
  ]);
  return 0;
}

export function runDesign(
  action: string | undefined,
  rest: readonly string[],
  context: DesignContext,
): number {
  if (action !== 'variants' && action !== 'brand' && action !== 'repair') {
    context.io.stderr(`ak-render: design needs variants, brand or repair\n  ${DESIGN_USAGE}\n`);
    return 2;
  }
  if (context.out === undefined) {
    context.io.stderr(`ak-render: design ${action} needs --out\n  ${DESIGN_USAGE}\n`);
    return 2;
  }
  if (action === 'variants') return variants(context, context.out);
  if (action === 'brand') return brand(context, context.out, rest[0]);
  return repair(context, context.out);
}
