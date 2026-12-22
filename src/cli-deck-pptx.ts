/** `ak-render export <deck> --format pptx`. */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { CliIo } from './cli.js';
import { exportDeckPptx, type PptxOptions } from './deck/pptx/index.js';
import { sha256Bytes } from './spec/sha256.js';

export const PPTX_USAGE =
  'ak-render export <deck|-> --format pptx --out <file> [--strict] [--allow-fallback] [--include-notes] [--include-hidden] [--scheme <light|dark>] [--theme <preset>] [--json]';

/** Exit 0 written, 1 the deck or its losses must be fixed, 2 environment. */
export function runPptxExport(
  text: string,
  out: string,
  options: PptxOptions,
  json: boolean,
  io: CliIo,
): number {
  const result = exportDeckPptx(text, options);
  const { bytes, report, diagnostics } = result;
  if (bytes !== undefined) {
    try {
      mkdirSync(dirname(resolve(out)), { recursive: true });
      writeFileSync(out, bytes);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const message = `cannot write ${out}: ${reason}`;
      if (json) io.stdout(`${JSON.stringify({ ok: false, code: 'write', message }, null, 2)}\n`);
      else io.stderr(`ak-render: ${message}\n`);
      return 2;
    }
  }
  const code = result.ok ? undefined : report === undefined ? 'invalid-spec' : 'export-loss';
  if (json) {
    const file =
      bytes === undefined
        ? {}
        : { out: resolve(out), bytes: bytes.length, sha256: sha256Bytes(bytes) };
    io.stdout(
      `${JSON.stringify({ ok: result.ok, ...(code === undefined ? {} : { code }), format: 'pptx', ...file, report, diagnostics }, null, 2)}\n`,
    );
    return result.ok ? 0 : 1;
  }
  for (const d of diagnostics) io.stderr(`${d.severity}: ${d.path}: ${d.message}\n`);
  for (const note of report?.deck ?? []) io.stderr(`note: ${note.code}: ${note.message}\n`);
  for (const slide of report?.slides ?? []) {
    for (const object of slide.objects) {
      if (object.loss === 'none') continue;
      io.stderr(`${object.loss}: slide ${slide.slide} [${object.id}]: ${object.reason}\n`);
    }
  }
  if (result.ok && report !== undefined) {
    const { editable, bitmap, unsupported } = report.summary;
    io.stdout(
      `wrote ${bytes?.length} bytes to ${out} (${editable} editable, ${bitmap} bitmap, ${unsupported} unsupported)\n`,
    );
    return 0;
  }
  if (report !== undefined) {
    const hint = options.strict
      ? 'fix the listed losses or drop --strict'
      : 'fix the critical objects or pass --allow-fallback';
    io.stderr(`ak-render: nothing written; ${hint}\n`);
  }
  return 1;
}
