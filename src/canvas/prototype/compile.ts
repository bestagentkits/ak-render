/** A bounded walk of the navigation graph. Never follow dependencies as destinations. */
import { createHash } from 'node:crypto';
import type { DesignDocument, PrototypeLink } from '../../design/types.js';
import { isKnownType } from '../../design/validate.js';
import { escapeAttribute, escapeText } from '../../render/escape.js';
import { motionDiagnostics } from '../../render/motion.js';
import { apply, invert, multiply } from '../geometry/affine.js';
import { type CanvasIoDiagnostic, warning } from '../io/diagnostics.js';
import { ExportRefusal, type PreparedFrame, prepareFrame } from '../io/export-frame.js';
import { reportFrame, warningsOf } from '../io/export-judge.js';
import { anonymise } from '../io/export-svg.js';
import { mapped, type Rect, within } from '../render/painted.js';
import type { SceneItem } from '../render/resolved.js';
import { sceneToSvg } from '../render/scene-svg.js';
import { nodeDecompressors } from '../text/node-fonts.js';
import { distanceToOutline, insideFill } from '../vector/bounds-hit.js';
import { layerPaint } from '../vector/paint.js';
import { shapeOutline } from '../vector/primitives.js';
import { PLAYER, STYLE } from './player.js';

const MAX_SCREENS = 24;
const MAX_ACTIONS = 256;
const MAX_BYTES = 32 * 1024 * 1024;

function refuse(message: string): never {
  throw new ExportRefusal('PROTOTYPE_UNSUPPORTED', message);
}

function bounds(item: SceneItem): Rect {
  const { width, height, matrix } = item.shown;
  return mapped(matrix, { x: 0, y: 0, width, height });
}

/** A clipping box is convex. Check all four corners in its own coordinates,
 * including rotation and rounded corners, not merely its canvas bounds. */
function fitsClip(frame: PreparedFrame, item: SceneItem, ancestor: SceneItem) {
  const inverse = invert(ancestor.shown.matrix);
  if (!inverse) return false;
  const matrix = multiply(inverse, item.shown.matrix);
  const { width, height } = item.shown;
  const { radii } = layerPaint(frame.document, ancestor.node);
  const outline = shapeOutline({ shape: 'rectangle', radii }, ancestor.shown);
  return [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ].every((corner) => {
    const at = apply(matrix, corner);
    return insideFill(outline, at, 0.01) || distanceToOutline(outline, at, 0.01) <= 0.01;
  });
}

/** CSS starts at the same origin as the exported SVG. Preserve rotation and flips. */
function position(frame: PreparedFrame, item: SceneItem, screen: Rect) {
  const {
    width,
    height,
    matrix: [a, b, c, d, e, f],
  } = item.shown;
  const hit = bounds(item);
  if (!(width > 0 && height > 0 && within(hit, screen)))
    refuse(`hotspot ${item.key} must fit its screen and have a positive size`);
  let parent = item.shown.parent;
  while (parent) {
    const ancestor = frame.layers.get(parent)?.item;
    if (!ancestor) refuse('a hotspot has no visible parent');
    if (ancestor.shown.clip && !fitsClip(frame, item, ancestor))
      refuse(`hotspot ${item.key} is clipped by its parent`);
    parent = ancestor.shown.parent;
  }
  const percent = (size: number, total: number) => `${(100 * size) / total}%`;
  return `left:${percent(e - screen.x, screen.width)};top:${percent(f - screen.y, screen.height)};width:${percent(width, screen.width)};height:${percent(height, screen.height)};transform:matrix(${a},${b},${c},${d},0,0)`;
}

const icon = (path: string) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
const tools = `<header><div class="brand"><svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" fill="currentColor"><path d="M3 5a3 3 0 0 1 4-2l15 9a2.4 2.4 0 0 1 0 4L7 25a3 3 0 0 1-4-2z"/><circle cx="10" cy="14" r="3.2" fill="white"/></svg>Prototype</div>
<div class="tools">
<button id="back" aria-label="Back" title="Back (Backspace)">${icon('M20 12H4m7-7-7 7 7 7')}<span>Back</span></button>
<button id="hints" title="Highlight hotspots" aria-label="Highlight hotspots" aria-pressed="false">${icon('M8 4H4v4m12-4h4v4M4 16v4h4m8 0h4v-4M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0')}<span>Hotspots</span></button>
<button id="restart" title="Restart" aria-label="Restart">${icon('M4 4v6h6M4 10a8 8 0 1 1 1 7')}<span>Restart</span></button>
</div></header>`;

function actionName(link: PrototypeLink, to: number) {
  if (link.label?.trim()) return link.label.trim();
  if (link.action === 'close') return 'Close';
  if (link.action === 'back') return 'Back';
  return link.action === 'overlay' ? `Open overlay ${to}` : `Go to screen ${to}`;
}

