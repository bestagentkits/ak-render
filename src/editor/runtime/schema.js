/**
 * The editor schema: one node per projected block kind and the four marks a
 * Page Spec stores (strong, em, code, link). Nothing outside this schema can
 * enter the document, so pasted markup is reduced to what the spec can hold.
 * Every block node carries `blockId`, the spec block id it stands for.
 */

import { Extension, Mark, mergeAttributes, Node, textblockTypeInputRule } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';

/** Node types that stand for one spec block. */
export const BLOCK_NODES = [
  'paragraph',
  'heading',
  'hero',
  'quote',
  'callout',
  'horizontalRule',
  'akList',
  'checklist',
  'codeBlock',
  'akTable',
  'section',
  'locked',
  'widget',
];

const BlockIds = Extension.create({
  name: 'akBlockIds',
  addGlobalAttributes() {
    return [
      {
        types: BLOCK_NODES,
        attributes: {
          blockId: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => element.getAttribute('data-block-id'),
            renderHTML: (attributes) =>
              attributes.blockId ? { 'data-block-id': attributes.blockId } : {},
          },
        },
      },
      {
        // `text` or `rich-text`; a new paragraph is a `text` block.
        types: ['paragraph'],
        attributes: {
          specType: { default: 'text', keepOnSplit: false, renderHTML: () => ({}) },
        },
      },
      {
        types: ['horizontalRule'],
        attributes: { label: { default: null, renderHTML: () => ({}) } },
      },
      {
        types: ['codeBlock', 'akList', 'checklist', 'akTable'],
        attributes: { title: { default: null, renderHTML: () => ({}) } },
      },
    ];
  },
});

/**
 * Link targets the spec accepts: http, https, mailto, or a relative path or
 * anchor. Whitespace and C0/C1 control characters are refused anywhere, even
 * leading: a browser strips a leading control character from a URL, so
 * "\u0001javascript:" would otherwise pass as a relative path.
 */
export function allowedHref(href) {
  const value = String(href ?? '');
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point.
  if (value === '' || /[\s<>"\u0000-\u001f\u007f-\u009f]/u.test(value)) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/iu.exec(value);
  return scheme === null ? !value.startsWith('//') : /^(https?|mailto)$/iu.test(scheme[1]);
}

/** Code that can sit inside strong, as a spec span can. */
export const AkCode = Mark.create({
  name: 'code',
  excludes: '',
  code: true,
  parseHTML: () => [{ tag: 'code' }],
  renderHTML: ({ HTMLAttributes }) => ['code', HTMLAttributes, 0],
  addKeyboardShortcuts() {
    return { 'Mod-e': () => this.editor.commands.toggleMark(this.name) };
  },
});

/** Headings hold plain text: the spec's heading text has no marks. */
const Heading = Node.create({
  name: 'heading',
  group: 'block',
  content: 'text*',
  marks: '',
  defining: true,
  addAttributes: () => ({ level: { default: 2, rendered: false } }),
  parseHTML: () => [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, attrs: { level } })),
  renderHTML: ({ node, HTMLAttributes }) => [`h${node.attrs.level}`, HTMLAttributes, 0],
  addKeyboardShortcuts() {
    const set = (level) => () => this.editor.commands.setNode(this.name, { level });
    return { 'Mod-Alt-2': set(2), 'Mod-Alt-3': set(3) };
  },
  addInputRules() {
    return [
      textblockTypeInputRule({
        find: /^(#{2,4})\s$/u,
        type: this.type,
        getAttributes: (match) => ({ level: match[1].length }),
      }),
    ];
  },
});

function plainTextblock(name, tag, className) {
  return Node.create({
    name,
    content: 'text*',
    marks: '',
    defining: true,
    parseHTML: () => [{ tag: `${tag}.${className}` }],
    renderHTML: ({ HTMLAttributes }) => [
      tag,
      mergeAttributes(HTMLAttributes, { class: className }),
      0,
    ],
    addKeyboardShortcuts() {
      // A title is one line: Enter moves on to the text that follows it.
      return {
        Enter: ({ editor }) => {
          const { state, view } = editor;
          const { $from } = state.selection;
          if ($from.parent.type.name !== name) return false;
          const after = $from.after();
          if (after < $from.end(-1)) {
            view.dispatch(
              state.tr
                .setSelection(TextSelection.near(state.doc.resolve(after + 1)))
                .scrollIntoView(),
            );
          }
          return true;
        },
      };
    },
  });
}

function proseTextblock(name, tag, className) {
  return Node.create({
    name,
    content: 'inline*',
    defining: true,
    parseHTML: () => [{ tag: `${tag}.${className}` }],
    renderHTML: ({ HTMLAttributes }) => [
      tag,
      mergeAttributes(HTMLAttributes, { class: className }),
      0,
    ],
  });
}

const HeroTitle = plainTextblock('heroTitle', 'h1', 'ak-ed-hero-title');
const HeroText = proseTextblock('heroText', 'p', 'ak-ed-hero-text');
const Hero = Node.create({
  name: 'hero',
  group: 'block',
  content: 'heroTitle heroText',
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: 'header.ak-ed-hero' }],
  renderHTML: ({ HTMLAttributes }) => [
    'header',
    mergeAttributes(HTMLAttributes, { class: 'ak-ed-hero' }),
    0,
  ],
});

