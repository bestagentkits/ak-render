/** Which lock protects which field. */
import type { DesignNode, LockAspect } from '../types.js';

export const ASPECT_FIELDS: Readonly<Record<LockAspect, readonly string[]>> = {
  content: [
    'name',
    'text',
    'asset',
    'alt',
    'subpaths',
    'fillRule',
    'shape',
    'sides',
    'ratio',
    'component',
    'ref',
    'preview',
    'links',
  ],
  style: [
    'fills',
    'strokes',
    'radius',
    'shadows',
    'opacity',
    'hidden',
    'textStyle',
    'runs',
    'align',
    'verticalAlign',
    'clip',
    'fit',
    'crop',
  ],
  geometry: [
    'x',
    'y',
    'width',
    'height',
    'rotation',
    'flipX',
    'flipY',
    'constraints',
    'layoutItem',
    'layout',
  ],
  motion: ['motion'],
};

/** Moving navigation is protected independently of public labels and instant links. */
export function movingLinks(node: DesignNode | undefined) {
  if (!node?.links?.some((link) => link.transition && link.transition !== 'instant')) return [];
  // A competing trigger can displace a moving edge even if the edge itself
  // is untouched. In this case protect the whole routing table, except labels.
  return node.links.map(({ on, to, action = 'navigate', transition = 'instant' }) => ({
    on,
    to,
    action,
    transition,
  }));
}
