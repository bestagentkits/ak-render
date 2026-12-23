/**
 * Writes one frame in a visual format, with the report of its layers beside it.
 * Nothing is written unless both files can be, and a cancel leaves neither.
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DesignDocument } from '../../design/types.js';
import { type CanvasIoDiagnostic, warning } from './diagnostics.js';
import { findFrame, prepareFrame, type VisualFormat } from './export-frame.js';
import { frameHtml } from './export-html.js';
import { reportFrame } from './export-judge.js';
import { drawPdf } from './export-pdf.js';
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
  write(path: string, bytes: Uint8Array): void;
  /** Move a finished file beside `path` into place. */
  place(staged: string, path: string): void;
  /** Take back a file this export made, when its report cannot be written. */
  undo(path: string): void;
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

export async function exportFrame(
  request: FrameExport,
  output: string,
  into: FrameOutput,
  dryRun: boolean,
): Promise<FrameExported> {
  const { document, format, scale = 1 } = request;
  const frameId = findFrame(document, request.frame);
  const frame = prepareFrame(document, frameId, format);
  if (format === 'png' || format === 'jpeg') rasterSize(frame, format, scale);
  const { report, cutPictures, unseen } = reportFrame(frame, format);
  const warnings = [...frame.warnings];
  if (cutPictures.length)
    warnings.push(
      warning(
        'CROPPED_PICTURE',
        `nodes.${cutPictures[0]}`,
        `${cutPictures.length} layer(s) show part of a picture, and the file holds the whole picture; the report names them`,
      ),
    );
  if (unseen.length)
    warnings.push(
      warning(
        'OUTSIDE_FRAME',
        `nodes.${unseen[0]}`,
        `${unseen.length} layer(s) cannot be seen but are in the file; hide them to leave them out`,
      ),
    );
  for (const layer of report.layers)
    if (layer.reason?.includes('grey box') || layer.reason?.includes('not in its font'))
      warnings.push(warning('LAYER_CHANGED', `nodes.${layer.id}`, layer.reason));

  const reportFile = reportName(output);
  into.check(output);
  into.check(reportFile);
  const reportBytes = new TextEncoder().encode(`${JSON.stringify(report, null, 2)}\n`);
  const base = { frameId, reportFile, report, warnings };
  // The file and its report are both there or neither is.
  const describe = () => {
    try {
      into.write(reportFile, reportBytes);
    } catch (error) {
      into.undo(output);
      throw error;
    }
  };

  let bytes: Uint8Array | undefined;
  if (format === 'svg') bytes = new TextEncoder().encode(frameSvg(frame));
  else if (format === 'html') bytes = new TextEncoder().encode(frameHtml(frame));
  if (dryRun) return { ...base, bytes: bytes?.length };

  if (format === 'pdf') bytes = await drawPdf(frame, request);
  if (format === 'png' || format === 'jpeg') {
    // Staged in a folder of its own beside the output, which goes on every way out.
    const staging = mkdtempSync(join(dirname(output), '.ak-render-'));
    const sweep = () => rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
    process.once('exit', sweep);
    try {
      const staged = join(staging, 'picture');
      const picture = await drawRaster(frame, {
        ...request,
        format,
        scale,
        staged,
      });
      const size = statSync(staged).size;
      into.place(staged, output);
      describe();
      return { ...base, bytes: size, picture };
    } finally {
      sweep();
      process.removeListener('exit', sweep);
    }
  }
  into.write(output, bytes as Uint8Array);
  describe();
  return { ...base, bytes: (bytes as Uint8Array).length };
}
