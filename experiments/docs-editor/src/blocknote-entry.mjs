import {
  BlockNoteEditor,
  BlockNoteSchema,
  createBlockSpec,
  createStyleSpec,
  defaultBlockSpecs,
  defaultStyleSpecs,
} from '@blocknote/core';
import { runsOf, startShell, textOf } from './editor-shell.mjs';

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

// BlockNote's default code style excludes every other style, so a code span
// inside `**strong**` would lose its bold. This one excludes nothing else.
const codeSpec = createStyleSpec(
  { type: 'code', propSchema: 'boolean' },
  {
    render: () => {
      const dom = document.createElement('code');
      return { dom, contentDOM: dom };
    },
  },
);

// Only what a Page Spec can store: code spans and bold. No italic, links or lists.
const schema = BlockNoteSchema.create({
  blockSpecs: {
    paragraph: defaultBlockSpecs.paragraph,
    heading: defaultBlockSpecs.heading,
    quote: defaultBlockSpecs.quote,
    akWidget: typeof widgetSpec === 'function' ? widgetSpec() : widgetSpec,
  },
  styleSpecs: { bold: defaultStyleSpecs.bold, code: codeSpec },
});

function toInline(entry) {
  return runsOf(entry).map((run) => ({
    type: 'text',
    text: run.text,
    styles: { ...(run.code ? { code: true } : {}), ...(run.strong ? { bold: true } : {}) },
  }));
}

function fromInline(entry, content) {
  const runs = [];
  const unsupported = [];
  for (const item of content ?? []) {
    if (item.type !== 'text') {
      unsupported.push(item.type);
      continue;
    }
    const styles = item.styles ?? {};
    runs.push({ text: item.text, code: styles.code === true, strong: styles.bold === true });
    for (const style of Object.keys(styles)) if (style !== 'code' && style !== 'bold') unsupported.push(style);
  }
  const stored = textOf(entry, runs);
  return { text: stored.text, unsupported: [...unsupported, ...stored.unsupported] };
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
        return { id, type: 'heading', props: { level: Math.min(entry.level, 3) }, content: toInline(entry) };
      }
      return { id, type: entry.kind, content: toInline(entry) };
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
          const { text, unsupported } = fromInline(entry, block.content);
          if (entry === undefined) return { ref: undefined, text };
          return { ...entry, text, ...(unsupported.length > 0 ? { unsupported } : {}) };
        });
      },
    };
  },
});
