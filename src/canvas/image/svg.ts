/** SVG for an image layer, in its box space. */
import type { DesignDocument, DesignNode, ImageNode } from '../../design/types.js';
import { escapeAttribute } from '../../render/escape.js';
import { layerPaint } from '../vector/paint.js';
import { formatPathData, formatNumber as n } from '../vector/path-data.js';
import { shapeOutline } from '../vector/primitives.js';
import { outlineSvg, type SvgFragment, type SvgOptions, svgId } from '../vector/svg.js';
import type { Size } from '../vector/types.js';
import { resolveImage } from './asset.js';
import { cropLayout, DEFAULT_FIT } from './crop.js';

/**
 * Fills, then the picture cut to the corner radius, then strokes; shadows cast
 * by all of them. A picture that cannot be read draws a grey box.
 */
export function imageSvg(
  doc: DesignDocument,
  node: DesignNode,
  size: Size,
  options: SvgOptions,
): SvgFragment | undefined {
  if (node.type !== 'image') return undefined;
  const { crop, fit, alt } = node as ImageNode;
  const paint = layerPaint(doc, node);
  const outline = shapeOutline({ shape: 'rectangle', radii: paint.radii }, size);
  const prefix = svgId(options.idPrefix);
  const found = resolveImage(doc, node);
  let content: string;
  let defs = '';
  const label = typeof alt === 'string' && alt ? `<title>${escapeAttribute(alt)}</title>` : '';
  if (found.ok) {
    const { source, target } = cropLayout(found, size, crop, fit ?? DEFAULT_FIT);
    content = `<svg x="${n(target.x)}" y="${n(target.y)}" width="${n(target.width)}" height="${n(target.height)}" viewBox="${n(source.x)} ${n(source.y)} ${n(source.width)} ${n(source.height)}" preserveAspectRatio="none" overflow="hidden"><image width="${n(found.width)}" height="${n(found.height)}" preserveAspectRatio="none" href="${found.href}">${label}</image></svg>`;
    if (paint.radii.some((r) => r > 0)) {
      defs = `<clipPath id="${prefix}-img"><path d="${formatPathData(outline.subpaths)}"/></clipPath>`;
      content = `<g clip-path="url(#${prefix}-img)">${content}</g>`;
    }
  } else
    content = `<rect width="${n(size.width)}" height="${n(size.height)}" fill="#d9d9d9">${label}</rect>`;
  const framed = outlineSvg(outline, paint, size, { ...options, castByPixels: true }, content);
  return { defs: defs + framed.defs, body: framed.body };
}
