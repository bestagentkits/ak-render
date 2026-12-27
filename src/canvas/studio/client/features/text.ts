/**
 * Editing text where it is drawn. The text engine keeps the text, the styles
 * and the undo steps; a transparent text field over the layer receives the keys
 * and the input method; caret and selection are drawn from the same line layout
 * that draws the glyphs.
 */
import type { DesignDocument, TextNode, TextStyle } from '../../../../design/types.js';
import { graphemeBoundaries } from '../../../../graphemes.js';
import { toLocalPoint } from '../../../layout/edit.js';
import type { ResolvedScene } from '../../../render/resolved.js';
import {
  type CaretMove,
  type CaretState,
  caretAt,
  moveCaret,
  offsetAtPoint,
  selectionRects,
} from '../../../text/caret.js';
import { editStateFor, rebaseEditState, storeEdit } from '../../../text/document-state.js';
import {
  compositionEnd,
  compositionStart,
  compositionUpdate,
  type EditState,
  selectionOf,
  setSelection,
  setStyle,
  syncText,
} from '../../../text/editing.js';
import { BUNDLED_FACES } from '../../../text/fonts.js';
import type { StylePatch } from '../../../text/runs.js';
import type { TextLayout } from '../../../text/types.js';
import { toScreen } from '../../model/view.js';
import type { App } from '../app.js';
import { button, h, s } from '../dom.js';
import { type MessageKey, t } from '../i18n.js';
import { field, section } from '../inspector.js';
import type { Feature, Gesture } from '../registry.js';
import type { Stage } from '../stage.js';

interface Editor {
  state: EditState;
  area: HTMLTextAreaElement;
  affinity: 'upstream' | 'downstream';
  goalX?: number | undefined;
  /** The scene showing an input method's text, which is not stored yet. */
  preview?: ResolvedScene | undefined;
}

let editor: Editor | undefined;
let canvas: Stage | undefined;
let sessions = 0;

const textNode = (app: App, id: string): TextNode | undefined => {
  const node = app.node(id);
  return node?.type === 'text' ? (node as TextNode) : undefined;
};

/** The line layout on screen, which is the preview's while composing. */
const layoutOf = (app: App): TextLayout | undefined =>
  editor && (editor.preview ?? app.scene).items.get(editor.state.nodeId)?.text;

function close(app: App, repaint = true): void {
  if (!editor) return;
  const { area, preview } = editor;
  editor = undefined;
  app.editing = undefined;
  area.remove();
  if (preview) canvas?.restore();
  if (repaint) app.emit('selection');
}

/** Put the field's text and selection back to what the editor holds. */
function refill(): void {
  if (!editor) return;
  const { area, state } = editor;
  if (area.value !== state.text) area.value = state.text;
  const [start, end] = selectionOf(state);
  area.setSelectionRange(start, end, state.focus < state.anchor ? 'backward' : 'forward');
}

/** Store what a call made of the state, and draw the result. */
function store(app: App, next: EditState): void {
  if (!editor || app.busy) return;
  const stored = storeEdit(app.writer, editor.state, next, { label: 'text' });
  if (!stored) {
    close(app);
    return;
  }
  editor.state = stored;
  editor.preview = undefined;
  if (stored.refused)
    app.message(
      stored.refused.endsWith('locked')
        ? t('textLocked')
        : t('textRefused', { why: stored.refused }),
    );
  app.stored();
  refill();
}

/** Draw the text an input method is composing, without storing it. */
function compose(app: App): void {
  if (!editor || !canvas) return;
  const { state } = editor;
  const node = textNode(app, state.nodeId);
  if (!node) return;
  const next = { ...node, text: state.text, runs: state.runs } as TextNode;
  const doc: DesignDocument = {
    ...app.document,
    nodes: { ...app.document.nodes, [state.nodeId]: next },
  };
  editor.preview = app.resolved(doc);
  const root = app.layout.roots.find((key) => contains(app, key, state.nodeId));
  if (root) canvas.previewRoot(editor.preview, root);
  canvas.paint();
}

function contains(app: App, key: string, id: string): boolean {
  return (
    key === id || (app.layout.nodes.get(key)?.children ?? []).some((c) => contains(app, c, id))
  );
}

/** Move the engine's selection to the field's. */
function select(app: App, anchor: number, focus: number): void {
  if (!editor || editor.state.composition) return;
  editor.state = setSelection(editor.state, anchor, focus);
  canvas?.paint();
  app.emit('selection');
}

