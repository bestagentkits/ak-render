import { TEXT_RENDERING_CSS } from '../../render/text-rendering.js';

/**
 * A pinned design frame. It is drawn as designed, so it sits on white paper in
 * both themes, scales down with its column and, when printed, to the height of the sheet.
 */
export const CANVAS_FRAME_CSS = [
  '.ak-canvas{margin-inline:0;break-inside:avoid}',
  '.ak-canvas-art{display:block;max-width:100%;height:auto;margin-inline:auto;background:#fff;color-scheme:light;outline:var(--ak-border-width) solid var(--ak-color-border);outline-offset:-1px;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
  `.ak-canvas-art .ak-text{${TEXT_RENDERING_CSS}}`,
  // A tall frame is scaled to leave room for its caption on the same sheet.
  '@media print{.ak-canvas-art{width:auto;max-height:80vh}}',
  '.ak-canvas-links{display:flex;flex-wrap:wrap;justify-content:center;gap:calc(var(--ak-space-unit)) calc(var(--ak-space-unit) * 3);margin:calc(var(--ak-space-unit) * 1.5) 0 0;padding:0;list-style:none;overflow-wrap:anywhere}',
  '.ak-canvas-links a{display:inline-block;min-height:24px}',
  '.ak-canvas figcaption{text-align:center;font-size:.84rem;margin-top:calc(var(--ak-space-unit) * 1.5);color:var(--ak-color-text-muted)}',
].join('\n');
