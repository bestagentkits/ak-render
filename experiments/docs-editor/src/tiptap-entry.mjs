import { Editor, Extension, Mark, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { runsOf, startShell, textOf } from './editor-shell.mjs';

// StarterKit's code mark excludes every other mark, so a code span inside
// `**strong**` would lose its bold. This one excludes only itself.
const InlineCode = Mark.create({
  name: 'code',
  code: true,
  parseHTML: () => [{ tag: 'code' }],
  renderHTML: ({ HTMLAttributes }) => ['code', HTMLAttributes, 0],
});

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

function toInline(entry) {
  return runsOf(entry).map((run) => {
    const marks = [...(run.strong ? [{ type: 'bold' }] : []), ...(run.code ? [{ type: 'code' }] : [])];
    return { type: 'text', text: run.text, ...(marks.length > 0 ? { marks } : {}) };
  });
}

function fromInline(entry, node) {
  const runs = [];
  const unsupported = [];
  for (const child of node.content ?? []) {
    if (child.type !== 'text') {
      unsupported.push(child.type);
      continue;
    }
    const marks = (child.marks ?? []).map((mark) => mark.type);
    runs.push({ text: child.text, code: marks.includes('code'), strong: marks.includes('bold') });
    for (const mark of marks) if (mark !== 'code' && mark !== 'bold') unsupported.push(mark);
  }
  const stored = textOf(entry, runs);
  return { text: stored.text, unsupported: [...unsupported, ...stored.unsupported] };
}

startShell({
  name: 'tiptap',
  mount(element, projected) {
    const content = projected.map((entry, index) => {
      const akKey = String(index);
      if (entry.kind === 'widget') return { type: 'akWidget', attrs: { akKey, label: entry.label } };
      const inline = toInline(entry);
      if (entry.kind === 'heading') return { type: 'heading', attrs: { akKey, level: Math.min(entry.level, 3) }, content: inline };
      if (entry.kind === 'quote') return { type: 'blockquote', content: [{ type: 'paragraph', attrs: { akKey }, content: inline }] };
      return { type: 'paragraph', attrs: { akKey }, content: inline };
    });
    const editor = new Editor({
      element,
      extensions: [
        StarterKit.configure({
          code: false,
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
        InlineCode,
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
          const { text, unsupported } = fromInline(entry ?? { inline: true }, node);
          if (entry === undefined) return { ref: undefined, text };
          return { ...entry, text, ...(unsupported.length > 0 ? { unsupported } : {}) };
        });
      },
    };
  },
});