const MOVES: Record<string, [CaretMove, CaretMove]> = {
  ArrowLeft: ['left', 'word-left'],
  ArrowRight: ['right', 'word-right'],
  ArrowUp: ['up', 'up'],
  ArrowDown: ['down', 'down'],
  Home: ['line-start', 'line-start'],
  End: ['line-end', 'line-end'],
};

const TOGGLES: Record<string, [keyof TextStyle, unknown]> = {
  b: ['fontWeight', 700],
  i: ['italic', true],
  u: ['decoration', 'underline'],
};

/** Change the style of the selected range, or of the next typed text. */
function restyle(app: App, patch: StylePatch): void {
  if (!editor) return;
  store(app, setStyle(editor.state, patch));
}

function keydown(app: App, event: KeyboardEvent): void {
  if (!editor || event.isComposing) return;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const mod = event.ctrlKey || event.metaKey;
  const move = MOVES[event.key];
  const layout = layoutOf(app);
  if (key === 'Escape') {
    close(app);
    canvas?.element.focus();
  } else if (move && layout && !event.metaKey) {
    const { state } = editor;
    const from: CaretState = {
      offset: state.focus,
      affinity: editor.affinity,
      ...(editor.goalX === undefined ? {} : { goalX: editor.goalX }),
    };
    const to = moveCaret(
      layout,
      graphemeBoundaries(state.text),
      from,
      move[event.ctrlKey || event.altKey ? 1 : 0],
      state.text,
    );
    editor.affinity = to.affinity ?? 'downstream';
    editor.goalX = to.goalX;
    select(app, event.shiftKey ? state.anchor : to.offset, to.offset);
    refill();
  } else if (mod && key === 'z') {
    if (event.shiftKey) app.redo();
    else app.undo();
  } else if (mod && key === 'y') app.redo();
  else if (mod && TOGGLES[key]) {
    const [property, value] = TOGGLES[key];
    const node = textNode(app, editor.state.nodeId);
    const [start] = selectionOf(editor.state);
    const run = editor.state.runs.find((r) => r.start <= start && r.end > start);
    const now = { ...node?.textStyle, ...run?.textStyle }[property];
    restyle(app, { [property]: now === value ? null : value } as StylePatch);
    editor?.area.focus();
  } else return;
  event.preventDefault();
}

function open(app: App, id: string): boolean {
  const node = textNode(app, id);
  if (!node || app.busy || app.readOnly) return false;
  sessions += 1;
  const state = editStateFor(app.document, id, { session: `studio-${sessions}` });
  if (!state || !canvas) return false;
  if (state.contentLocked) {
    app.message(t('textLocked'));
    return true;
  }
  close(app, false);
  const area = h('textarea', {
    class: 'text-edit',
    'aria-label': t('editText'),
    spellcheck: 'false',
    autocomplete: 'off',
  });
  editor = { state: setSelection(state, 0, state.text.length), area, affinity: 'downstream' };
  area.addEventListener('input', () => {
    if (!editor || editor.state.composition) return;
    editor.goalX = undefined;
    store(app, syncText(editor.state, area.value, area.selectionEnd));
  });
  area.addEventListener('compositionstart', () => {
    if (editor) editor.state = compositionStart(editor.state);
  });
  area.addEventListener('compositionupdate', (event) => {
    if (!editor) return;
    editor.state = compositionUpdate(editor.state, event.data);
    compose(app);
  });
  area.addEventListener('compositionend', (event) => {
    if (!editor?.state.composition) return;
    const before = editor.state;
    const after = compositionEnd(before, event.data);
    // `storeEdit` compares with the state from before the composition.
    store(app, after);
  });
  area.addEventListener('selectionchange', () => {
    if (!editor || editor.state.composition || area.value !== editor.state.text) return;
    const backward = area.selectionDirection === 'backward';
    const [start, end] = [area.selectionStart, area.selectionEnd];
    const [anchor, focus] = backward ? [end, start] : [start, end];
    const [from, to] = selectionOf(editor.state);
    if (from !== start || to !== end) select(app, anchor, focus);
  });
  area.addEventListener('keydown', (event) => keydown(app, event));
  canvas.element.parentElement?.append(area);
  app.editing = id;
  app.scope = app.layout.nodes.get(id)?.parent ?? null;
  app.select([id]);
  area.focus({ preventScroll: true });
  refill();
  canvas.paint();
  return true;
}

