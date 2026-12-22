/** The frame around the canvas: toolbar, panels, notices and the status line. */
import { toWorld } from '../model/view.js';
import { addFrame, addLayer, FRAME_PRESETS, type Kind } from './actions.js';
import type { App, Workspace } from './app.js';
import { button, h } from './dom.js';
import type { Files, Leave } from './files.js';
import { guideFrame } from './gestures.js';
import { currentLanguage, type Language, type MessageKey, setLanguage, t } from './i18n.js';
import { Inspector, section } from './inspector.js';
import { Layers } from './layers.js';
import type { Stage } from './stage.js';

const STATES = {
  saved: 'saved',
  unsaved: 'unsaved',
  saving: 'saving',
  failed: 'saveFailed',
  conflict: 'conflict',
} as const;

export class Shell {
  readonly element = h('div', { class: 'shell' });
  private readonly toolbar = h('header', { class: 'toolbar' });
  private readonly notices = h('div', { class: 'notices', role: 'status', 'aria-live': 'polite' });
  private readonly status = h('footer', { class: 'status' });
  private readonly left: HTMLElement;
  private readonly right: HTMLElement;
  private readonly guides = h('div', { class: 'guides' });
  private layers: Layers;
  private inspector: Inspector;
  private dialog: HTMLDialogElement = h('dialog', { class: 'ask' });
  private readonly losing: HTMLDialogElement = h('dialog', { class: 'lose' });
  private shown = '';
  private message = '';
  private messageTimer = 0;

  constructor(
    private readonly app: App,
    private readonly stage: Stage,
    private readonly files: Files,
  ) {
    this.layers = new Layers(app, stage);
    this.inspector = new Inspector(app);
    this.left = h('aside', { class: 'panel left', 'aria-label': t('layers') });
    this.right = h('aside', { class: 'panel right', 'aria-label': t('properties') });
    this.element.append(
      this.toolbar,
      this.left,
      h('main', { class: 'canvas' }, stage.element, this.notices),
      this.right,
      this.status,
      this.dialog,
      this.losing,
    );
    files.ask = { leave: () => this.askLeave(), saveAs: () => this.askName('saveAs') };
    app.onMessage((text) => this.say(text));
    app.on((change) => this.update(change));
    this.build();
  }

  private say(text: string): void {
    this.message = text;
    clearTimeout(this.messageTimer);
    this.messageTimer = window.setTimeout(() => {
      this.message = '';
      this.paintNotices();
    }, 5000);
    this.paintNotices();
  }

  /** Everything whose text depends on the language. */
  private build(): void {
    this.left.setAttribute('aria-label', t('layers'));
    this.right.setAttribute('aria-label', t('properties'));
    this.stage.element.setAttribute('aria-label', t('canvas'));
    this.layers.element.setAttribute('aria-label', t('layers'));
    this.left.replaceChildren(h('h2', {}, t('layers')), this.layers.element);
    this.right.replaceChildren(h('h2', {}, t('properties')), this.inspector.element, this.guides);
    this.shown = '';
    this.layers.render();
    this.inspector.render();
    this.update('ui');
  }

  private update(change: string): void {
    // The toolbar is rebuilt only when something it shows changed, to keep focus.
    const { app, files } = this;
    const state = JSON.stringify([
      app.file,
      files.list,
      files.state,
      app.tool,
      app.workspace,
      app.snapping,
      currentLanguage(),
      app.file !== '' && app.session.undoStack.length > 0,
      app.file !== '' && app.session.redoStack.length > 0,
    ]);
    if (state !== this.shown) {
      this.shown = state;
      this.paintToolbar();
    }
    const zoom = this.toolbar.querySelector('.zoom');
    if (zoom) zoom.textContent = `${Math.round(app.view.zoom * 100)}%`;
    if (change !== 'view') {
      this.paintNotices();
      this.paintGuides();
    }
  }

  private tool(key: MessageKey, icon: string, act: () => void, extra = {}): HTMLButtonElement {
    return button(icon, act, {
      class: 'icon',
      title: t(key),
      'aria-label': t(key),
      'data-action': key,
      ...extra,
    });
  }

