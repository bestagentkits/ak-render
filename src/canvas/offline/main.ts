/** Entry of the private file. The SDK owns the only writable design. */
import { serializeDesign } from '../../design/serialize.js';
import { ancestorIds, parentIndex } from '../../design/tree.js';
import { documentIdFrom } from '../../document/document-identity.js';
import { prepareDrawing, read } from '../sdk/drawing.js';
import { type CanvasEmbed, CanvasError, mount } from '../sdk/index.js';
import { assemble, localDesign, nativeSource, type Payload } from './file.js';
import { canPick, download, saveCopy, stem } from './save-copy.js';

const runtime = document.currentScript?.textContent ?? '';
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = get('status');
const editor = get('editor');
const preview = get<HTMLImageElement>('preview');
const files = get('files');
const details = get<HTMLDetailsElement>('details');
const frame = get<HTMLSelectElement>('frame');
const notify = (message: string) => {
  status.textContent = message;
};
const reason = (error: unknown) =>
  error instanceof Error ? error.message : 'Could not complete the operation.';

function warnings(list: readonly string[]) {
  get('warnings').replaceChildren(
    ...list.map((message) => {
      const item = document.createElement('li');
      item.textContent = message;
      return item;
    }),
  );
  if (list.length) details.open = true;
}

let busy = false;
function action(id: string, step: () => string | Promise<string>) {
  get<HTMLButtonElement>(id).disabled = false;
  get(id).addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    editor.inert = true;
    files.inert = true;
    try {
      notify(await step());
    } catch (error) {
      notify(reason(error));
    } finally {
      busy = false;
      editor.inert = false;
      files.inert = false;
    }
  });
}

async function open() {
  const payload: Payload = JSON.parse(get('ak-canvas-source').textContent ?? '');
  const original = read(payload.source).document;
  let active: CanvasEmbed | undefined;
  const current = () => (active ? nativeSource(original, active.save().source) : payload.source);
  action('source', () => download(`${stem()}.akdesign`, current(), 'application/json'));
  files.hidden = false;
  details.hidden = false;
  const picker = canPick();
  get('support').textContent = picker
    ? 'Save a copy asks for a new file. If the browser cannot write there, the copy downloads instead.'
    : 'File picker unavailable. Save a copy downloads an independent HTML file.';
  if (typeof structuredClone !== 'function')
    throw new Error('This browser lacks structuredClone. Use a current browser.');
  if (
    typeof createImageBitmap !== 'function' &&
    Object.values(original.assets ?? {}).some((asset) => asset.mime.startsWith('image/'))
  )
    throw new Error('This browser cannot decode embedded pictures. Use a current browser.');
  const canvas = mount(editor, {
    versions: [1],
    capabilities: ['edit', 'assets', 'save', 'export'],
    label: 'Design editor',
  });
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) canvas.dispose();
  });
  const state = await canvas.load(serializeDesign(localDesign(payload)));
  active = canvas;
  editor.hidden = false;
  preview.hidden = true;
  warnings(state.warnings);
  notify(
    picker
      ? 'Editing offline. Save a copy to keep your changes.'
      : 'File picker unavailable. Save a copy uses downloads.',
  );
  // A pending draft correctly blocks save(). Remember the last successful
  // revision after each transaction, outside the SDK's notification guard.
  let applied = canvas.save();
  canvas.subscribe((event) => {
    if (['change', 'undo', 'redo'].includes(event.type)) {
      notify('Unsaved changes. Save a copy to keep this version.');
      warnings(event.state.warnings);
      queueMicrotask(() => {
        try {
          applied = canvas.save();
        } catch {
          // An interrupted update cannot authorize printing an older revision.
        }
      });
    }
  });
  window.addEventListener('beforeprint', () => {
    const note = get('print-note');
    note.textContent = '';
    try {
      try {
        applied = canvas.save();
      } catch (error) {
        if (
          !(error instanceof CanvasError && error.code === 'PENDING_TEXT') ||
          canvas.state().revision !== applied.revision
        )
          throw error;
        note.textContent = 'Pending text is excluded. Showing the last applied design.';
      }
      const { svg } = prepareDrawing(read(applied.source).document);
      preview.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    } catch (error) {
      preview.removeAttribute('src');
      note.textContent = 'Print unavailable. Finish the current edit and try again.';
      notify(reason(error));
    }
  });

  const copy = () => {
    const nonce = crypto.getRandomValues(new Uint32Array(4)).join('-');
    const id = documentIdFrom(`${payload.id}|copy|${nonce}`);
    const { html } = assemble({ ...payload, id, source: current() }, runtime);
    return html;
  };
  action('copy', () => saveCopy(`${stem()}-copy.html`, copy()));
  action('download', () => download(`${stem()}-editable.html`, copy()));
  const parents = parentIndex(original);
  for (const node of Object.values(original.nodes)) {
    if (node.type !== 'artboard' && node.type !== 'frame') continue;
    if (
      [node.id, ...ancestorIds(parents, node.id)].some((id) => {
        const entry = original.nodes[id];
        return entry?.hidden || entry?.opacity === 0;
      })
    )
      continue;
    frame.add(new Option(node.name || node.id, node.id));
  }
  if (!frame.length) {
    get('support').append(' Add a visible artboard or frame in Canvas Studio to publish HTML.');
    return;
  }
  get('publication').hidden = false;
  action('publish', () => {
    const published = canvas.export(frame.value, 'html');
    const notes = published.warnings.map((w) => w.message);
    warnings(notes);
    if (
      notes.length &&
      !window.confirm(
        `Review before sharing\n\n${notes.join('\n').slice(0, 1800)}\n\nDownload published HTML?`,
      )
    )
      return 'Publication cancelled. Review the export limits below.';
    return download(`${stem()}-published.html`, published.content);
  });
}

open().catch((error) =>
  notify(`Preview only. ${reason(error)} Open the native source in Canvas Studio to edit.`),
);
