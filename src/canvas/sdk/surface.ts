/** Compact editing controls scoped to this one embed. The only markup here
 * is the fixed shell. All authored names and text are DOM text, never HTML. */
import type { TextNode } from '../../design/types.js';
import { hitTest } from '../layout/hit.js';
import { moveCommands } from '../studio/model/arrange.js';
import { toggleSelected } from '../studio/model/selection.js';
import { createTextMeasurer } from '../text/measure.js';
import { vectorContains } from '../vector/bounds-hit.js';
import { type CanvasEmbed, CanvasError, type CanvasState, type Policy } from './contract.js';
import type { Drawing } from './drawing.js';
import { shell } from './shell.js';

const arrows = new Map([
  ['ArrowLeft', [-1, 0]],
  ['ArrowRight', [1, 0]],
  ['ArrowUp', [0, -1]],
  ['ArrowDown', [0, 1]],
]);
const SVG = 'http://www.w3.org/2000/svg';
type Drag = { id: number; start: DOMPoint; revision: string };

export class Surface {
  readonly owner: Document;
  private readonly host: HTMLElement;
  private readonly stage: SVGSVGElement;
  private readonly panel: HTMLElement;
  private readonly picture: HTMLElement;
  private readonly title: HTMLElement;
  private readonly layer: HTMLSelectElement;
  private readonly message: HTMLElement;
  private readonly undo: HTMLButtonElement;
  private readonly redo: HTMLButtonElement;
  private readonly editor: HTMLTextAreaElement;
  private readonly apply: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly marks: SVGGElement;
  private drawing?: Drawing;
  private selection: readonly string[] = [];
  private drag: Drag | undefined;
  private pending = false;
  private submitting = false;
  private original = '';
  constructor(
    container: HTMLElement,
    private readonly policy: Policy,
    private readonly port: CanvasEmbed,
    signal: AbortSignal,
  ) {
    this.owner = container.ownerDocument;
    this.host = this.owner.createElement('div');
    const root = this.host.attachShadow({ mode: 'open' });
    root.innerHTML = shell;
    const get = <T extends Element>(name: string) => root.querySelector(name) as T;
    this.panel = get('.canvas');
    this.panel.setAttribute('aria-label', policy.label);
    this.title = get('strong');
    this.picture = get('.picture');
    this.stage = get('.stage');
    this.marks = get('.stage g');
    this.layer = get('select');
    this.message = get('[role=status]');
    this.undo = get('#undo');
    this.redo = get('#redo');
    this.editor = get('textarea');
    this.apply = get('#apply');
    this.cancel = get('#cancel');
    get('.mode').textContent = policy.readOnly ? 'View only' : 'Edit';
    if (policy.readOnly || policy.history === 'host') get<HTMLElement>('.history').hidden = true;
    this.layer.addEventListener(
      'change',
      () => this.run(() => port.select(this.layer.value ? [this.layer.value] : [])),
      { signal },
    );
    this.undo.addEventListener('click', () => this.history(false), { signal });
    this.redo.addEventListener('click', () => this.history(true), { signal });
    this.editor.addEventListener('input', () => this.controls(), { signal });
    this.apply.addEventListener(
      'click',
      () =>
        this.run(async () => {
          const id = this.selection[0];
          if (!id || !this.dirty()) return;
          this.submitting = true;
          try {
            await port.apply(
              [{ type: 'set', id, props: { text: this.editor.value } }],
              this.revision(),
            );
          } finally {
            this.submitting = false;
            this.controls();
          }
        }),
      { signal },
    );
    this.cancel.addEventListener(
      'click',
      () => {
        this.editor.value = this.original;
        this.controls();
        this.stage.focus();
      },
      { signal },
    );
    this.stage.addEventListener('pointerdown', (e) => this.press(e), { signal });
    this.stage.addEventListener('pointermove', (e) => this.move(e, false), { signal });
    this.stage.addEventListener('pointerup', (e) => this.move(e, true), { signal });
    this.stage.addEventListener('lostpointercapture', () => this.release(), { signal });
    this.stage.addEventListener('pointercancel', () => this.release(), { signal });
    this.panel.addEventListener('keydown', (e) => this.key(e), { signal });
    this.panel.addEventListener('keyup', (e) => e.stopPropagation(), { signal });
    container.append(this.host);
  }
  remove() {
    this.release();
    this.drawing?.image.removeAttribute('src');
    this.host.remove();
  }
  dirty() {
    return !this.submitting && this.editor.value !== this.original;
  }
  busy(value: boolean) {
    this.pending = value;
    this.panel.setAttribute('aria-busy', String(value));
    this.controls();
  }
  private controls() {
    const state = this.port.state();
    const blocked = this.pending || this.dirty();
    this.layer.disabled = blocked || !this.drawing;
    this.editor.readOnly = this.pending;
    this.apply.disabled = this.pending || !this.dirty();
    this.cancel.disabled = this.pending || !this.dirty();
    this.undo.disabled = blocked || !state.canUndo;
    this.redo.disabled = blocked || !state.canRedo;
  }
  private revision() {
    return this.port.state().revision as string;
  }
  private async run(action: () => unknown) {
    try {
      await action();
    } catch (error) {
      this.message.textContent =
        error instanceof CanvasError ? error.message : 'Could not apply this change.';
      this.message.dataset.error = 'true';
      this.layer.value = this.selection.length === 1 ? (this.selection[0] as string) : '';
    }
  }
  private history(redo: boolean) {
    if (this.policy.history === 'host' || this.policy.readOnly) return;
    this.run(() => (redo ? this.port.redo(this.revision()) : this.port.undo(this.revision())));
  }
  private key(e: KeyboardEvent) {
    // Native editing (including composition and undo inside the textarea)
    // stays native. No listener on the host page.
    e.stopPropagation();
    if (e.target === this.editor || e.isComposing || e.altKey || e.defaultPrevented) return;
    const key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (key === 'z' || key === 'y') {
        e.preventDefault();
        this.history(key === 'y' || e.shiftKey);
      }
      return;
    }
    if (e.target !== this.stage || !this.drawing || this.pending) return;
    if (e.key === 'Escape') {
      if (this.drag) this.release();
      else this.run(() => this.port.select([]));
      return;
    }
    const delta = arrows.get(e.key);
    if (!delta || this.policy.readOnly || !this.selection.length) return;
    e.preventDefault();
    const by = e.shiftKey ? 10 : 1;
    this.shift((delta[0] as number) * by, (delta[1] as number) * by, this.revision());
  }
  private world(e: PointerEvent) {
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(this.stage.getScreenCTM()?.inverse());
  }
  private press(e: PointerEvent) {
    if (!this.drawing || this.pending || e.button !== 0 || !e.isPrimary) return;
    this.stage.focus({ preventScroll: true });
    const start = this.world(e);
    const { scene } = this.drawing;
    const id = hitTest(scene.layout, start, {
      includeLocked: true,
      contains: vectorContains(scene.document),
    })?.key;
    this.run(() => {
      this.port.select(id ? (e.shiftKey ? toggleSelected(this.selection, id) : [id]) : []);
      if (!id || e.shiftKey || this.policy.readOnly) return;
      this.stage.setPointerCapture(e.pointerId);
      this.drag = { id: e.pointerId, start, revision: this.revision() };
    });
  }
  private release() {
    const drag = this.drag;
    this.drag = undefined;
    this.marks.removeAttribute('transform');
    if (drag && this.stage.hasPointerCapture(drag.id)) this.stage.releasePointerCapture(drag.id);
  }
  private move(e: PointerEvent, end: boolean) {
    const drag = this.drag;
    if (!drag || drag.id !== e.pointerId) return;
    const point = this.world(e);
    const dx = Math.round(point.x - drag.start.x);
    const dy = Math.round(point.y - drag.start.y);
    if (!end) {
      this.marks.setAttribute('transform', `translate(${dx} ${dy})`);
      return;
    }
    this.release();
    if (dx || dy) this.shift(dx, dy, drag.revision);
  }
  private shift(x: number, y: number, revision: string) {
    const drawing = this.drawing;
    if (!drawing) return;
    this.run(() => {
      const { scene, fonts } = drawing;
      if (this.selection.some((id) => scene.layout.nodes.get(id)?.inFlow))
        throw new CanvasError('INVALID_COMMAND', 'Move a free layer outside auto layout.');
      const moves = this.selection.map((id) => [id, { x, y }] as const);
      const batch = moveCommands(
        scene.document,
        scene.layout,
        moves,
        createTextMeasurer(scene.document, fonts),
      );
      if (!batch.ok) throw new CanvasError('LOCKED', 'This layer cannot move.');
      return this.port.apply(batch.commands, revision);
    });
  }
  render(drawing: Drawing, state: CanvasState) {
    this.release();
    const { scene } = drawing;
    const ids = state.selection;
    if (this.drawing !== drawing) {
      this.drawing?.image.removeAttribute('src');
      this.drawing = drawing;
      this.title.textContent = scene.document.name || scene.document.id;
      this.picture.replaceChildren(drawing.image);
      this.stage.setAttribute('viewBox', drawing.viewBox);
      const choices = this.owner.createDocumentFragment();
      const choice = (id: string, label: string) => {
        const option = this.owner.createElement('option');
        option.value = id;
        option.textContent = label;
        choices.append(option);
      };
      choice('', 'Choose a layer');
      for (const item of scene.items.values()) {
        if (Object.hasOwn(scene.document.nodes, item.key))
          choice(item.key, item.node.name || item.key);
      }
      this.layer.replaceChildren(choices);
    }
    this.selection = ids;
    this.layer.value = ids.length === 1 ? (ids[0] as string) : '';
    this.marks.replaceChildren();
    for (const id of ids) {
      const shown = scene.layout.nodes.get(id);
      if (!shown || shown.hidden) continue;
      const rect = this.owner.createElementNS(SVG, 'rect');
      for (const [key, value] of Object.entries(shown.bounds))
        rect.setAttribute(key, String(value));
      rect.setAttribute('vector-effect', 'non-scaling-stroke');
      this.marks.append(rect);
    }
    const item = ids.length === 1 ? scene.items.get(ids[0] as string) : undefined;
    const text = item?.node.type === 'text' ? (item.node as TextNode) : undefined;
    const editable =
      text && !text.runs?.length && !state.readOnly && !item?.shown.locks.has('content');
    this.editor.value = editable ? text.text : '';
    // Browsers normalize CRLF in a textarea. Selection alone must not dirty the design.
    this.original = this.editor.value;
    if (this.editor.parentElement) this.editor.parentElement.hidden = !editable;
    const dimensions = item
      ? `${Math.round(item.shown.width)} × ${Math.round(item.shown.height)}`
      : `${ids.length} selected`;
    this.message.textContent = state.warnings.length
      ? `${state.warnings.length} warnings`
      : dimensions;
    this.message.title = state.warnings.join('\n');
    this.message.dataset.error = 'false';
    this.controls();
  }
}