/** Caret, selection and the place of the field, redrawn with the canvas. */
function overlay(app: App, layer: SVGGElement): void {
  if (!editor) return;
  const id = editor.state.nodeId;
  // Another file, another selection or a removed layer ends the editing.
  if (app.editing !== id || app.selection.length !== 1 || app.selection[0] !== id) {
    close(app, false);
    return;
  }
  if (!editor.preview) {
    const fresh = rebaseEditState(editor.state, app.document);
    if (!fresh) {
      close(app, false);
      return;
    }
    editor.state = fresh;
    refill();
  }
  const scene = editor.preview ?? app.scene;
  const shown = scene.layout.nodes.get(id);
  const layout = scene.items.get(id)?.text;
  if (!shown || !layout) return;
  const [a, b, c, d, e, f] = shown.matrix;
  const { zoom, panX, panY } = app.view;
  const quad = (x: number, y: number, width: number, height: number) =>
    [
      [x, y],
      [x + width, y],
      [x + width, y + height],
      [x, y + height],
    ]
      .map(([px = 0, py = 0]) =>
        toScreen(app.view, { x: a * px + c * py + e, y: b * px + d * py + f }),
      )
      .map((p) => `${p.x},${p.y}`)
      .join(' ');
  const [start, end] = selectionOf(editor.state);
  for (const rect of selectionRects(layout, start, end))
    layer.append(
      s('polygon', {
        class: 'text-selection',
        points: quad(rect.x, rect.y, rect.width, rect.height),
      }),
    );
  const caret = caretAt(layout, editor.state.focus, editor.affinity);
  if (start === end)
    layer.append(
      s('polygon', {
        class: 'caret',
        points: quad(caret.x, caret.top, 1.5 / zoom, caret.height),
      }),
    );
  // The field sits on the caret, where an input method opens its own window.
  const x = a * caret.x + c * caret.top + e;
  const y = b * caret.x + d * caret.top + f;
  const { style } = editor.area;
  style.transform = `matrix(${a * zoom}, ${b * zoom}, ${c * zoom}, ${d * zoom}, ${x * zoom + panX}, ${y * zoom + panY})`;
  style.width = '2px';
  style.height = `${caret.height}px`;
}

/** A drag over the text of the open layer selects; a press elsewhere closes. */
function press(app: App, at: { x: number; y: number }, shift: boolean): Gesture | undefined {
  if (!editor) return undefined;
  const id = editor.state.nodeId;
  const shown = app.layout.nodes.get(id);
  const layout = layoutOf(app);
  const offset = (world: { x: number; y: number }) => {
    const local = toLocalPoint(app.layout, id, world);
    return local && layout ? offsetAtPoint(layout, local.x, local.y) : undefined;
  };
  const local = toLocalPoint(app.layout, id, at);
  const inside =
    local &&
    shown &&
    local.x >= 0 &&
    local.y >= 0 &&
    local.x <= shown.width &&
    local.y <= shown.height;
  const first = offset(at);
  if (!inside || !first) {
    close(app);
    return undefined;
  }
  const anchor = shift ? editor.state.anchor : first.offset;
  const to = (hit: { offset: number; affinity: 'upstream' | 'downstream' }) => {
    if (!editor) return;
    editor.affinity = hit.affinity;
    editor.goalX = undefined;
    select(app, anchor, hit.offset);
    refill();
    editor.area.focus({ preventScroll: true });
  };
  to(first);
  return {
    move(world) {
      const hit = offset(world);
      if (hit) to(hit);
    },
    end: () => editor?.area.focus({ preventScroll: true }),
    cancel: () => undefined,
  };
}

const families = (app: App) =>
  [
    ...new Set([
      ...BUNDLED_FACES.map((face) => face.family),
      ...Object.values(app.document.assets ?? {}).flatMap((asset) =>
        'family' in asset && typeof asset.family === 'string' ? [asset.family] : [],
      ),
    ]),
  ].sort();