  private choose(
    label: string,
    value: string,
    options: Array<[string, string]>,
    change: (value: string) => void,
    name: string,
  ): HTMLSelectElement {
    const select = h(
      'select',
      {
        'aria-label': label,
        title: label,
        'data-action': name,
        onchange: (event: Event) => change((event.target as HTMLSelectElement).value),
      },
      ...options.map(([key, text]) => h('option', { value: key }, text)),
    );
    select.value = value;
    return select;
  }

  private paintToolbar(): void {
    const { app, files, stage } = this;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.action;
    const presets = FRAME_PRESETS[app.workspace];
    const add = (value: string) => {
      const preset = presets.find(([key]) => key === value);
      if (preset) addFrame(app, stage, t(preset[0]), preset[1], preset[2]);
      else if (value) addLayer(app, stage, value as Kind);
      this.shown = '';
      this.update('ui');
    };
    const toggle = (side: 'left' | 'right') => {
      const open = this.element.dataset.drawer === side;
      this.element.dataset.drawer = open ? '' : side;
    };
    this.toolbar.replaceChildren(
      h(
        'div',
        { class: 'group' },
        this.tool('showLayers', '☰', () => toggle('left'), { class: 'icon drawer-only' }),
        h('h1', { class: 'brand' }, t('appName')),
        this.choose(
          t('file'),
          app.file,
          [
            ...(app.file ? [] : [['', '-'] as [string, string]]),
            ...files.list.map((f): [string, string] => [f, f]),
          ],
          (file) => {
            if (!file) return;
            void files.open(file).then((opened) => {
              if (opened) stage.fitAll();
              // The list goes back to the file that is in fact open.
              this.shown = '';
              this.update('ui');
            });
          },
          'file',
        ),
        button(t('newFile'), () => void this.newFile(), { 'data-action': 'newFile' }),
        button(t('save'), () => void files.save(), { 'data-action': 'save', class: 'primary' }),
        button(t('saveAs'), () => void this.askName('saveAs'), { 'data-action': 'saveAs' }),
      ),
      h(
        'div',
        { class: 'group' },
        this.tool('select', '⌖', () => this.setTool('select'), {
          'aria-pressed': String(app.tool === 'select'),
        }),
        this.tool('hand', '✋', () => this.setTool('hand'), {
          'aria-pressed': String(app.tool === 'hand'),
        }),
        this.choose(
          t('add'),
          '',
          [
            ['', t('add')],
            ...presets.map(([key]): [string, string] => [key, t(key)]),
            ['rectangle', t('rectangle')],
            ['ellipse', t('ellipse')],
            ['text', t('textLayer')],
          ],
          add,
          'add',
        ),
        this.tool('undo', '↶', () => app.undo(), {
          disabled: !app.file || app.session.undoStack.length === 0 || undefined,
        }),
        this.tool('redo', '↷', () => app.redo(), {
          disabled: !app.file || app.session.redoStack.length === 0 || undefined,
        }),
        button(
          t('snapping'),
          () => {
            app.snapping = !app.snapping;
            app.emit('ui');
          },
          { 'aria-pressed': String(app.snapping), 'data-action': 'snapping' },
        ),
      ),
      h(
        'div',
        { class: 'group' },
        this.tool('zoomOut', '−', () => stage.zoom(1 / 1.25)),
        h('output', { class: 'zoom', 'aria-label': t('zoom') }),
        this.tool('zoomIn', '+', () => stage.zoom(1.25)),
        this.tool('zoomFit', '⛶', () => stage.fitAll()),
        this.tool('zoomSelection', '◎', () => stage.fitSelection()),
      ),
      h(
        'div',
        { class: 'group' },
        this.choose(
          t('workspace'),
          app.workspace,
          [
            ['design', t('design')],
            ['graphics', t('graphics')],
          ],
          (value) => this.setWorkspace(value as Workspace),
          'workspace',
        ),
        this.choose(
          t('language'),
          currentLanguage(),
          [
            ['en', 'English'],
            ['vi', 'Tiếng Việt'],
          ],
          (value) => {
            setLanguage(value as Language);
            try {
              localStorage.setItem('ak-canvas-language', value);
            } catch {
              // The choice then lasts as long as the page.
            }
            this.build();
          },
          'language',
        ),
        this.tool('showProperties', '⚙', () => toggle('right'), { class: 'icon drawer-only' }),
      ),
    );
    if (focused)
      this.toolbar.querySelector<HTMLElement>(`[data-action="${CSS.escape(focused)}"]`)?.focus();
  }

