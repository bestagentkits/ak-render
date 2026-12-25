/**
 * In-place text editing on the canvas, with the page editor's Tiptap marks and
 * span conversion. A text box is paragraphs; a list is paragraphs with an
 * indent level. What the person does not change is written back as it was.
 */

import { Editor, Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { proseValue } from '../../../document/inline-spans.ts';
import { button } from '../../../editor/runtime/button.js';
import { inline, spans } from '../../../editor/runtime/convert.js';
import { AkCode, allowedHref } from '../../../editor/runtime/schema.js';
import { el, textButton } from './dom.js';

const MAX_LEVEL = 4;

/** List items carry their indent; Tab and Shift+Tab change it. */
const Level = Extension.create({
  name: 'akLevel',
  addGlobalAttributes: () => [
    {
      types: ['paragraph'],
      attributes: {
        level: {
          default: 0,
          parseHTML: (node) => Number(node.getAttribute('data-level')) || 0,
          renderHTML: (attributes) => ({ 'data-level': attributes.level }),
        },
      },
    },
  ],
  addKeyboardShortcuts() {
    const indent = (by) => () => {
      const level = this.editor.getAttributes('paragraph').level ?? 0;
      const next = Math.max(0, Math.min(MAX_LEVEL, level + by));
      return this.editor.commands.updateAttributes('paragraph', { level: next });
    };
    return { Tab: indent(1), 'Shift-Tab': indent(-1) };
  },
});

const itemOf = (entry) =>
  typeof entry === 'string' || Array.isArray(entry) ? { text: entry } : entry;

/** The editor document of a text or shape object. */
function documentOf(object) {
  const paragraph = (value, level = 0) => {
    const content = inline(value);
    return { type: 'paragraph', attrs: { level }, ...(content.length > 0 ? { content } : {}) };
  };
  if (object.items !== undefined) {
    return {
      type: 'doc',
      content: object.items.map((entry) => paragraph(itemOf(entry).text, itemOf(entry).level ?? 0)),
    };
  }
  const value = object.text ?? '';
  const lines = typeof value === 'string' ? value.split('\n') : [value];
  return { type: 'doc', content: lines.map((line) => paragraph(line)) };
}

/** The fields to write for what the editor now holds. */
function changesFrom(doc, object) {
  const paragraphs = doc.content ?? [];
  if (object.items !== undefined) {
    const items = paragraphs.map((node, i) => {
      const before = object.items[i] === undefined ? undefined : itemOf(object.items[i]);
      const text = proseValue(spans(node.content), before?.text);
      const level = node.attrs?.level ?? 0;
      if (level === 0 && before?.level === undefined) return text;
      return { text, level };
    });
    return { items };
  }
  const lines = paragraphs.map((node) => proseValue(spans(node.content)));
  if (lines.every((line) => typeof line === 'string')) return { text: lines.join('\n') };
  const joined = paragraphs.flatMap((node, i) => [
    ...(i === 0 ? [] : [{ text: '\n' }]),
    ...spans(node.content),
  ]);
  return { text: proseValue(joined, Array.isArray(object.text) ? object.text : undefined) };
}

/**
 * @param {object} host
 * @param {HTMLElement} host.stage Where the editor is placed.
 * @param {object} host.object The text or shape object.
 * @param {(changes: object) => void} host.onChange
 * @param {() => void} host.onClose
 */
export function openTextEditor({ stage, object, strings: t, onChange, onClose }) {
  const root = el('div', 'ak-de-text');
  const bar = el('div', 'ak-de-text-bar');
  bar.setAttribute('role', 'toolbar');
  const surface = el('div', 'ak-de-text-surface');
  root.append(surface, bar);
  stage.append(root);
  let written = JSON.stringify(documentOf(object));
  const editor = new Editor({
    element: surface,
    injectCSS: false,
    content: documentOf(object),
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        listKeymap: false,
        strike: false,
        underline: false,
        codeBlock: false,
        horizontalRule: false,
        trailingNode: false,
        code: false,
        link: {
          openOnClick: false,
          autolink: false,
          isAllowedUri: (url) => allowedHref(url),
        },
      }),
      AkCode,
      Level,
    ],
    editorProps: {
      attributes: { 'aria-label': t.editText, role: 'textbox', 'aria-multiline': 'true' },
    },
    onUpdate: () => commit(),
  });
  surface.dataset.list = String(object.items !== undefined);

  function commit() {
    const doc = editor.getJSON();
    const now = JSON.stringify(doc);
    if (now === written) return;
    written = now;
    onChange(changesFrom(doc, object));
  }

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    commit();
    editor.destroy();
    root.remove();
    onClose();
  }

  for (const [name, label, mark, shortcut] of [
    ['bold', t.bold, 'bold', 'Ctrl+B'],
    ['italic', t.italic, 'italic', 'Ctrl+I'],
    ['code', t.codeMark, 'code', 'Ctrl+E'],
  ]) {
    const made = button({
      name,
      label,
      shortcut,
      onClick: () => editor.chain().focus().toggleMark(mark).run(),
    });
    bar.append(made.wrap);
  }
  const done = textButton(t.done, () => close(), 'ak-ed-btn--primary');
  done.dataset.action = 'text-done';
  bar.append(done);
  root.addEventListener('keydown', (event) => {
    // Save goes on to the deck, which takes the typed words first.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') return;
    // The deck's other shortcuts must not act while words are typed.
    event.stopPropagation();
    if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
      event.preventDefault();
      close();
    }
  });
  root.addEventListener('focusout', (event) => {
    if (!root.contains(event.relatedTarget))
      queueMicrotask(() => {
        if (!root.contains(document.activeElement)) close();
      });
  });
  editor.commands.focus('end');
  return { root, close, commit };
}
