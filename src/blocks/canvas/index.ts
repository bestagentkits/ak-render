/** Design work shown in a page: a pinned frame of an `.akdesign`. */

import type { BlockGroup } from '../../registry/block-module.js';
import { canvasFrameBlock } from './canvas-frame.js';
import { CANVAS_FRAME_CSS } from './styles.js';

export const CANVAS_GROUP: BlockGroup = {
  name: 'canvas',
  blocks: [canvasFrameBlock],
  features: [{ name: 'canvas-frame', marker: '.ak-canvas', css: CANVAS_FRAME_CSS }],
};