  setTool(tool: 'select' | 'hand'): void {
    this.app.tool = tool;
    this.stage.element.classList.toggle('panning', tool === 'hand');
    this.app.emit('ui');
  }

  private setWorkspace(workspace: Workspace): void {
    this.app.workspace = workspace;
    try {
      localStorage.setItem('ak-canvas-workspace', workspace);
    } catch {
      // The choice then lasts as long as the page.
    }
    this.app.emit('ui');
  }

  private async newFile(): Promise<void> {
    if (await this.files.leave()) await this.askName('newFile');
  }

  /** Unsaved work that no draft holds: say what becomes of it. */
  private askLeave(): Promise<Leave> {
    const dialog = this.losing;
    const choice = (value: Leave, label: MessageKey, attrs = {}) =>
      button(t(label), () => dialog.close(value), attrs);
    dialog.replaceChildren(
      h('p', {}, t('leaveWarning')),
      h(
        'div',
        { class: 'buttons' },
        choice('cancel', 'cancel', { autofocus: true }),
        choice('discard', 'discard'),
        choice('saveAs', 'saveAs'),
        choice('save', 'save', { class: 'primary' }),
      ),
    );
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => resolve((dialog.returnValue || 'cancel') as Leave), {
        once: true,
      });
    });
  }

  /**
   * Ask for a file name; the dialog stays until it worked or was cancelled.
   * Resolves once it closes, true when the file was written.
   */
  askName(kind: 'newFile' | 'saveAs'): Promise<boolean> {
    const current = this.app.file.replace(/\.akdesign$/u, '');
    const input = h('input', {
      type: 'text',
      required: true,
      'aria-label': t('newFileName'),
      value: kind === 'saveAs' && current ? `${current}-copy` : '',
    });
    const problem = h('p', { class: 'note', role: 'alert' });
    const form = h(
      'form',
      { method: 'dialog' },
      h('label', { class: 'field' }, h('span', {}, t('newFileName')), input),
      problem,
      h(
        'div',
        { class: 'buttons' },
        button(t('cancel'), () => this.dialog.close()),
        h('button', { type: 'submit', class: 'primary' }, t(kind === 'saveAs' ? 'save' : 'create')),
      ),
    );
    let written = false;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      const done = kind === 'saveAs' ? this.files.saveAs(name) : this.files.create(name);
      void done.then((ok) => {
        if (!ok) {
          problem.textContent = this.files.problem;
          return;
        }
        written = true;
        this.dialog.close();
        if (kind === 'newFile') this.stage.fitAll();
      });
    });
    this.dialog.replaceChildren(form);
    this.dialog.showModal();
    input.select();
    return new Promise((resolve) => {
      this.dialog.addEventListener('close', () => resolve(written), { once: true });
    });
  }

  private notice(kind: string, text: string, ...actions: HTMLElement[]): HTMLElement {
    return h('div', { class: `notice ${kind}` }, h('span', {}, text), ...actions);
  }

  /** A conflict promises a draft only where one can be kept. */
  private stateKey(state: keyof typeof STATES): MessageKey {
    return state === 'conflict' && this.files.draftsUnavailable ? 'conflictNoDraft' : STATES[state];
  }

  private paintNotices(): void {
    const { files, app } = this;
    const out: HTMLElement[] = [];
    if (files.stopped) {
      const kept = files.draftsUnavailable ? 'stoppedNoDrafts' : 'stopped';
      out.push(
        h(
          'div',
          { class: 'notice bad' },
          h('span', {}, t(kept), ' ', h('code', {}, files.restart)),
          button(t('retry'), () => void files.save()),
        ),
      );
    } else if (files.state === 'failed')
      out.push(
        this.notice(
          'bad',
          `${t('saveFailed')} ${files.problem}`,
          button(t('retry'), () => void files.save()),
          button(t('saveAs'), () => void this.askName('saveAs')),
        ),
      );
    else if (files.state === 'conflict')
      out.push(
        this.notice(
          'bad',
          t(this.stateKey('conflict')),
          button(t('saveAs'), () => void this.askName('saveAs')),
          button(t('reload'), () => void files.reload()),
        ),
      );
    const failure = files.openFailure;
    if (failure)
      out.push(this.notice('bad', `${t('cannotOpen', { file: failure.file })} ${failure.detail}`));
    const draft = files.offered;
    if (draft) {
      const time = new Date(draft.savedAt).toLocaleString(currentLanguage());
      const from = files.offeredFrom;
      const text =
        from === undefined
          ? `${t('draftFound', { time })}${draft.current ? '' : ` ${t('draftStale')}`}`
          : t('draftOfCopy', { file: from, time });
      out.push(
        this.notice(
          'warn',
          text,
          button(t(from === undefined ? 'restore' : 'copyHere'), () => files.restore()),
          button(t(from === undefined ? 'discard' : 'notHere'), () => void files.discard()),
        ),
      );
    }
    if (files.draftsUnavailable) out.push(this.notice('warn', t('noDrafts')));
    if (app.file === '' && files.list.length === 0)
      out.push(
        this.notice(
          'info',
          t('noFiles'),
          button(t('newFile'), () => void this.newFile()),
        ),
      );
    if (this.message) out.push(this.notice('warn', this.message));
    this.notices.replaceChildren(...out);
    const names = app.selection.map((id) => app.node(id)?.name || id);
    this.status.replaceChildren(
      h('span', { class: `state ${files.state}` }, app.file ? t(this.stateKey(files.state)) : ''),
      h('span', { class: 'chosen' }, names.join(', ')),
    );
  }

  private paintGuides(): void {
    const { app, stage } = this;
    if (app.file === '') return;
    const frame = guideFrame(app);
    const origin = frame === '' ? undefined : app.layout.nodes.get(frame)?.bounds;
    const list = app.guides[frame] ?? { x: [], y: [] };
    const add = (axis: 'x' | 'y') => (event: Event) => {
      const input = event.target as HTMLInputElement;
      if (!Number.isFinite(input.valueAsNumber)) return;
      app.guides[frame] ??= { x: [], y: [] };
      app.guides[frame][axis].push(input.valueAsNumber);
      app.emit('ui');
    };
    const centre = toWorld(app.view, { x: stage.size.width / 2, y: stage.size.height / 2 });
    const world = origin ?? { x: 0, y: 0 };
    const field = (axis: 'x' | 'y', label: MessageKey) =>
      h(
        'label',
        { class: 'field' },
        h('span', {}, t(label)),
        h('input', {
          type: 'number',
          step: 'any',
          'data-field': label,
          placeholder: String(Math.round(centre[axis] - world[axis])),
          onchange: add(axis),
        }),
      );
    this.guides.replaceChildren(
      section(
        t('guides'),
        h('div', { class: 'grid' }, field('x', 'guideX'), field('y', 'guideY')),
        h(
          'div',
          { class: 'buttons' },
          ...(['x', 'y'] as const).flatMap((axis) =>
            list[axis].map((at, index) =>
              button(
                `${axis.toUpperCase()} ${at} ×`,
                () => {
                  list[axis].splice(index, 1);
                  app.emit('ui');
                },
                { 'aria-label': t('removeGuide', { at: `${axis.toUpperCase()} ${at}` }) },
              ),
            ),
          ),
        ),
        h('p', { class: 'note' }, t('guideNote')),
      ),
      h('details', {}, h('summary', {}, t('help')), h('p', { class: 'note' }, t('helpText'))),
    );
  }
}
