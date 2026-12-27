/** The editor and standalone outputs share the Studio's layout and SVG renderer. */
import { parseDesign } from '../../design/parse.js';
import { serializeDesign } from '../../design/serialize.js';
import { nodeOf } from '../../design/tree.js';
import type { DesignDocument } from '../../design/types.js';
import { decodeBase64 } from '../../spec/embedded-assets.js';
import { runtimeDecompressors } from '../bridge/decompress.js';
import { resolveImage } from '../image/asset.js';
import { probeImage } from '../image/probe.js';
import { fontRules, prepareFrame } from '../io/export-frame.js';
import { frameHtml } from '../io/export-html.js';
import { reportFrame, warningsOf } from '../io/export-judge.js';
import { frameSvg } from '../io/export-svg.js';
import { CANVAS_EXPORT_LIMITS } from '../io/limits.js';
import { resolveScene } from '../render/resolved.js';
import { sceneToSvg } from '../render/scene-svg.js';
import { createFontRegistry, documentFonts } from '../text/fonts.js';
import type { FontMetrics } from '../text/types.js';
import { unsupportedFeatures } from '../vector/report.js';
import { CanvasError, type CanvasExport, type Policy } from './contract.js';

export function read(source: string) {
  if (typeof source !== 'string')
    throw new CanvasError('INVALID_DOCUMENT', 'Load the JSON text of an .akdesign file.');
  const parsed = parseDesign(source);
  if (!parsed.ok)
    throw new CanvasError(
      'INVALID_DOCUMENT',
      parsed.diagnostics.find((d) => d.severity === 'error')?.message ?? 'Invalid design.',
    );
  return parsed;
}

/** Validate the bytes before replacing the previous drawing. SVG image elements
 * alone can report success while silently leaving out a damaged nested picture. */
async function checkPictures(doc: DesignDocument, signal: AbortSignal) {
  for (const [id, asset] of Object.entries(doc.assets ?? {})) {
    if (!asset.data)
      throw new CanvasError('INVALID_ASSET', `Embed the bytes for ${id} in the design.`);
    if (!asset.mime.startsWith('image/')) continue;
    signal.throwIfAborted();
    try {
      const data = new Uint8Array(decodeBase64(asset.data));
      if (!probeImage(data).ok) throw new CanvasError('INVALID_ASSET', 'Invalid picture.');
      const image = await createImageBitmap(new Blob([data], { type: asset.mime }));
      image.close();
    } catch {
      throw new CanvasError('INVALID_ASSET', `Cannot decode picture ${id}.`);
    }
  }
}

/** A standalone preview and the live editor must show the same drawing. */
export function prepareDrawing(doc: DesignDocument, portable = false) {
  const source = serializeDesign(doc);
  // A compact input can grow past the native file limit when saved.
  const warnings = read(source).diagnostics.map((d) => d.message);
  const widgets = Object.values(doc.nodes).filter((node) => node.type === 'widget').length;
  if (widgets)
    warnings.push(`${widgets} widget layer(s) display placeholders. External files stay closed.`);
  const local = documentFonts(doc, runtimeDecompressors);
  if (local.problems.length)
    throw new CanvasError('INVALID_ASSET', local.problems[0]?.message ?? 'Could not read a font.');
  if (portable) {
    const restricted = local.faces.find((face) => !face.rights.editable);
    if (restricted)
      throw new CanvasError(
        'INVALID_ASSET',
        `The font ${restricted.family} cannot be embedded in an editable file.`,
      );
  }
  for (const d of local.diagnostics) warnings.push(d.message);
  const fonts = createFontRegistry(local.faces);
  const scene = resolveScene(doc, fonts);
  const used = new Set<FontMetrics>();
  let embedded = 0;
  for (const item of scene.items.values()) {
    if (item.shown.hidden) continue;
    if (item.node.type === 'image') {
      const picture = resolveImage(doc, item.node);
      if (!picture.ok) throw new CanvasError('INVALID_ASSET', picture.message);
      embedded += picture.href.length;
    }
    if (!item.text) continue;
    const missing = item.text.substitutions.find((entry) => entry.reason === 'missing-family');
    if (portable && missing)
      throw new CanvasError(
        'INVALID_ASSET',
        `Add the font ${missing.requested} to this file before exporting.`,
      );
    for (const d of item.text.diagnostics) warnings.push(`${item.key}: ${d.message}`);
    for (const line of item.text.lines)
      for (const fragment of line.fragments) {
        const face = fonts.face(fragment.style.faceId);
        if (!face?.rights.editable)
          throw new CanvasError('INVALID_ASSET', `Cannot embed the font of ${item.key}.`);
        used.add(face);
      }
  }
  for (const d of unsupportedFeatures(doc)) warnings.push(`${d.nodeId}: ${d.what}`);
  const fontCss = fontRules(doc, used);
  if (embedded + fontCss.length > CANVAS_EXPORT_LIMITS.embeddedText)
    throw new CanvasError('INVALID_ASSET', 'Embedded pictures and fonts are too large.');
  // Empty and entirely hidden documents have a zero-sized SVG, which an
  // image decoder may refuse. Only the viewing surface needs a nonzero box.
  const svg = scene.roots.some((key) => !scene.items.get(key)?.shown.hidden)
    ? sceneToSvg(scene, { fontCss })
    : '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"/>';
  return { source, scene, fonts, svg, warnings: Object.freeze([...new Set(warnings)]) };
}

export async function draw(
  doc: DesignDocument,
  policy: Policy,
  owner: Document,
  signal: AbortSignal,
) {
  if (Object.keys(doc.assets ?? {}).length) policy.require('assets');
  const { svg, ...drawing } = prepareDrawing(doc);
  await checkPictures(doc, signal);
  signal.throwIfAborted();
  // An isolated image document keeps both fonts and SVG references local.
  // Never put a design or its CSS in the host DOM.
  const image = owner.createElement('img');
  image.alt = doc.name ?? 'Design';
  image.draggable = false;
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  const cancel = () => image.removeAttribute('src');
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await image.decode();
  } catch {
    throw new CanvasError(
      'DRAW_FAILED',
      'Cannot display the design. Allow data images in the host page.',
    );
  } finally {
    signal.removeEventListener('abort', cancel);
  }
  const viewBox = / viewBox="([^"]*)"/u.exec(svg)?.[1] ?? '0 0 0 0';
  return { ...drawing, image, viewBox };
}
export type Drawing = Awaited<ReturnType<typeof draw>>;

export function deliver(
  doc: DesignDocument,
  revision: string,
  id: string,
  format: 'svg' | 'html',
): CanvasExport {
  const type = typeof id === 'string' ? nodeOf(doc, id)?.type : undefined;
  if ((format !== 'svg' && format !== 'html') || (type !== 'artboard' && type !== 'frame'))
    throw new CanvasError('EXPORT_FAILED', 'Choose an artboard or frame ID and svg or html.');
  try {
    const frame = prepareFrame(doc, id, format);
    const judged = reportFrame(frame, format);
    return {
      revision,
      format,
      content: format === 'svg' ? frameSvg(frame) : frameHtml(frame),
      report: judged.report,
      warnings: [...frame.warnings, ...warningsOf(id, judged, format)],
    };
  } catch (error) {
    throw new CanvasError(
      'EXPORT_FAILED',
      error instanceof Error ? error.message : 'Cannot export the frame.',
    );
  }
}