const Quote = Node.create({
  name: 'quote',
  group: 'block',
  content: 'inline*',
  defining: true,
  addAttributes: () => ({ cite: { default: null, rendered: false } }),
  parseHTML: () => [{ tag: 'blockquote', contentElement: 'p' }],
  renderHTML: ({ node, HTMLAttributes }) => {
    const quote = [
      'blockquote',
      mergeAttributes(HTMLAttributes, { class: 'ak-quote ak-ed-quote' }),
      ['p', 0],
    ];
    if (node.attrs.cite) quote.push(['cite', { contenteditable: 'false' }, node.attrs.cite]);
    return quote;
  },
  addInputRules() {
    return [textblockTypeInputRule({ find: /^>\s$/u, type: this.type })];
  },
});

const CalloutTitle = plainTextblock('calloutTitle', 'p', 'ak-ed-callout-title');
const CalloutText = proseTextblock('calloutText', 'p', 'ak-ed-callout-text');
const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'calloutTitle calloutText',
  defining: true,
  isolating: true,
  addAttributes: () => ({ tone: { default: 'info', rendered: false } }),
  parseHTML: () => [{ tag: 'aside.ak-ed-callout' }],
  renderHTML: ({ node, HTMLAttributes }) => [
    'aside',
    mergeAttributes(HTMLAttributes, {
      class: 'ak-callout ak-ed-callout',
      'data-tone': node.attrs.tone,
    }),
    0,
  ],
});

const ListItem = proseTextblock('akListItem', 'li', 'ak-ed-list-item');
const List = Node.create({
  name: 'akList',
  group: 'block',
  content: 'akListItem+',
  parseHTML: () => [{ tag: 'ul.ak-ed-list' }],
  renderHTML: ({ HTMLAttributes }) => [
    'ul',
    mergeAttributes(HTMLAttributes, { class: 'ak-ed-list' }),
    0,
  ],
  addInputRules() {
    return [
      textblockTypeInputRule({ find: /^[-*]\s$/u, type: this.editor.schema.nodes.akListItem }),
    ];
  },
});

const CheckItem = Node.create({
  name: 'checkItem',
  content: 'text*',
  marks: '',
  defining: true,
  addAttributes: () => ({ done: { default: false, rendered: false } }),
  parseHTML: () => [{ tag: 'li.ak-ed-check' }],
  renderHTML: ({ node, HTMLAttributes }) => [
    'li',
    mergeAttributes(HTMLAttributes, { class: 'ak-ed-check', 'data-done': String(node.attrs.done) }),
    0,
  ],
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const item = document.createElement('li');
      item.className = 'ak-ed-check';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'ak-ed-check-box';
      box.contentEditable = 'false';
      const text = document.createElement('span');
      text.className = 'ak-ed-check-text';
      const sync = (current) => {
        box.checked = current.attrs.done === true;
        box.disabled = !editor.isEditable;
        item.dataset.done = String(current.attrs.done === true);
        box.setAttribute('aria-label', current.textContent || 'item');
      };
      box.addEventListener('change', () => {
        const pos = getPos();
        if (typeof pos !== 'number') return;
        editor.view.dispatch(editor.view.state.tr.setNodeAttribute(pos, 'done', box.checked));
      });
      item.append(box, text);
      sync(node);
      return {
        dom: item,
        contentDOM: text,
        update(next) {
          if (next.type.name !== 'checkItem') return false;
          sync(next);
          return true;
        },
        ignoreMutation: (mutation) => mutation.target === box,
        stopEvent: (event) => event.target === box,
      };
    };
  },
});
const Checklist = Node.create({
  name: 'checklist',
  group: 'block',
  content: 'checkItem+',
  parseHTML: () => [{ tag: 'ul.ak-ed-checklist' }],
  renderHTML: ({ HTMLAttributes }) => [
    'ul',
    mergeAttributes(HTMLAttributes, { class: 'ak-ed-checklist' }),
    0,
  ],
  addInputRules() {
    return [
      textblockTypeInputRule({ find: /^\[\s?\]\s$/u, type: this.editor.schema.nodes.checkItem }),
    ];
  },
});