/** The text properties: of the selected range while editing, else of the layer. */
function inspector(app: App): HTMLElement | null {
  const id = app.selection.length === 1 ? (app.selection[0] as string) : undefined;
  const node = id === undefined ? undefined : textNode(app, id);
  if (id === undefined || !node) return null;
  const editing = editor?.state.nodeId === id;
  const [start] = editing && editor ? selectionOf(editor.state) : [0];
  const run = editing ? editor?.state.runs.find((r) => r.start <= start && r.end > start) : null;
  // What the next typed text will have, when only a caret is placed.
  const caret = editing && editor && selectionOf(editor.state)[0] === selectionOf(editor.state)[1];
  const style: TextStyle = {
    ...node.textStyle,
    ...((caret && editor?.state.pending) || run?.textStyle),
  };
  const layer = (props: Record<string, unknown>) =>
    app.run([{ type: 'set', id, props }], { label: 'text' });
  // A field keeps the focus the user put there; a button gives it back to the text.
  const apply = (patch: StylePatch) => {
    // As the style keys do: the selected text, or what is typed next.
    if (editing) {
      restyle(app, patch);
      app.emit('selection');
      return;
    }
    const next: Record<string, unknown> = { ...node.textStyle, ...patch };
    for (const [key, value] of Object.entries(next)) if (value === null) delete next[key];
    layer({ textStyle: next });
  };
  const choose = (
    label: MessageKey,
    value: string,
    options: Array<[string, string]>,
    commit: (value: string) => void,
  ) => {
    const select = h(
      'select',
      {
        'data-field': t(label),
        onchange: (event: Event) => commit((event.target as HTMLSelectElement).value),
      },
      ...options.map(([key, text]) => h('option', { value: key }, text)),
    );
    select.value = value;
    return h('label', { class: 'field' }, h('span', {}, t(label)), select);
  };
  const toggle = (label: MessageKey, on: boolean, patch: StylePatch) =>
    button(
      t(label),
      () => {
        apply(patch);
        editor?.area.focus();
      },
      { 'aria-pressed': String(on) },
    );
  const number = (value: unknown, fallback: number) =>
    String(typeof value === 'number' ? value : fallback);
  const family = typeof style.fontFamily === 'string' ? style.fontFamily : '';
  return section(
    t('textSection'),
    button(t('editText'), () => open(app, id)),
    choose(
      'fontFamily',
      family,
      // A family the design names but does not carry is listed too, not shown as blank.
      [...new Set(['', family, ...families(app)])].map((f): [string, string] => [f, f || '-']),
      (value) => apply({ fontFamily: value || null }),
    ),
    h(
      'div',
      { class: 'grid' },
      field(t('fontSize'), number(style.fontSize, 16), (v) =>
        apply({ fontSize: Math.min(1000, Math.max(1, Number(v))) }),
      ),
      field(t('fontWeight'), number(style.fontWeight, 400), (v) =>
        apply({ fontWeight: Math.min(900, Math.max(100, Number(v))) }),
      ),
      h(
        'label',
        { class: 'field' },
        h('span', {}, t('textColor')),
        h('input', {
          type: 'color',
          'data-field': t('textColor'),
          value: /^#[0-9a-f]{6}/iu.exec(String(style.color ?? ''))?.[0] ?? '#000000',
          onchange: (event: Event) => apply({ color: (event.target as HTMLInputElement).value }),
        }),
      ),
    ),
    h(
      'div',
      { class: 'buttons' },
      toggle('italic', style.italic === true, { italic: style.italic ? null : true }),
      toggle('underline', style.decoration === 'underline', {
        decoration: style.decoration === 'underline' ? null : 'underline',
      }),
    ),
    h(
      'div',
      { class: 'grid' },
      choose(
        'textAlign',
        node.align ?? 'left',
        [
          ['left', t('left')],
          ['center', t('centre')],
          ['right', t('right')],
          ['justify', t('justify')],
        ],
        (value) => layer({ align: value === 'left' ? null : value }),
      ),
      choose(
        'vertical',
        node.verticalAlign ?? 'top',
        [
          ['top', t('top')],
          ['middle', t('middle')],
          ['bottom', t('bottom')],
        ],
        (value) => layer({ verticalAlign: value === 'top' ? null : value }),
      ),
    ),
  );
}

export const textFeature: Feature = {
  id: 'text',
  mount(app, stage) {
    canvas = stage;
    // Leaving the field for the canvas or a panel keeps the layer open.
    app.on((change) => {
      if (change === 'selection' && editor && app.editing !== editor.state.nodeId)
        close(app, false);
    });
  },
  open: (app, key) => open(app, key),
  press: (app, { event, world }) => press(app, world, event.shiftKey),
  overlay,
  inspector,
};
