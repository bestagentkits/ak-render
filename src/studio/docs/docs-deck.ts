/**
 * A deck in Docs Studio: the deck editor over the file, and the exports the
 * command line makes. Each export goes through the same compiler calls as
 * `ak-render <deck>` and `ak-render export <deck>`, on the folder the deck is
 * in, so the same source gives the same bytes.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DECK_EDITOR_RUNTIME } from '../../deck/editor/deck-runtime.generated.js';
import { deckEditorOptions } from '../../deck/editor/editable-deck.js';
import { isEmptyHostFiles, recordingResolvers } from '../../deck/editor/host-files.js';
import { compilePresenter, deckCompileOptions } from '../../deck/html/cli.js';
import { compileDeck, everySlide } from '../../deck/html/compile.js';
import { exportDeckPptx } from '../../deck/pptx/index.js';
import { zip } from '../../deck/pptx/zip.js';
import type { DeckDocument } from '../../deck/types.js';
import { validateDeck } from '../../deck/validate.js';
import { diffByKind } from '../../document/document-kind.js';
import { confine } from '../../document/file-store-fs.js';
import { RenderError } from '../../errors.js';
import { DEFAULT_EXPORT_TIMEOUT_MS, exportPage } from '../../export/page-export.js';
import type { JsonValue } from '../../json.js';

/** Where a deck of `root` is: its folder, and the options compiling it takes. */
function at(root: string, path: string) {
  const dir = dirname(confine(root, path));
  return { dir, context: { dir, source: path } };
}

/**
 * The text an export reads: the file as it is, or a saved revision. Reading the
 * file rather than the stored spec keeps the ids the command line would use.
 */
export function deckSource(root: string, path: string, revision?: JsonValue): string {
  return revision === undefined
    ? readFileSync(confine(root, path), 'utf8')
    : JSON.stringify(revision);
}

/**
 * The deck editor over `spec`. The files its widgets draw are read here, from
 * the deck's folder, and go into the page; the deck keeps its relative paths.
 */
export function deckEditorPage(
  root: string,
  path: string,
  spec: unknown,
  options: { documentId: string; editorCompiler?: string },
): string {
  const { context } = at(root, path);
  const real = deckCompileOptions(context);
  const recorded = recordingResolvers(
    real as Required<Pick<typeof real, 'modelResolver' | 'pointCloudResolver'>>,
  );
  const deck = validateDeck(spec).deck;
  if (deck !== undefined) {
    compileDeck(everySlide(deck), {
      ...real,
      modelResolver: recorded.modelResolver,
      pointCloudResolver: recorded.pointCloudResolver,
      allowOverflow: true,
      parts: true,
    });
  }
  return compileDeck(spec, {
    source: path,
    ...(real.localAssetCheck === undefined ? {} : { localAssetCheck: real.localAssetCheck }),
    // A save is never lost to a layout verdict, so neither is opening the file.
    allowOverflow: true,
    editable: true,
    editorRuntime: DECK_EDITOR_RUNTIME,
    editorCompiler: options.editorCompiler ?? deckEditorOptions().editorCompiler,
    documentId: options.documentId,
    hostFiles: isEmptyHostFiles(recorded.files) ? { models: {}, clouds: {} } : recorded.files,
  }).html;
}

/** A clean page of a revision to look at; content that does not fit is still shown. */
export function deckPreview(root: string, path: string, spec: unknown): string {
  return compileDeck(spec, { ...deckCompileOptions(at(root, path).context), allowOverflow: true })
    .html;
}

export const DECK_EXPORT_KINDS = [
  'published',
  'editable',
  'presenter',
  'pptx',
  'pdf',
  'png',
] as const;
export type DeckExportKind = (typeof DECK_EXPORT_KINDS)[number];

export interface DeckExport {
  type: string;
  extension: string;
  body: string | Uint8Array;
}

const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** One portable file of a deck, made as the command line makes it. */
export async function exportDeck(
  root: string,
  path: string,
  text: string,
  kind: DeckExportKind,
  options: { editorCompiler?: string; chromium?: string; name?: string } = {},
): Promise<DeckExport> {
  const { dir, context } = at(root, path);
  if (kind === 'pptx') {
    const { bytes, diagnostics } = exportDeckPptx(text, {});
    if (bytes === undefined) {
      const why = diagnostics.find((d) => d.severity === 'error')?.message;
      throw new RenderError(
        'SPEC_BOUNDS_ERROR',
        why ?? 'PowerPoint cannot hold this deck; run `ak-render export` for the report',
      );
    }
    return { type: PPTX_TYPE, extension: 'pptx', body: bytes };
  }
  if (kind === 'presenter') {
    const { html } = compilePresenter(text, context);
    return { type: 'text/html; charset=utf-8', extension: 'html', body: html };
  }
  const editor =
    kind === 'editable'
      ? {
          editable: true,
          editorRuntime: DECK_EDITOR_RUNTIME,
          editorCompiler: options.editorCompiler ?? deckEditorOptions().editorCompiler,
        }
      : {};
  const { html } = compileDeck(text, { ...deckCompileOptions(context), ...editor });
  if (kind !== 'pdf' && kind !== 'png')
    return { type: 'text/html; charset=utf-8', extension: 'html', body: html };
  // Captured in a folder of its own, then read back and removed.
  const held = mkdtempSync(join(tmpdir(), '.ak-render-'));
  try {
    const out = join(held, `${options.name ?? 'deck'}.${kind}`);
    const receipt = await exportPage({
      html,
      deck: true,
      format: kind,
      out,
      baseDir: dir,
      timeoutMs: DEFAULT_EXPORT_TIMEOUT_MS,
      scale: 2,
      ...(options.chromium === undefined ? {} : { executablePath: options.chromium }),
    });
    if (kind === 'pdf') {
      return { type: 'application/pdf', extension: 'pdf', body: readFileSync(out) };
    }
    // One download for one image a slide, named as the command line names them.
    const slides = (receipt.deck?.files ?? []).map((file) => ({
      name: basename(file),
      data: readFileSync(file),
    }));
    return { type: 'application/zip', extension: 'zip', body: zip(slides) };
  } finally {
    rmSync(held, { recursive: true, force: true });
  }
}

/** The first words of a slide or object, to name it to a person. */
function words(value: unknown, key = ''): string {
  if (typeof value === 'string') {
    if (['id', 'type', 'layout', 'slot', 'src', 'shape'].includes(key)) return '';
    return value.length > 60 ? `${value.slice(0, 57).trimEnd()}…` : value;
  }
  if (typeof value !== 'object' || value === null) return '';
  for (const [name, item] of Object.entries(value)) {
    const found = words(item, Array.isArray(value) ? key : name);
    if (found !== '') return found;
  }
  return '';
}

/** What changed between two revisions of a deck, each with a few of its words. */
export function describeDeckChanges(before: JsonValue, after: JsonValue) {
  const diff = diffByKind(before, after);
  const nodes = (spec: JsonValue) =>
    new Map(
      (validateDeck(spec).deck?.slides ?? ([] as DeckDocument['slides'])).flatMap((slide) =>
        [slide, ...(slide.objects ?? [])].map((node) => [node.id, node] as const),
      ),
    );
  const then = nodes(before);
  const now = nodes(after);
  return {
    ...diff,
    blocks: diff.blocks.map((change) => ({
      ...change,
      excerpt: words(now.get(change.id) ?? then.get(change.id)),
    })),
  };
}
