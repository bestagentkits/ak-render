/** A frame as PNG, captured in bands when it is large, or as JPEG in one capture. */
import { writeFileSync } from 'node:fs';
import { ExportError } from '../../export/export-errors.js';
import { capturePng, MAX_CAPTURE_PIXELS } from '../../export/page-export.js';
import { captureHtml, withDrawnPage } from './export-browser.js';
import { ExportRefusal, type PreparedFrame } from './export-frame.js';
import { frameSvg } from './export-svg.js';
import { CANVAS_EXPORT_LIMITS } from './limits.js';

export interface BrowserSettings {
  executablePath?: string | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface RasterSettings extends BrowserSettings {
  format: 'png' | 'jpeg';
  scale: number;
  /** A new file in a folder that the caller removes. */
  staged: string;
  /** Device pixels of one capture; smaller only in tests of the bands. */
  bandPixels?: number;
}

/** The pixel size of the picture, refused past the limits before a browser starts. */
export function rasterSize(
  frame: PreparedFrame,
  format: 'png' | 'jpeg',
  scale: number,
): { width: number; height: number; cssWidth: number; cssHeight: number } {
  const cssWidth = Math.max(1, Math.ceil(frame.width - 1e-6));
  const cssHeight = Math.max(1, Math.ceil(frame.height - 1e-6));
  const width = Math.round(cssWidth * scale);
  const height = Math.round(cssHeight * scale);
  const { imageWidth, imageHeight, pngPixels } = CANVAS_EXPORT_LIMITS;
  const refuse = (why: string, step: string) => {
    throw new ExportRefusal(
      'EXPORT_TOO_LARGE',
      `the picture would be ${width} by ${height} pixels, ${why}; ${step}`,
    );
  };
  const smaller = 'lower --scale, or export svg or html';
  if (format === 'jpeg') {
    if (width > imageWidth || height > imageWidth || width * height > MAX_CAPTURE_PIXELS)
      refuse(
        `more than the ${MAX_CAPTURE_PIXELS} pixels (side ${imageWidth}) of a JPEG`,
        `export png, or ${smaller}`,
      );
  } else if (width > imageWidth || height > imageHeight || width * height > pngPixels)
    refuse(
      `past the limits of ${imageWidth} wide, ${imageHeight} high and ${pngPixels} pixels`,
      smaller,
    );
  return { width, height, cssWidth, cssHeight };
}

export async function drawRaster(
  frame: PreparedFrame,
  settings: RasterSettings,
): Promise<{ tiles: number; width: number; height: number }> {
  const { format, scale, staged } = settings;
  const size = rasterSize(frame, format, scale);
  const tiles = await withDrawnPage(
    {
      html: captureHtml(frameSvg(frame), size.cssWidth, size.cssHeight),
      faces: frame.faces,
      // No wider or taller than the frame, so a full page is exactly the frame.
      viewport: { width: Math.min(size.cssWidth, 1440), height: Math.min(size.cssHeight, 900) },
      scale,
      executablePath: settings.executablePath,
      timeoutMs: settings.timeoutMs ?? CANVAS_EXPORT_LIMITS.timeoutMs,
      signal: settings.signal,
    },
    async (page, remaining) => {
      if (format === 'jpeg') {
        const bytes = await page.screenshot({
          type: 'jpeg',
          quality: 90,
          fullPage: true,
          timeout: remaining(),
        });
        writeFileSync(staged, bytes, { flag: 'wx' });
        return 1;
      }
      try {
        const written = await capturePng(page as Parameters<typeof capturePng>[0], {
          out: staged,
          scale,
          maxPixels: settings.bandPixels ?? MAX_CAPTURE_PIXELS,
          remaining,
        });
        return written.tiles;
      } catch (error) {
        if (error instanceof ExportError)
          throw new ExportRefusal(
            error.code === 'write-failed' ? 'OUTPUT_NOT_WRITTEN' : 'CAPTURE_FAILED',
            error.message,
          );
        throw error;
      }
    },
  );
  return { tiles, width: size.width, height: size.height };
}