const Cell = plainTextblock('akCell', 'td', 'ak-ed-cell');
const Row = Node.create({
  name: 'akRow',
  content: 'akCell+',
  parseHTML: () => [{ tag: 'tr.ak-ed-row' }],
  renderHTML: ({ HTMLAttributes }) => [
    'tr',
    mergeAttributes(HTMLAttributes, { class: 'ak-ed-row' }),
    0,
  ],
});
const Table = Node.create({
  name: 'akTable',
  group: 'block',
  content: 'akRow+',
  isolating: true,
  parseHTML: () => [{ tag: 'table.ak-ed-table' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    mergeAttributes(HTMLAttributes, { class: 'ak-table-wrap ak-ed-table-wrap' }),
    ['table', { class: 'ak-ed-table' }, ['tbody', 0]],
  ],
});

const SectionTitle = plainTextblock('sectionTitle', 'h2', 'ak-ed-section-title');
const Section = Node.create({
  name: 'section',
  group: 'block',
  content: 'sectionTitle block+',
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: 'section.ak-ed-section' }],
  renderHTML: ({ HTMLAttributes }) => [
    'section',
    mergeAttributes(HTMLAttributes, { class: 'ak-ed-section' }),
    0,
  ],
});

/**
 * A block the editor does not edit: a preview of its compiled markup, as
 * saved (`snapshot(id)` clones the page as it was when the editor booted, so
 * a reader's filter or toggle never leaks into the editor).
 */
function lockedNode(strings, snapshot) {
  return Node.create({
    name: 'locked',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,
    addAttributes: () => ({
      specType: { default: 'block', rendered: false },
      // A copy: the id of the block it copies (see `blockIdExtension`).
      source: { default: null, rendered: false },
    }),
    parseHTML: () => [{ tag: 'div.ak-ed-locked' }],
    renderHTML: ({ HTMLAttributes }) => [
      'div',
      mergeAttributes(HTMLAttributes, { class: 'ak-ed-locked' }),
    ],
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement('div');
        dom.className = 'ak-ed-locked';
        dom.dataset.blockId = node.attrs.blockId ?? '';
        const chip = document.createElement('p');
        chip.className = 'ak-ed-locked-chip';
        chip.textContent = `${node.attrs.specType} · ${strings.locked}`;
        dom.append(chip);
        const preview = snapshot(node.attrs.source ?? node.attrs.blockId ?? '');
        if (preview !== null) {
          const frame = document.createElement('div');
          frame.className = 'ak-ed-locked-preview';
          frame.inert = true;
          frame.setAttribute('aria-hidden', 'true');
          frame.append(preview);
          dom.append(frame);
        }
        return { dom, ignoreMutation: () => true };
      };
    },
  });
}

export function editorExtensions(strings, snapshot) {
  return [
    StarterKit.configure({
      heading: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      listKeymap: false,
      strike: false,
      underline: false,
      code: false,
      link: {
        openOnClick: false,
        autolink: false,
        linkOnPaste: true,
        defaultProtocol: 'https',
        protocols: ['http', 'https', 'mailto'],
        isAllowedUri: (url) => allowedHref(url),
        HTMLAttributes: { rel: 'noreferrer noopener', target: null },
      },
      codeBlock: {
        languageClassPrefix: 'language-',
        defaultLanguage: null,
        enableTabIndentation: true,
      },
    }),
    AkCode,
    Heading,
    Hero,
    HeroTitle,
    HeroText,
    Quote,
    Callout,
    CalloutTitle,
    CalloutText,
    List,
    ListItem,
    Checklist,
    CheckItem,
    Table,
    Row,
    Cell,
    Section,
    SectionTitle,
    lockedNode(strings, snapshot),
    BlockIds,
  ];
}
