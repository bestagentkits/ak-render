/** Media blocks that live in modules: the downloadable attachment. */

import type { BlockGroup } from '../../registry/block-module.js';
import { attachmentBlock } from './attachment.js';
import { ATTACHMENT_CSS } from './attachment-styles.js';

export const MEDIA_GROUP: BlockGroup = {
  name: 'media',
  blocks: [attachmentBlock],
  features: [{ name: 'attachment', marker: '.ak-attachment', css: ATTACHMENT_CSS }],
};
