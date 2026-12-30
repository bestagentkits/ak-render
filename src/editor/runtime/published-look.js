/**
 * What the published page draws and the editor does not edit, drawn around the
 * editable text: a hero's eyebrow, actions and picture, a callout's tone word,
 * a block's own title, and the word spans a title signature is styled through.
 * The editor's blocks carry the compiled class names, so the theme, its skin
 * and its recipes apply to them as they do in Read mode. Everything added here
 * is a view: nothing enters the document, the clipboard or the saved spec.
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { stringsFor } from './strings.js';

/**
 * The compiled class names each editor block takes, so base, skin and recipe
 * rules apply to it. They are added here rather than in the schema, which the
 * deck editor shares and the clipboard serialises.
 */
const PUBLISHED_CLASS = {
  hero: 'ak-block ak-hero',
  callout: 'ak-block',
  section: 'ak-block ak-section',
};

function el(tag, className, text) {
  const element = document.createElement(tag);
  // No empty `class`: a skin styles a plain heading through `h2:not([class])`.
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/** Every block of a spec by id, sections included. */
function specBlocks(spec) {
  const out = new Map();
  const walk = (list) => {
    for (const block of list ?? []) {
      if (block === null || typeof block !== 'object') continue;
      if (typeof block.id === 'string') out.set(block.id, block);
      walk(block.blocks);
    }
  };
  walk(spec?.blocks);
  return out;
}

/**
 * The attribute a skin sizes a long hero word by, as the compiler computes it
 * (`longWord` in `render/blocks.ts`).
 */
export function longWord(title) {
  const longest = Math.max(
    0,
    ...title.split(/\s+/u).map((word) => {
      const glyphs = [...word];
      const wide = glyphs.filter((glyph) => /[MWmw]/u.test(glyph)).length;
      const capitals = glyphs.filter((glyph) => /\p{Lu}/u.test(glyph)).length;
      return Math.round(glyphs.length + wide * 0.5 + capitals * 0.25);
    }),
  );
  return longest < 8 ? null : String(Math.min(longest, 32));
}

/** A node the reader cannot edit, placed inside an editable block. */
function fixed(pos, side, key, draw) {
  return Decoration.widget(
    pos,
    () => {
      const node = draw();
      node.setAttribute('contenteditable', 'false');
      return node;
    },
    { key, side, ignoreSelection: true, stopEvent: () => true },
  );
}

/** The hero parts copied from the compiled page, and the props each one draws. */
const HERO_PARTS = [
  ['.ak-hero-actions', ['actions']],
  ['.ak-hero-media', ['src', 'alt', 'address']],
];

/**
 * The compiled parts of a hero that still match the open spec: after a restore
 * the props may differ from what the page was compiled from, and then nothing
 * is shown rather than an old button or picture.
 */
function heroParts(block, compiled, published) {
  return HERO_PARTS.flatMap(([selector, props]) => {
    const same = props.every(
      (prop) => JSON.stringify(block[prop]) === JSON.stringify(compiled?.[prop]),
    );
    const part = same ? published?.querySelector(`:scope > ${selector}`) : null;
    return part ? [[selector, part]] : [];
  });
}

function heroDecorations(node, pos, { block, compiled, published }, out) {
  const id = node.attrs.blockId;
  if (block !== undefined) {
    const align = block.align === 'center' ? { 'data-align': 'center' } : {};
    const media = typeof block.src === 'string' && block.src !== '' ? { 'data-media': 'true' } : {};
    out.push(Decoration.node(pos, pos + node.nodeSize, { ...align, ...media }));
    const eyebrow = typeof block.eyebrow === 'string' ? block.eyebrow : '';
    if (eyebrow !== '') {
      out.push(
        fixed(pos + 1, -1, `eyebrow-${id}-${eyebrow}`, () => el('p', 'ak-eyebrow', eyebrow)),
      );
    }
    const end = pos + node.nodeSize - 1;
    for (const [selector, part] of heroParts(block, compiled, published)) {
      out.push(
        fixed(end, 1, `${selector}-${id}`, () => {
          const copy = part.cloneNode(true);
          copy.inert = true;
          return copy;
        }),
      );
    }
  }
  const title = node.firstChild;
  if (title === null) return;
  const length = longWord(title.textContent);
  if (length !== null) {
    out.push(Decoration.node(pos + 1, pos + 1 + title.nodeSize, { 'data-ak-word': length }));
  }
  // The same two spans per word as the compiled title, so a skin that colours
  // or underlines words does so while the title is edited.
  const start = pos + 2;
  for (const match of title.textContent.matchAll(/\S+/gu)) {
    const from = start + match.index;
    const to = from + match[0].length;
    // ProseMirror nests the later decoration outside: `.ak-word > span`.
    out.push(Decoration.inline(from, to, { nodeName: 'span' }));
    out.push(Decoration.inline(from, to, { nodeName: 'span', class: 'ak-word' }));
  }
}

/** The tone word and icon above a callout; the compiled ones while the tone holds. */
function toneLabel(published, tone, words) {
  if (published !== null && (published.dataset.tone ?? 'info') === tone) {
    const label = published.querySelector(':scope > .ak-label');
    if (label !== null) return label.cloneNode(true);
  }
  return el('p', 'ak-label', words[tone] ?? words.info);
}

function decorate(doc, { blocks, compiledBlocks, published, words }) {
  const out = [];
  doc.descendants((node, pos) => {
    const name = node.type.name;
    const id = node.attrs.blockId;
    const className = PUBLISHED_CLASS[name];
    if (className !== undefined) {
      out.push(Decoration.node(pos, pos + node.nodeSize, { class: className }));
    }
    if (name === 'hero') {
      const block = blocks.get(id);
      const compiled = compiledBlocks.get(id);
      heroDecorations(node, pos, { block, compiled, published: published(id) }, out);
    } else if (name === 'callout') {
      const tone = node.attrs.tone ?? 'info';
      const copy = published(id);
      out.push(fixed(pos + 1, -1, `tone-${id}-${tone}`, () => toneLabel(copy, tone, words)));
      // The published title is `p > strong`, which is what a skin styles.
      const title = node.firstChild;
      if (title !== null && title.content.size > 0) {
        const from = pos + 2;
        out.push(Decoration.inline(from, from + title.content.size, { nodeName: 'strong' }));
      }
    } else if (name === 'paragraph') {
      const variant = blocks.get(id)?.variant;
      if (variant === 'lead' || variant === 'caption') {
        out.push(Decoration.node(pos, pos + node.nodeSize, { class: `ak-${variant}` }));
      }
    }
    // Only sections hold blocks.
    return name === 'section';
  });
  return DecorationSet.create(doc, out);
}

/** The heading a titled list or table shows on the published page. */
function blockHead(title) {
  const head = el('header', 'ak-section-head');
  head.contentEditable = 'false';
  head.append(el('h2', null, title));
  return head;
}

/**
 * A view that puts the block's title above its editable body. The title is not
 * edited here; an untitled block is its body alone.
 */
function titled(body) {
  return (node) => {
    const { element, content } = body();
    const title = node.attrs.title;
    let dom = element;
    if (title) {
      dom = el('div', 'ak-block ak-ed-titled');
      dom.append(blockHead(title), element);
    }
    const sync = (current) => {
      if (current.attrs.blockId) dom.dataset.blockId = current.attrs.blockId;
      else delete dom.dataset.blockId;
    };
    sync(node);
    return {
      dom,
      contentDOM: content,
      update(next) {
        if (next.type !== node.type || next.attrs.title !== title) return false;
        sync(next);
        return true;
      },
      ignoreMutation: (mutation) =>
        mutation.type !== 'selection' && !content.contains(mutation.target),
    };
  };
}

const list = (className) => () => {
  const element = el('ul', className);
  return { element, content: element };
};

function table() {
  const element = el('div', 'ak-table-wrap ak-ed-table-wrap');
  const inner = el('table', 'ak-ed-table');
  const content = document.createElement('tbody');
  inner.append(content);
  element.append(inner);
  return { element, content };
}

/** A section title inside the header the published section head has. */
function sectionHead() {
  const dom = el('header', 'ak-section-head ak-ed-section-title');
  // The heading takes no class: a skin styles it through `h2:not([class])`.
  const content = document.createElement('h2');
  dom.append(content);
  return {
    dom,
    contentDOM: content,
    update: (next) => next.type.name === 'sectionTitle',
    ignoreMutation: (mutation) =>
      mutation.type !== 'selection' && !content.contains(mutation.target),
  };
}

/**
 * The editor extension. `spec` is the spec the editor opened on, `compiled`
 * the one the page was compiled from and `snapshot(id)` clones a block of that
 * page (`snapshot.js`).
 */
export function publishedLook({ spec, compiled, snapshot }) {
  // The words the compiler writes above a callout, in the page's language.
  const words = stringsFor(spec?.meta?.locale).tones;
  // One copy per block: the page as saved never changes, and drawing a view
  // runs on every keystroke.
  const copies = new Map();
  const source = {
    words,
    blocks: specBlocks(spec),
    compiledBlocks: specBlocks(compiled),
    published: (id) => {
      if (!copies.has(id)) copies.set(id, snapshot(id));
      return copies.get(id);
    },
  };
  const key = new PluginKey('akPublishedLook');
  return Extension.create({
    name: 'akPublishedLook',
    addProseMirrorPlugins: () => [
      new Plugin({
        key,
        state: {
          init: (_config, state) => decorate(state.doc, source),
          apply: (tr, set) => {
            if (!tr.docChanged) return set;
            // Wrapping the word an input method is still composing would end
            // the composition, so the spans are only moved until it ends.
            if (tr.getMeta('composition') !== undefined) return set.map(tr.mapping, tr.doc);
            return decorate(tr.doc, source);
          },
        },
        props: {
          decorations(state) {
            return key.getState(state);
          },
          nodeViews: {
            sectionTitle: sectionHead,
            akList: titled(list('ak-ed-list')),
            checklist: titled(list('ak-ed-checklist')),
            akTable: titled(table),
          },
        },
      }),
    ],
  });
}