/** Input has passed native design validation. No source JSON, layer names or external URLs are published. */
export function compilePrototype(document: DesignDocument, start: string) {
  const ids = new Map<string, number>();
  const screenNumber = (id: string) => {
    const known = ids.get(id);
    if (known) return known;
    const node = Object.hasOwn(document.nodes, id) ? document.nodes[id] : undefined;
    if (
      !node ||
      !document.children.includes(id) ||
      (node.type !== 'artboard' && node.type !== 'frame')
    )
      refuse(`screen ${id} must be a top-level artboard or frame`);
    if (ids.size >= MAX_SCREENS)
      refuse(`keep the prototype within ${MAX_SCREENS} reachable screens`);
    const number = ids.size + 1;
    ids.set(id, number);
    return number;
  };
  screenNumber(start);
  const screens: { id: string; actions: number }[] = [];
  const warnings: CanvasIoDiagnostic[] = [];
  const fonts = new Set<string>();
  const pages: string[] = [];
  let bytes = 0;
  let actions = 0;
  // Map iteration visits newly discovered destinations once, including fallback routes.
  for (const [id, number] of ids) {
    const frame = prepareFrame(document, id, 'svg', nodeDecompressors);
    const root = frame.layers.get(id)?.item;
    if (!root || frame.width < 1 || frame.height < 1) refuse(`screen ${id} has no usable size`);
    const screen = bounds(root);
    const judged = reportFrame(frame, 'svg');
    if (judged.cutPictures.length || judged.withMetadata.length || judged.unseen.length)
      refuse(
        `screen ${id} includes cropped pictures, image metadata or offscreen content. Remove it before handoff.`,
      );
    warnings.push(...frame.warnings, ...warningsOf(id, judged, 'svg'));
    const hits: string[] = [];
    const routes: string[] = [];
    for (const [key, { item, left }] of frame.layers) {
      if (left) continue;
      const { node } = item;
      if (!isKnownType(node.type) || node.type === 'widget')
        refuse(`layer ${key} must be a supported drawing layer`);
      if (node.type === 'text' && Array.isArray(node.runs) && node.runs.some((r) => r.href))
        warnings.push(
          warning('LAYER_CHANGED', `nodes.${key}`, 'Text links become plain text in a prototype.'),
        );
      const link = node.links?.[0];
      if (!link) continue;
      if (node.links?.length !== 1)
        refuse(`hotspot ${key} needs exactly one trigger. Use distinct layers.`);
      if (++actions > MAX_ACTIONS) refuse(`keep the prototype within ${MAX_ACTIONS} actions`);
      const to = screenNumber(link.to);
      const action = link.action ?? 'navigate';
      if (action === 'overlay' && to === number) refuse(`screen ${id} cannot overlay itself`);
      const label = actionName(link, to);
      const attributes = `href="#s${to}" aria-label="${escapeAttribute(label)}"`;
      hits.push(
        `<a class="hit" ${attributes} data-on="${escapeAttribute(link.on)}" data-action="${escapeAttribute(action)}" data-transition="${escapeAttribute(link.transition ?? 'instant')}" style="${position(frame, item, screen)}"></a>`,
      );
      routes.push(`<a href="#s${to}">${escapeText(label)} → ${to}</a>`);
    }
    const svg = anonymise(sceneToSvg(frame.scene, { frame: id }), new Map(), `p${number}-`);
    if (!fonts.has(frame.fontCss)) bytes += Buffer.byteLength(frame.fontCss);
    fonts.add(frame.fontCss);
    const page = `<section id="s${number}" tabindex="-1" aria-label="Screen ${number}">
      <figure style="--width:${frame.width}px;--ratio:${frame.width / frame.height}">${svg}${hits.join('')}</figure>
      <nav aria-label="Screen ${number} routes"><strong>Screen ${number}</strong>${routes.join('')}</nav>
      <button class="close" aria-label="Close overlay">Close overlay</button>
    </section>`;
    bytes += Buffer.byteLength(page);
    if (bytes > MAX_BYTES) refuse('reduce the images or screen count to fit 32 MiB');
    pages.push(page);
    screens.push({ id, actions: hits.length });
  }
  if (motionDiagnostics(STYLE).length) refuse('the player failed its motion policy check');
  const hash = createHash('sha256').update(PLAYER).digest('base64');
  const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'`;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Canvas prototype</title>
<style>${[...fonts].join('')}${STYLE}</style></head>
<body>${tools}<main>${pages.join('\n')}</main><footer id="count" aria-live="polite"></footer><script>${PLAYER}</script></body></html>\n`;
  if (Buffer.byteLength(html) > MAX_BYTES)
    refuse('reduce the images or screen count to fit 32 MiB');
  return { html, screens, warnings };
}
