/** Tabs block: tabbed groups of related content. */

import type { BlockModule } from '../../registry/block-module.js';
import {
  anchorProps,
  define,
  idProp,
  itemsOf,
  LABEL,
  OPTIONAL_TITLE,
  onProp,
  txt,
} from '../../registry/define-helpers.js';
import {
  element,
  nodeAttributes,
  objectListProp,
  str,
  stringProp,
  titleHeader,
} from '../../render/block-helpers.js';
import { chromeFor } from '../../render/chrome-strings.js';
import { escapeAttribute, escapeText } from '../../render/escape.js';
import { checkItemContent, nestedBlocks, renderItemBody } from './nestable-blocks.js';

export const tabsBlock: BlockModule = {
  definition: define({
    type: 'tabs',
    category: 'interaction',
    tags: ['tabbed', 'panels'],
    useCases: ['alternate views', 'grouped content'],
    purpose: 'Tabbed groups of related content.',
    summary: 'Tabs: roving-tabindex tablist with tabpanels.',
    props: {
      title: OPTIONAL_TITLE,
      items: itemsOf(
        {
          id: idProp('Tab id; a `select` binding receives it as the event value.'),
          title: LABEL,
          text: txt(),
          blocks: nestedBlocks('text', 12),
        },
        { minItems: 2 },
      ),
      on: onProp('Optional state binding fired when a tab is selected.'),
      ...anchorProps,
    },
    runtimeFeatures: ['tabs'],
    actions: ['select-tab'],
    a11y: 'role="tablist" with arrow-key roving focus, aria-selected, aria-controls, and labelled tabpanels.',
  }),
  render: (node, context) => {
    const items = objectListProp(node, 'items');
    const base = node.id;
    const tabs = items
      .map((item, index) => {
        const tabId = str(item.id, `${base}-tab-${index}`);
        return `<button type="button" role="tab" id="${escapeAttribute(
          tabId,
        )}" data-ak-tab-id="${escapeAttribute(tabId)}" aria-controls="${escapeAttribute(
          `${base}-panel-${index}`,
        )}" aria-selected="${index === 0 ? 'true' : 'false'}" tabindex="${index === 0 ? '0' : '-1'}">${escapeText(
          str(item.title),
        )}</button>`;
      })
      .join('');
    const panels = items
      .map(
        (item, index) =>
          `<div role="tabpanel" id="${escapeAttribute(`${base}-panel-${index}`)}" aria-labelledby="${escapeAttribute(
            str(item.id, `${base}-tab-${index}`),
          )}" tabindex="${index === 0 ? '0' : '-1'}"><p class="ak-tab-panel-title">${escapeText(
            str(item.title),
          )}</p>${renderItemBody(node, index, context, item.text, false)}</div>`,
      )
      .join('');
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block ak-tabs', 'data-ak-tabs': 'true' }),
      [
        titleHeader(node),
        `<div role="tablist" aria-label="${escapeAttribute(stringProp(node, 'title', chromeFor(context.ir.meta.locale)('Tabs')))}">${tabs}</div>${panels}`,
      ].join(''),
    );
  },
  check: (node, context) => checkItemContent(node, context, 'text', 'a tab needs text or blocks'),
};
