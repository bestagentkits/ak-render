import {
  BlockNoteEditor,
  BlockNoteSchema,
  createBlockSpec,
  defaultBlockSpecs,
  defaultStyleSpecs,
} from '@blocknote/core';
import { inlineSegments, startShell } from './editor-shell.mjs';

const widgetSpec = createBlockSpec(
  {
    type: 'akWidget',
    propSchema: { label: { default: '' } },
    content: 'none',
  },
  {
    render: (block) => {
      const dom = document.createElement('div');
      dom.className = 'ak-edit-widget';
      dom.contentEditable = 'false';
      dom.textContent = block.props.label;
      return { dom };
    },
  },
);

// Only what a Page Spec can store: no bold, italic, links or lists.
const schema = BlockNoteSchema.create({
  blockSpecs: {
    paragraph: defaultBlockSpecs.paragraph,
    heading: defaultBlockSpecs.heading,
    quote: defaultBlockSpecs.quote,
    akWidget: typeof widgetSpec === 'function' ? widgetSpec() : widgetSpec,
  },
  styleSpecs: { code: defaultStyleSpecs.code },
});

function toInline(text) {
  return inlineSegments(text)
    .filter((segment) => segment.text !== '')
    .map((segment) => ({ type: 'text', text: segment.text, styles: segment.code ? { code: true } : {} }));
}

function fromInline(content) {
  let text = '';
  const unsupported = [];
  for (const item of content ?? []) {
    if (item.type !== 'text') {
      unsupported.push(item.type);
      continue;
    }
    text += item.styles?.code ? `\`${item.text}\`` : item.text;
    for (const style of Object.keys(item.styles ?? {})) if (style !== 'code') unsupported.push(style);
  }
  return { text, unsupported };
}

startShell({
  name: 'blocknote',
  mount(element, projected) {
    const byId = new Map();
    const initialContent = projected.map((entry, index) => {
      const id = `ak-${index}`;
      byId.set(id, entry);
      if (entry.kind === 'widget') return { id, type: 'akWidget', props: { label: entry.label } };
      if (entry.kind === 'heading') {
        return { id, type: 'heading', props: { level: Math.min(entry.level, 3) }, content: toInline(entry.text) };
      }
      return { id, type: entry.kind, content: toInline(entry.text) };
    });
    const editor = BlockNoteEditor.create({ schema, initialContent, trailingBlock: false, _tiptapOptions: { injectCSS: false } });
    editor.mount(element);
    return {
      editor,
      onChange: (callback) => editor.onChange(callback),
      readBack() {
        return editor.document.map((block) => {
          const entry = byId.get(block.id);
          if (block.type === 'akWidget') return entry ?? { kind: 'widget', ref: undefined };
          const { text, unsupported } = fromInline(block.content);
          if (entry === undefined) return { ref: undefined, text };
          return { ...entry, text, ...(unsupported.length > 0 ? { unsupported } : {}) };
        });
      },
    };
  },
});
