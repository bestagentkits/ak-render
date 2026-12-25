/**
 * Writes one frame in a visual format, with the report of its layers beside it.
 * Nothing is written unless both files can be, and a cancel leaves neither.
 */
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { DesignDocument } from '../../design/types.js';
import { nodeDecompressors } from '../text/node-fonts.js';
import { type CanvasIoDiagnostic, warning } from './diagnostics.js';
import {
  ExportRefusal,
  findFrame,
  prepareFrame,
  shown,
  type VisualFormat,
} from './export-frame.js';
import { frameHtml } from './export-html.js';
import { ARTBOARD_PAINT_CUT, type FrameJudged, PAINT_CUT, reportFrame } from './export-judge.js';
import { drawPdf, pdfPage } from './export-pdf.js';
import { type BrowserSettings, drawRaster, rasterSize } from './export-raster.js';
import { frameSvg } from './export-svg.js';
import type { ExportReport } from './report.js';

export interface FrameExport extends BrowserSettings {
  document: DesignDocument;
  /** Id or name; may be left out when the design has one frame. */
  frame?: string | undefined;
  format: VisualFormat;
  /** Device pixels per CSS pixel of a PNG or JPEG. */
  scale?: number | undefined;
  bandPixels?: number;
}

/** Where the finished files go; the caller owns the rules of overwriting. */
export interface FrameOutput {
  /** Throws when the file cannot be written; writes nothing. */
  check(path: string): void;
  /** Move a finished file beside `path` into place. */
  place(staged: string, path: string): void;
}

export interface FrameExported {
  frameId: string;
  /** Size of the file, unknown in a dry run of a format a browser draws. */
  bytes: number | undefined;
  reportFile: string;
  report: ExportReport;
  warnings: CanvasIoDiagnostic[];
  picture?: { width: number; height: number; tiles: number };
}

export const reportName = (output: string) => `${output}.report.json`;

/** A signal is handled only when the event loop turns, which work on the frame never does. */
async function unlessCancelled(signal: AbortSignal | undefined): Promise<void> {
  // The second turn follows a poll of the loop, where a signal of the system arrives.
  for (let i = 0; i < 2; i += 1) await new Promise((resolve) => setImmediate(resolve));
  if (signal?.aborted)
    throw new ExportRefusal('CANCELLED', 'the export was cancelled; nothing was written');
}

export function warningsOf(frameId: string, judged: FrameJudged, format: VisualFormat) {
  const found: CanvasIoDiagnostic[] = [];
  const many = (code: CanvasIoDiagnostic['code'], ids: readonly string[], message: string) => {
    if (ids.length) found.push(warning(code, `nodes.${ids[0]}`, message));
  };
  const { cutPictures, unseen, withMetadata, flattenedByShadow, lostLinks } = judged;
  many(
    'CROPPED_PICTURE',
    cutPictures,
    `${cutPictures.length} layer(s) show part of a picture, and the file holds the whole picture; the report names them`,
  );
  many(
    'OUTSIDE_FRAME',
    unseen,
    `${unseen.length} layer(s) cannot be seen but are in the file; hide them to leave them out`,
  );
  if (format === 'svg' || format === 'html' || format === 'pdf')
    many(
      'PICTURE_METADATA',
      withMetadata,
      `${withMetadata.length} picture(s) carry data about themselves, such as when and where a photo was taken, and the file holds it; replace them with copies saved without it to keep it out`,
    );
  const own = judged.report.layers.find((layer) => layer.id === frameId)?.reason;
  const cut = [PAINT_CUT, ARTBOARD_PAINT_CUT].find((reason) => own?.includes(reason));
  if (cut) many('FRAME_PAINT_CUT', [frameId], cut);
  const links = lostLinks.length
    ? `; these links are lost: ${lostLinks.slice(0, 3).map(shown).join(', ')}${lostLinks.length > 3 ? `, and ${lostLinks.length - 3} more` : ''}`
    : '';
  many(
    'SHADOW_RASTERIZED',
    flattenedByShadow,
    `${flattenedByShadow.length} layer(s) are part of a picture of a shadow, so their text cannot be selected${links}; remove a shadow from one of the boxes that hold them`,
  );
  for (const { id, reason } of judged.changed)
    found.push(warning('LAYER_CHANGED', `nodes.${id}`, reason));
  for (const { id, reason } of judged.restyled)
    found.push(warning('FONT_STYLE', `nodes.${id}`, reason));
  return found;
}

/**
 * Put finished files in place, all or none. A file that was there is kept in
 * `staging` until every new one is in place, and put back if one is not.
 */
async function placeAll(
  files: ReadonlyArray<{ staged: string; path: string }>,
  staging: string,
  into: FrameOutput,
  signal: AbortSignal | undefined,
): Promise<void> {
  const kept = files.map(({ path }, i) => {
    if (!existsSync(path)) return undefined;
    const old = join(staging, `old-${i}`);
    try {
      linkSync(path, old);
    } catch {
      copyFileSync(path, old);
    }
    return old;
  });
  let placed = 0;
  try {
    for (const { staged, path } of files) {
      into.place(staged, path);
      placed += 1;
      await unlessCancelled(signal);
    }
  } catch (error) {
    for (let i = 0; i < placed; i += 1) {
      const { path } = files[i] as (typeof files)[number];
      const old = kept[i];
      if (old) renameSync(old, path);
      else rmSync(path, { force: true });
    }
    throw error;
  }
}

export async function exportFrame(
  request: FrameExport,
  output: string,
  into: FrameOutput,
  dryRun: boolean,
): Promise<FrameExported> {
  const { document, format, scale = 1, signal } = request;
  const frameId = findFrame(document, request.frame);
  const frame = prepareFrame(document, frameId, format, nodeDecompressors);
  if (format === 'png' || format === 'jpeg') rasterSize(frame, format, scale);
  if (format === 'pdf') pdfPage(frame);
  const judged = reportFrame(frame, format);
  const { report } = judged;
  const warnings = [...frame.warnings, ...warningsOf(frameId, judged, format)];

  const reportFile = reportName(output);
  into.check(output);
  into.check(reportFile);
  const reportBytes = new TextEncoder().encode(`${JSON.stringify(report, null, 2)}\n`);
  const base = { frameId, reportFile, report, warnings };

  let bytes: Uint8Array | undefined;
  if (format === 'svg') bytes = new TextEncoder().encode(frameSvg(frame));
  else if (format === 'html') bytes = new TextEncoder().encode(frameHtml(frame));
  await unlessCancelled(signal);
  if (dryRun) return { ...base, bytes: bytes?.length };

  if (format === 'pdf') bytes = await drawPdf(frame, request);
  // Both files are finished in a folder of their own beside the output, which
  // goes on every way out.
  const staging = mkdtempSync(join(dirname(output), '.ak-render-'));
  const sweep = () => rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  process.once('exit', sweep);
  try {
    const staged = join(staging, 'output');
    const described = join(staging, 'report');
    let picture: FrameExported['picture'];
    if (format === 'png' || format === 'jpeg')
      picture = await drawRaster(frame, { ...request, format, scale, staged });
    else writeFileSync(staged, bytes as Uint8Array, { flag: 'wx' });
    writeFileSync(described, reportBytes, { flag: 'wx' });
    const size = statSync(staged).size;
    await unlessCancelled(signal);
    await placeAll(
      [
        { staged, path: output },
        { staged: described, path: reportFile },
      ],
      staging,
      into,
      signal,
    );
    return { ...base, bytes: size, ...(picture ? { picture } : {}) };
  } finally {
    sweep();
    process.removeListener('exit', sweep);
  }
}
