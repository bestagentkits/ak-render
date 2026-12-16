import { Editor, Extension, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { inlineSegments, startShell } from './editor-shell.mjs';

const AkWidget = Node.create({
  name: 'akWidget',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes: () => ({ akKey: { default: null }, label: { default: '' } }),
  parseHTML: () => [{ tag: 'div[data-ak-widget]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'div',
    { 'data-ak-widget': '', class: 'ak-edit-widget', contenteditable: 'false' },
    HTMLAttributes.label,
  ],
});

// Carries the projected-entry key on the prose nodes.
const AkKey = Extension.create({
  name: 'akKey',
  addGlobalAttributes: () => [
    {
      types: ['paragraph', 'heading', 'blockquote'],
      attributes: { akKey: { default: null, keepOnSplit: false, renderHTML: () => ({}) } },
    },
  ],
});

function toInline(text) {
  return inlineSegments(text)
    .filter((segment) => segment.text !== '')
    .map((segment) => ({ type: 'text', text: segment.text, ...(segment.code ? { marks: [{ type: 'code' }] } : {}) }));
}

function fromInline(node) {
  let text = '';
  const unsupported = [];
  for (const child of node.content ?? []) {
    if (child.type !== 'text') {
      unsupported.push(child.type);
      continue;
    }
    const marks = (child.marks ?? []).map((mark) => mark.type);
    text += marks.includes('code') ? `\`${child.text}\`` : child.text;
    for (const mark of marks) if (mark !== 'code') unsupported.push(mark);
  }
  return { text, unsupported };
}

startShell({
  name: 'tiptap',
  mount(element, projected) {
    const content = projected.map((entry, index) => {
      const akKey = String(index);
      if (entry.kind === 'widget') return { type: 'akWidget', attrs: { akKey, label: entry.label } };
      const inline = toInline(entry.text);
      if (entry.kind === 'heading') return { type: 'heading', attrs: { akKey, level: Math.min(entry.level, 3) }, content: inline };
      if (entry.kind === 'quote') return { type: 'blockquote', content: [{ type: 'paragraph', attrs: { akKey }, content: inline }] };
      return { type: 'paragraph', attrs: { akKey }, content: inline };
    });
    const editor = new Editor({
      element,
      extensions: [
        StarterKit.configure({
          bold: false,
          italic: false,
          strike: false,
          underline: false,
          link: false,
          bulletList: false,
          orderedList: false,
          listItem: false,
          listKeymap: false,
          codeBlock: false,
          horizontalRule: false,
          hardBreak: false,
          heading: { levels: [1, 2, 3] },
          trailingNode: false,
        }),
        AkWidget,
        AkKey,
      ],
      content: { type: 'doc', content },
      // Tiptap would inject an un-nonced <style>; the CSP blocks it, so the
      // shell stylesheet carries the ProseMirror base rules instead.
      injectCSS: false,
    });
    const flatten = (nodes) => nodes.flatMap((node) => (node.type === 'blockquote' ? flatten(node.content ?? []) : [node]));
    return {
      editor,
      onChange: (callback) => editor.on('update', callback),
      readBack() {
        return flatten(editor.getJSON().content ?? []).map((node) => {
          const entry = projected[Number(node.attrs?.akKey ?? Number.NaN)];
          if (node.type === 'akWidget') return entry ?? { kind: 'widget', ref: undefined };
          const { text, unsupported } = fromInline(node);
          if (entry === undefined) return { ref: undefined, text };
          return { ...entry, text, ...(unsupported.length > 0 ? { unsupported } : {}) };
        });
      },
    };
  },
});
