/**
 * Digest list: short items for a rail, such as diary dates or briefs. Its
 * variants lay the same items out as a strip of briefs, as numbered
 * highlights that link to entries on the page, or ranked by a value.
 */

import { formatValue } from '../../data/format-value.js';
import { numberMarks } from '../../data/number-marks.js';
import type { IrNode } from '../../ir.js';
import type { JsonValue } from '../../json.js';
import type { BlockModule } from '../../registry/block-module.js';
import {
  anchorProps,
  enumStr,
  itemsOf,
  LABEL,
  num,
  OPTIONAL_TITLE,
  semantic,
  str as strProp,
  txt,
  urlProp,
} from '../../registry/define-helpers.js';
import {
  element,
  nestedHeadingLevel,
  nodeAttributes,
  objectListProp,
  str,
  stringProp,
} from '../../render/block-helpers.js';
import { chromeFor } from '../../render/chrome-strings.js';
import { escapeAttribute, escapeText, inlineHtml } from '../../render/escape.js';
import type { RenderContext } from '../../render/render-context.js';
import { anchor, keepTokensWhole, timeElement } from './editorial-helpers.js';
import { DIGEST_VARIANTS } from './summary-styles.js';

type Item = Readonly<Record<string, JsonValue>>;

/** Largest value an item is ranked by; far beyond any reported figure. */
const VALUE_LIMIT = 1e15;

const measured = (item: Item): number | undefined =>
  typeof item.value === 'number' ? item.value : undefined;

/** Largest value first; items without one keep their order, after the rest. */
function byValue(items: readonly Item[]): Item[] {
  return [...items].sort((a, b) => (measured(b) ?? -1) - (measured(a) ?? -1));
}

/** The value a full bar stands for, or 0 when there is nothing to compare. */
function barScale(items: readonly Item[]): number {
  const values = items.flatMap((item) => measured(item) ?? []);
  return values.length < 2 ? 0 : Math.max(...values);
}

/** Whole percent of the longest bar; a value above zero always shows. */
function level(value: number, scale: number): number {
  return value <= 0 ? 0 : Math.max(1, Math.round((value / scale) * 100));
}

/** The category of the story on this page that a `#<id>` link goes to. */
function targetCategory(href: string, context: RenderContext): string {
  const target: IrNode | undefined = href.startsWith('#') ? context.byId(href.slice(1)) : undefined;
  return target?.type === 'story' ? stringProp(target, 'category') : '';
}

export const digestListBlock: BlockModule = {
  definition: semantic({
    type: 'digest-list',
    category: 'content',
    tags: ['briefs', 'diary', 'rail', 'newspaper'],
    useCases: ['dates for the diary', 'short briefs'],
    purpose: 'Short dated items separated by rules, for the rail of an editorial page.',
    summary: 'Digest list: optional `title`, `items` of `{date, title, text, href}`.',
    props: {
      title: OPTIONAL_TITLE,
      variant: enumStr(DIGEST_VARIANTS, {
        description: 'briefs: a strip; highlights: numbered links; ranked: ordered by value.',
      }),
      items: itemsOf(
        {
          date: strProp({ maxLength: 40, description: 'Supplied date text.' }),
          title: LABEL,
          text: txt({ maxLength: 300 }),
          href: urlProp(),
          value: num({
            min: 0,
            max: VALUE_LIMIT,
            description: 'ranked only: one measure.',
          }),
        },
        { minItems: 1, maxItems: 30 },
      ),
      ...anchorProps,
    },
    runtimeFeatures: ['story'],
    a11y: 'A titled <section> (<h2>, or <h3> inside a titled section) holding a list; each date is a <time>.',
  }),
  check: (node, { bag }) => {
    if (node.props.variant === 'ranked') return;
    objectListProp(node, 'items').forEach((item, index) => {
      if (item.value === undefined) return;
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        severity: 'warning',
        path: `${node.path}.items[${index}].value`,
        nodeId: node.id,
        message: 'a value is shown only by variant: ranked',
      });
    });
  },
  render: (node, context) => {
    const title = str(node.props.title);
    const headingLevel = nestedHeadingLevel(node, context.byId);
    const titleId = `${node.id}-title`;
    const variant = str(node.props.variant);
    const ranked = variant === 'ranked';
    const chrome = chromeFor(context.ir.meta.locale);
    const marks = numberMarks(context.ir.meta.locale);
    const written: Item[] = objectListProp(node, 'items');
    const ordered = ranked ? byValue(written) : written;
    const scale = ranked ? barScale(written) : 0;
    const anyValue = written.some((item) => measured(item) !== undefined);
    // A variant sizes its own link targets.
    const linked = variant === '' && written.some((item) => str(item.href) !== '');
    const items = ordered
      .map((item, index) => {
        const date = str(item.date);
        const href = str(item.href);
        const label = escapeText(str(item.title));
        const text = str(item.text);
        const value = ranked ? measured(item) : undefined;
        // Without any value the written order is the ranking.
        const rank = ranked && (value !== undefined || !anyValue) ? index + 1 : undefined;
        const kicker = variant === 'highlights' ? targetCategory(href, context) : '';
        return [
          `<li class="ak-digest-item"${rank === undefined ? '' : ` data-ak-rank="${rank}"`}${linked && href !== '' ? ' data-ak-link' : ''}>`,
          date === '' ? '' : timeElement(date, 'ak-digest-date'),
          kicker === '' ? '' : `<span class="ak-digest-kicker">${escapeText(kicker)}</span>`,
          `<span class="ak-digest-title-line">${href === '' ? label : anchor(href, label)}</span>`,
          value === undefined
            ? ''
            : `<span class="ak-digest-value">${escapeText(formatValue(value, { format: 'compact', marks }))}</span>`,
          value === undefined || scale === 0
            ? ''
            : `<span class="ak-digest-bar" aria-hidden="true"><span class="ak-digest-fill" data-ak-pct="${level(value, scale)}"></span></span>`,
          text === ''
            ? ''
            : `<span class="ak-digest-text">${keepTokensWhole(inlineHtml(item.text))}</span>`,
          '</li>',
        ].join('');
      })
      .join('');
    const list = ranked || variant === 'highlights' ? 'ol' : 'ul';
    return element(
      'section',
      nodeAttributes(node, {
        class: 'ak-block ak-digest',
        'data-ak-digest': variant === '' ? undefined : variant,
        'data-ak-linked': linked ? 'digest' : undefined,
        'aria-labelledby': title === '' ? undefined : titleId,
      }),
      [
        title === ''
          ? ''
          : `<h${headingLevel} class="ak-digest-title" id="${escapeAttribute(titleId)}">${escapeText(title)}</h${headingLevel}>`,
        scale === 0
          ? ''
          : `<p class="ak-digest-note">${chrome('Bars show relative interest within this list.')}</p>`,
        `<${list} class="ak-digest-list">${items}</${list}>`,
      ].join(''),
    );
  },
};
