/** A frame as a PDF of one page at the frame's size. */
import { captureHtml, withDrawnPage } from './export-browser.js';
import { ExportRefusal, type PreparedFrame } from './export-frame.js';
import type { BrowserSettings } from './export-raster.js';
import { frameSvg } from './export-svg.js';
import { CANVAS_EXPORT_LIMITS } from './limits.js';

/** The moment of the export is taken out, so one design always gives one file. */
function undated(pdf: Buffer): Buffer {
  const text = pdf
    .toString('latin1')
    .replace(/\/(CreationDate|ModDate) \(D:\d{14}/g, '/$1 (D:20000101000000');
  return Buffer.from(text, 'latin1');
}

/**
 * When Chromium prints, it drops an alpha mask whose content is all off the
 * page, and what the mask holds back is painted whole: the inner shadow of a
 * layer just outside the frame. A rectangle that covers any page and paints
 * nothing keeps the mask in force.
 */
const masksHeld = (svg: string): string =>
  svg.replace(
    /<mask [^>]*mask-type="alpha"[^>]*>/g,
    (tag) => `${tag}<rect x="-1e5" y="-1e5" width="2e5" height="2e5" fill-opacity="0"/>`,
  );

/** The page of a frame in CSS pixels; refuses one a PDF cannot hold. */
export function pdfPage(frame: PreparedFrame): { width: number; height: number } {
  const width = Math.max(1, Math.ceil(frame.width - 1e-6));
  const height = Math.max(1, Math.ceil(frame.height - 1e-6));
  const { pdfSide } = CANVAS_EXPORT_LIMITS;
  if (width > pdfSide || height > pdfSide)
    throw new ExportRefusal(
      'EXPORT_TOO_LARGE',
      `the page would be ${width} by ${height} pixels, past the ${pdfSide} a PDF page can be; export svg or png`,
    );
  return { width, height };
}

export async function drawPdf(frame: PreparedFrame, settings: BrowserSettings): Promise<Buffer> {
  const { width, height } = pdfPage(frame);
  return withDrawnPage(
    {
      html: captureHtml(masksHeld(frameSvg(frame, { links: true, apart: true })), width, height),
      faces: frame.faces,
      viewport: { width: Math.min(width, 1440), height: Math.min(height, 900) },
      scale: 1,
      executablePath: settings.executablePath,
      timeoutMs: settings.timeoutMs ?? CANVAS_EXPORT_LIMITS.timeoutMs,
      signal: settings.signal,
      // A page has no scale to lower.
      remedy: 'raise --timeout',
    },
    async (page, remaining) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bytes = await Promise.race([
        page.pdf({
          width: `${width}px`,
          height: `${height}px`,
          margin: { top: '0', right: '0', bottom: '0', left: '0' },
          printBackground: true,
          pageRanges: '1',
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), remaining());
        }),
      ]).finally(() => clearTimeout(timer));
      return undated(bytes);
    },
  );
}
