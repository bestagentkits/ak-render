/** The frame around the canvas: toolbar, panels, notices and the status line. */
import { toWorld } from '../model/view.js';
import { addFrame, addLayer, FRAME_PRESETS, type Kind, setTool, setWorkspace } from './actions.js';
import type { App } from './app.js';
import { CloudPanel } from './cloud.js';
import { type MenuItem, menu, type ToolOptions, tool } from './controls.js';
import { button, h, morph } from './dom.js';
import { type Problem, plain } from './errors.js';
import type { Files, Leave } from './files.js';
import { guideFrame } from './gestures.js';
import { currentLanguage, type Language, type MessageKey, setLanguage, t } from './i18n.js';
import { type IconName, icon } from './icons.js';
import { Inspector, section } from './inspector.js';
import { Layers } from './layers.js';
import { panelFocus } from './panel-focus.js';
import { features } from './registry.js';
import type { Stage } from './stage.js';

const STATES = {
  saved: 'saved',
  unsaved: 'unsaved',
  saving: 'saving',
  failed: 'saveFailed',
  conflict: 'conflict',
} as const;

const HELD = { open: 'pathHeldOpen', new: 'pathHeldNew', reload: 'pathHeldReload' } as const;

/** Whether the main pointer is a finger. */
const coarse = (): boolean => matchMedia('(pointer: coarse)').matches;

export class Shell {
  readonly element = h('div', { class: 'shell' });
  private readonly cloud: CloudPanel;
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
  private readonly held: ReadonlyArray<ReturnType<typeof panelFocus>>;
  /** What the feature holding a mode on the canvas says and offers there. */
  private readonly bar = h('div', { class: 'mode-bar', role: 'group', hidden: true });
  private message = '';
  /** The mode hint last said aloud. */
  private hinted = '';
  private messageTimer = 0;
  private noticed = '';
  /** Says the save state and the selection once, however often the page redraws. */
  private readonly spoken = h('p', { class: 'sr', role: 'status' });
  /** What a finished move, undo or redo did. */
  private readonly done = h('p', { class: 'sr', role: 'status', 'data-live': 'done' });
  private readonly keys = h('p', { class: 'sr', id: 'canvas-keys' });
  /** What a folder or a design with nothing in it offers. */
  private readonly start = h('div', { class: 'start' });
  private readonly noLayers = h('p', { class: 'empty' });
  private readonly extras = {
    left: h('div', { class: 'extra' }),
    right: h('div', { class: 'extra' }),
  };
  private lastFocus: HTMLElement | null = null;

  constructor(
    private readonly app: App,
    private readonly stage: Stage,
    private readonly files: Files,
  ) {
    this.cloud = new CloudPanel(app, files);
    // Ahead of the inspector, which redraws on the same news.
    this.right = h('aside', { class: 'panel right', 'aria-label': t('properties') });
    this.left = h('aside', { class: 'panel left', 'aria-label': t('layers') });
    this.held = [panelFocus(this.left), panelFocus(this.right)];
    app.on((change) => {
      if (change !== 'view') for (const panel of this.held) panel.note();
    });
    this.layers = new Layers(app, stage);
    this.inspector = new Inspector(app);
    this.element.append(
      this.toolbar,
      this.left,
      h(
        'main',
        { class: 'canvas' },
        stage.element,
        // The card stands above what is said, so neither covers the other.
        h(
          'div',
          { class: 'over' },
          this.start,
          // One column, so what is said stands above the bar however tall it is.
          h('div', { class: 'foot' }, this.bar, this.notices),
        ),
        this.keys,
      ),
      this.right,
      this.status,
      this.spoken,
      this.done,
      this.dialog,
      this.losing,
    );
    stage.element.setAttribute('aria-describedby', 'canvas-keys');
    // A view fitted while the bar stands keeps what it shows above it.
    stage.covered = () => (this.bar.hidden ? 0 : this.bar.offsetHeight + 8);
    this.element.addEventListener('focusin', (event) => {
      this.lastFocus = event.target as HTMLElement;
    });
    // From anywhere: a menu, a dialog or a gesture that is open takes the key first.
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !this.element.dataset.drawer) return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      this.drawer('');
    });
    files.ask = { leave: () => this.askLeave(), saveAs: () => this.askName('saveAs') };
    app.onMessage((text) => this.say(text));
    app.announce = (text) => {
      // Emptied first, so the same words are said again.
      this.done.textContent = '';
      setTimeout(() => {
        this.done.textContent = text;
      }, 30);
    };
    app.on((change) => this.update(change));
    this.build();
  }

  private say(text: string): void {
    this.message = text;
    clearTimeout(this.messageTimer);
    if (text)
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
    this.keys.textContent = (coarse() ? `${t('helpTouch')} ` : '') + t('helpText');
    this.noLayers.textContent = t('noLayers');
    const head = (title: MessageKey) =>
      h(
        'div',
        { class: 'panel-head' },
        h('h2', {}, t(title)),
        h(
          'button',
          {
            type: 'button',
            class: 'icon drawer-only',
            'aria-label': t('close'),
            onclick: () => this.drawer(''),
          },
          icon('close'),
        ),
      );
    this.left.replaceChildren(head('layers'), this.noLayers, this.layers.element, this.extras.left);
    this.right.replaceChildren(
      head('properties'),
      this.inspector.element,
      this.extras.right,
      this.guides,
    );
    this.shown = '';
    this.noticed = '';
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
      files.remote,
      app.readOnly,
      files.truncated,
      files.state,
      app.tool,
      app.workspace,
      app.snapping,
      currentLanguage(),
      app.file !== '' && app.session.undoStack.length > 0,
      app.file !== '' && app.session.redoStack.length > 0,
      app.draft?.open() === true,
      features().flatMap((feature) =>
        (feature.tools ?? []).map((own) => [
          own.pressed?.(app),
          own.disabled?.(app),
          own.hidden?.(app),
        ]),
      ),
    ]);
    if (state !== this.shown) {
      this.shown = state;
      this.paintToolbar();
    }
    const zoom = this.toolbar.querySelector('.zoom');
    if (zoom) zoom.textContent = `${Math.round(app.view.zoom * 100)}%`;
    if (change !== 'view') {
      this.paintNotices();
      this.paintStart();
      this.paintPanels();
      this.paintGuides();
      this.paintBar();
      for (const panel of this.held) panel.restore();
      this.keepFocus();
    }
  }

  private paintBar(): void {
    const { app, stage } = this;
    const bar = app.file
      ? features()
          .map((feature) => feature.bar?.(app))
          .find((own) => own !== undefined)
      : undefined;
    // A mode just started: on a narrow window nothing may stand over its handles.
    if (bar && this.bar.hidden && this.element.dataset.drawer) {
      this.drawer('');
      stage.element.focus({ preventScroll: true });
    }
    this.bar.hidden = !bar;
    this.bar.setAttribute('aria-label', t('modeBar'));
    morph(this.bar, bar ? [h('p', {}, bar.hint), ...bar.actions] : []);
    // The bar is redrawn often; its hint is said when it is new.
    if (bar && bar.hint !== this.hinted) app.announce(bar.hint);
    this.hinted = bar?.hint ?? '';
  }

  /** A redraw that took the focused control away leaves focus somewhere useful. */
  private keepFocus(): void {
    const had = this.lastFocus;
    if (!had || had.isConnected || document.querySelector('dialog[open]')) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    this.lastFocus = null;
    if (had.getAttribute('role') === 'treeitem')
      this.layers.element.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    if (document.activeElement === document.body) this.stage.element.focus();
  }

  private drawer(side: '' | 'left' | 'right'): void {
    const was = this.element.dataset.drawer;
    this.element.dataset.drawer = side;
    for (const [name, which] of [
      ['showLayers', 'left'],
      ['showProperties', 'right'],
    ] as const) {
      const toggle = this.toolbar.querySelector<HTMLElement>(`[data-action=${name}]`);
      toggle?.setAttribute('aria-expanded', String(side === which));
      if (!side && was === which) toggle?.focus();
    }
    if (side)
      (side === 'left' ? this.left : this.right).querySelector<HTMLElement>('button')?.focus();
  }

  private command(
    key: MessageKey,
    name: IconName,
    run: () => void,
    more: Partial<ToolOptions> = {},
  ): HTMLElement {
    return tool({ action: key, label: t(key), icon: name, run, ...more });
  }

  private addItems(): Array<MenuItem | 'rule'> {
    const { app, stage } = this;
    // The drawing tools offer the shapes where they are shown, so each is listed once.
    const layers = (
      [
        ['rectangle', 'rectangle', 'rectangle'],
        ['ellipse', 'ellipse', 'ellipse'],
        ['text', 'textLayer', 'text'],
      ] as const
    ).filter(([kind]) => app.workspace !== 'graphics' || kind === 'text');
    return [
      ...FRAME_PRESETS[app.workspace].map(
        ([key, width, height]): MenuItem => ({
          value: key,
          label: t(key),
          icon: 'artboard',
          run: () => addFrame(app, stage, t(key), width, height),
        }),
      ),
      'rule',
      ...features().flatMap((feature) =>
        (feature.adds ?? []).map(
          (own): MenuItem => ({
            value: own.id,
            label: t(own.label),
            icon: own.icon as IconName,
            run: () => own.run(app),
          }),
        ),
      ),
      ...layers.map(
        ([kind, key, name]): MenuItem => ({
          value: kind,
          label: t(key),
          icon: name,
          run: () => addLayer(app, stage, kind as Kind),
        }),
      ),
      // The drawing tools, which a narrow toolbar has no room for.
      ...features().flatMap((feature) =>
        (feature.tools ?? [])
          .filter((own) => own.id.startsWith('shape-') && !own.hidden?.(app))
          .map(
            (own): MenuItem => ({
              value: own.id,
              label: t(own.label),
              icon: own.icon as IconName,
              run: () => own.run(app, stage),
            }),
          ),
      ),
    ];
  }

  private fileMenu(): HTMLElement {
    const { app, files } = this;
    return menu({
      action: 'file',
      label: t('file'),
      icon: 'file',
      value: app.file || undefined,
      caption: app.file.replace(/\.akdesign$/u, ''),
      items: [
        {
          value: 'newFile',
          label: t('newDesignMenu'),
          icon: 'newFile',
          run: () => void this.newFile(),
        },
        {
          value: 'saveAs',
          label: t('saveAs'),
          icon: 'save',
          disabled: !app.file,
          run: () => void this.askName('saveAs'),
        },
        ...(files.list.length ? ['rule' as const] : []),
        ...files.list.map(
          (file): MenuItem => ({
            value: file,
            label: file,
            checked: file === app.file,
            run: () => {
              if (file !== app.file) this.openListed(file);
            },
          }),
        ),
        ...(files.truncated ? [{ note: t('truncated') }] : []),
      ],
    });
  }

  private openListed(file: string): void {
    void this.files.open(file).then((opened) => {
      if (opened) this.stage.fitAll();
      this.shown = '';
      this.update('ui');
    });
  }

  private paintToolbar(): void {
    const { app, stage } = this;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.action;
    const none = !app.file;
    const open = this.element.dataset.drawer;
    const group = (name: string, ...children: HTMLElement[]) =>
      h('div', { class: `group ${name}` }, ...children);
    const choice = (value: string, label: string, on: boolean, run: () => void): MenuItem => ({
      value,
      label,
      checked: on,
      run,
    });
    const drawerToggle = (key: 'showLayers' | 'showProperties', side: 'left' | 'right') =>
      this.command(
        key,
        side === 'left' ? 'layers' : 'properties',
        () => this.drawer(this.element.dataset.drawer === side ? '' : side),
        { extra: { class: 'icon drawer-only', 'aria-expanded': String(open === side) } },
      );
    this.toolbar.replaceChildren(
      group(
        'files',
        drawerToggle('showLayers', 'left'),
        h('h1', { class: 'brand' }, t('appName')),
        this.files.remote ? this.cloud.control() : this.fileMenu(),
        this.command('save', 'save', () => void this.files.save(), {
          shortcut: 'Ctrl+S',
          caption: t('save'),
          disabled: none || app.readOnly,
          extra: { class: 'icon primary' },
        }),
      ),
      group(
        'edit',
        this.command('select', 'select', () => setTool(app, stage, 'select'), {
          shortcut: 'V',
          pressed: app.tool === 'select',
          disabled: none,
        }),
        this.command('hand', 'hand', () => setTool(app, stage, 'hand'), {
          shortcut: 'H',
          pressed: app.tool === 'hand',
          disabled: none,
        }),
        menu({
          action: 'add',
          label: t('add'),
          icon: 'add',
          caption: t('add'),
          disabled: none,
          items: this.addItems(),
        }),
        ...features().flatMap((feature) =>
          (feature.tools ?? [])
            .filter((own) => !own.hidden?.(app))
            .map((own) =>
              tool({
                action: own.id,
                label: t(own.label),
                icon: own.icon,
                shortcut: own.shortcut,
                pressed: own.pressed?.(app),
                disabled: none || own.disabled?.(app),
                run: () => own.run(app, stage),
              }),
            ),
        ),
        this.command('undo', 'undo', () => app.undo(), {
          shortcut: 'Ctrl+Z',
          disabled: none || (!app.draft?.open() && app.session.undoStack.length === 0),
        }),
        this.command('redo', 'redo', () => app.redo(), {
          shortcut: 'Ctrl+Shift+Z',
          disabled: none || app.session.redoStack.length === 0,
        }),
        this.command(
          'snapping',
          'snap',
          () => {
            app.snapping = !app.snapping;
            app.emit('ui');
          },
          { pressed: app.snapping, disabled: none },
        ),
      ),
      group(
        'view',
        this.command('zoomOut', 'zoomOut', () => stage.zoom(1 / 1.25), {
          shortcut: '-',
          disabled: none,
        }),
        h('output', { class: 'zoom', 'aria-label': t('zoom') }),
        this.command('zoomIn', 'zoomIn', () => stage.zoom(1.25), { shortcut: '+', disabled: none }),
        this.command('zoomFit', 'zoomFit', () => stage.fitAll(), { shortcut: '0', disabled: none }),
        this.command('zoomSelection', 'zoomSelection', () => stage.fitSelection(), {
          disabled: none,
        }),
      ),
      group(
        'page',
        menu({
          action: 'workspace',
          label: t('workspace'),
          icon: 'workspace',
          caption: t(app.workspace),
          value: app.workspace,
          items: (['design', 'graphics'] as const).map((value) =>
            choice(value, t(value), app.workspace === value, () => setWorkspace(app, value)),
          ),
        }),
        menu({
          action: 'language',
          label: t('language'),
          icon: 'language',
          caption: currentLanguage().toUpperCase(),
          value: currentLanguage(),
          items: (
            [
              ['en', 'English'],
              ['vi', 'Tiếng Việt'],
            ] as const
          ).map(([value, name]) =>
            choice(value, name, currentLanguage() === value, () => this.setLanguage(value)),
          ),
        }),
        drawerToggle('showProperties', 'right'),
      ),
    );
    if (focused)
      this.toolbar.querySelector<HTMLElement>(`[data-action="${CSS.escape(focused)}"]`)?.focus();
  }

  private setLanguage(language: Language): void {
    setLanguage(language);
    try {
      localStorage.setItem('ak-canvas-language', language);
    } catch {
      // The choice then lasts as long as the page.
    }
    this.build();
    this.app.emit('ui');
    this.toolbar.querySelector<HTMLElement>('[data-action=language]')?.focus();
  }

  private paintStart(): void {
    const { app, files, stage } = this;
    let body: HTMLElement[] = [];
    const kind = files.trouble?.kind;
    if (app.file === '' && files.started && kind !== 'stopped' && kind !== 'unlisted')
      body = [
        h('p', {}, t(files.list.length ? 'noFileOpen' : 'noFiles')),
        button(t('newDesign'), () => void this.newFile(), {
          class: 'primary',
          'data-action': 'startNew',
          hidden: files.remote,
        }),
        h(
          'div',
          { class: 'presets' },
          ...files.list.map((file) =>
            button(file, () => this.openListed(file), { 'data-open': file }),
          ),
        ),
      ];
    else if (app.file !== '' && app.document.children.length === 0)
      body = [
        h('p', {}, t('emptyDesignHint')),
        h('h2', {}, t('addArtboard')),
        h(
          'div',
          { class: 'presets' },
          ...FRAME_PRESETS[app.workspace].map(([key, width, height]) =>
            button(t(key), () => addFrame(app, stage, t(key), width, height), {
              'data-preset': key,
              'aria-label': `${t('addArtboard')}: ${t(key)}`,
            }),
          ),
        ),
      ];
    this.start.hidden = body.length === 0;
    morph(this.start, body.length ? [h('div', { class: 'card' }, ...body)] : []);
    this.noLayers.hidden = app.file === '' || app.document.children.length > 0;
  }

  private paintPanels(): void {
    const out: Record<'left' | 'right', HTMLElement[]> = { left: [], right: [] };
    for (const feature of features()) {
      const panel = feature.panel?.(this.app);
      if (panel) out[panel.side].push(section(panel.title, panel.body));
    }
    for (const side of ['left', 'right'] as const) morph(this.extras[side], out[side]);
  }

  private async newFile(): Promise<void> {
    // A file still waiting for this design does not follow into another.
    this.app.stopWaiting();
    if (await this.files.leave('new')) await this.askName('newFile');
  }

  /** Unsaved work that no draft holds: say what becomes of it. */
  private askLeave(): Promise<Leave> {
    const dialog = this.losing;
    const choice = (value: Leave, label: MessageKey, attrs = {}) =>
      button(t(label), () => dialog.close(value), attrs);
    dialog.setAttribute('aria-labelledby', 'ak-leave-title');
    dialog.replaceChildren(
      h('h2', { id: 'ak-leave-title' }, t('leaveTitle')),
      h('p', {}, t('leaveWarning')),
      h(
        'div',
        { class: 'buttons' },
        choice('cancel', 'cancel', { autofocus: true }),
        choice('discard', 'discard'),
        !this.files.remote && choice('saveAs', 'saveAs'),
        choice('save', 'save', { class: 'primary' }),
      ),
    );
    dialog.returnValue = '';
    dialog.showModal();
    const stop = this.closeOnArrival(dialog, () => dialog.open);
    return new Promise((resolve) => {
      dialog.addEventListener(
        'close',
        () => {
          stop();
          resolve((dialog.returnValue || 'cancel') as Leave);
        },
        { once: true },
      );
    });
  }

  /**
   * A question is about the design it was asked over. When another arrives it
   * is closed, and says that it did nothing.
   */
  private closeOnArrival(dialog: HTMLDialogElement, asking: () => boolean): () => void {
    return this.files.onArrival((reloaded) => {
      if (!asking()) return;
      dialog.close('cancel');
      this.app.message(t(reloaded ? 'askedReloaded' : 'askedElsewhere'));
    });
  }

  /**
   * Ask for a file name; the dialog stays until it worked or was cancelled.
   * Resolves once it closes, true when the file was written.
   */
  askName(kind: 'newFile' | 'saveAs'): Promise<boolean> {
    this.app.stopWaiting();
    const opener = document.activeElement as HTMLElement | null;
    const action = opener?.dataset.action;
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
      h('h2', { id: 'ak-name-title' }, t(`${kind}Title`)),
      h('label', { class: 'field' }, h('span', {}, t('newFileName')), input),
      problem,
      h(
        'div',
        { class: 'buttons' },
        button(t('cancel'), () => this.dialog.close()),
        h('button', { type: 'submit', class: 'primary' }, t(kind === 'saveAs' ? 'save' : 'create')),
      ),
    );
    const wait = h('p', { class: 'note', role: 'status' });
    problem.after(wait);
    // Closed, or closed and asked anew: this question is over.
    const over = () => !(this.dialog.open && form.isConnected);
    const asking = {
      withdrawn: over,
      waiting: () => {
        wait.textContent = t('askedWaiting');
      },
    };
    let written = false;
    let sending = false;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = input.value.trim();
      // One attempt at a time: a second press would ask for the same file again.
      if (!name || sending) return;
      sending = true;
      // Only what this attempt ran into is said.
      const before = this.files.problem;
      problem.replaceChildren();
      const done =
        kind === 'saveAs' ? this.files.saveAs(name, asking) : this.files.create(name, asking);
      void done.then((ok) => {
        sending = false;
        wait.textContent = '';
        if (!ok) {
          if (kind === 'saveAs' && this.app.draft?.open())
            problem.replaceChildren(
              h('span', {}, t('pathHeldSaveAs')),
              button(t('giveUpPath'), () => {
                this.app.draft?.discard();
                // The button goes with the message; its focus must not.
                input.focus();
                problem.replaceChildren();
              }),
            );
          else if (this.files.problem && this.files.problem !== before)
            problem.replaceChildren(...this.explain(this.files.problem));
          return;
        }
        written = true;
        if (form.isConnected) this.dialog.close();
        if (kind === 'newFile') this.stage.fitAll();
      });
    });
    this.dialog.setAttribute('aria-labelledby', 'ak-name-title');
    this.dialog.replaceChildren(form);
    this.dialog.showModal();
    input.select();
    // A new design takes nothing from the one open, so it waits for a read instead.
    const stop = kind === 'saveAs' ? this.closeOnArrival(this.dialog, () => !over()) : undefined;
    return new Promise((resolve) => {
      this.dialog.addEventListener(
        'close',
        () => {
          stop?.();
          // Back to where it was opened from, which a redraw may have replaced.
          const back = opener?.isConnected
            ? opener
            : this.element.querySelector<HTMLElement>(`[data-action="${action ?? 'file'}"]`);
          (back ?? this.stage.element).focus();
          resolve(written);
        },
        { once: true },
      );
    });
  }

  /** The plain account, with the technical one folded away. */
  private explain(problem: Problem): HTMLElement[] {
    return [
      h('span', {}, plain(problem)),
      h(
        'details',
        {},
        h('summary', {}, t('details')),
        h('code', {}, [problem.code, problem.detail].filter(Boolean).join(': ')),
      ),
    ];
  }

  /** `about` names what the notice is for, whatever its wording is at the time. */
  private notice(
    about: string,
    tone: string,
    text: string,
    ...actions: HTMLElement[]
  ): HTMLElement {
    return h(
      'div',
      { class: `notice ${tone}`, 'data-about': about },
      h('span', {}, text),
      ...actions,
    );
  }

  /** Try again when the Studio could not be reached, and fit what that opened. */
  private retryButton(): HTMLButtonElement {
    return button(t('retry'), () => {
      void this.files.retry().then((opened) => {
        if (opened) this.stage.fitAll();
      });
    });
  }

  /** The state in a few words; a notice carries the explanation. */
  private brief(state: keyof typeof STATES): MessageKey {
    if (state === 'conflict') return this.files.remote ? 'cloudChanged' : 'conflictShort';
    return state === 'failed' ? 'failedShort' : STATES[state];
  }

  /** Show these notices, keeping focus on the control that stands for the one it was on. */
  private replaceNotices(out: HTMLElement[]): void {
    const on = document.activeElement;
    const held = on instanceof HTMLElement && this.notices.contains(on) ? on : undefined;
    // Someone reading the refused files is left where they were.
    const read = this.notices.querySelector('.list')?.scrollTop ?? 0;
    this.notices.replaceChildren(...out);
    const list = this.notices.querySelector('.list');
    if (list) list.scrollTop = read;
    if (!held) return;
    // A control is told apart by what its notice is for and by its own name.
    const role = (node: HTMLElement) =>
      `${node.closest<HTMLElement>('.notice')?.dataset.about}|${node.getAttribute('aria-label') ?? node.textContent}`;
    const was = role(held);
    const same = [
      ...this.notices.querySelectorAll<HTMLElement>('button, summary, [tabindex]'),
    ].find((node) => role(node) === was);
    (same ?? this.stage.element).focus();
  }

  private paintNotices(): void {
    const { files, app } = this;
    const out: HTMLElement[] = [];
    const trouble = files.trouble;
    // With nothing open, whatever failed stands in one place: focus on its
    // Retry goes to the next one, whatever kind that is.
    const about = (own: string) => (app.file === '' ? 'away' : own);
    if (trouble?.kind === 'stopped') {
      const drafts = !files.draftsUnavailable;
      const command = files.restart;
      const text = command
        ? t(drafts ? 'stopped' : 'stoppedNoDrafts')
        : t(drafts ? 'stoppedNoCommand' : 'stoppedNoDraftsNoCommand');
      out.push(
        h(
          'div',
          { class: 'notice bad', 'data-about': about('stopped') },
          h(
            'span',
            {},
            text,
            ...(command ? [' ', h('code', {}, command)] : []),
            // Outside the code, so copying the command leaves it behind.
            files.restartShell === 'powershell' ? ' (PowerShell)' : '',
          ),
          this.retryButton(),
        ),
      );
    } else if (trouble?.kind === 'unlisted')
      out.push(
        this.notice(
          about('unlisted'),
          'bad',
          t('cannotList'),
          ...this.explain(trouble.problem).slice(1),
          this.retryButton(),
        ),
      );
    else if (files.state === 'failed')
      out.push(
        this.notice(
          'failed',
          'bad',
          t('saveFailed'),
          ...(files.problem ? this.explain(files.problem) : []),
          button(t('retry'), () => void files.save()),
          files.remote
            ? button(t('cloudCopy'), () => this.cloud.copy())
            : button(t('saveAs'), () => void this.askName('saveAs')),
        ),
      );
    else if (files.state === 'conflict')
      out.push(
        this.notice(
          'conflict',
          'bad',
          t(
            files.remote
              ? 'cloudConflict'
              : files.draftsUnavailable
                ? 'conflictNoDraft'
                : 'conflict',
          ),
          files.remote
            ? button(t('cloudCopy'), () => this.cloud.copy())
            : button(t('saveAs'), () => void this.askName('saveAs')),
          files.remote
            ? button(t('cloudReload'), () => void this.cloud.reload())
            : button(t('reload'), () => void files.reload()),
        ),
      );
    if (!app.draft?.open()) files.held = undefined;
    if (files.held)
      out.push(
        this.notice(
          'held',
          'bad',
          t(HELD[files.held]),
          button(t('giveUpPath'), () => app.draft?.discard()),
        ),
      );
    if (trouble?.kind === 'unopened')
      out.push(
        this.notice(
          about('open'),
          'bad',
          t('cannotOpen', { file: trouble.problem.file }),
          ...this.explain(trouble.problem),
          // With nothing open, closing this would leave no way to try again.
          app.file === ''
            ? this.retryButton()
            : button(t('close'), () => {
                files.dismissOpenFailure();
                app.emit('selection');
              }),
        ),
      );
    const draft = files.offered;
    if (draft && !app.readOnly) {
      const time = new Date(draft.savedAt).toLocaleString(currentLanguage());
      const from = files.offeredFrom;
      const text =
        files.draftProblem === 'locked'
          ? t('cloudDraftLocked')
          : files.draftProblem === 'offline'
            ? t('cloudDraftOffline')
            : files.draftProblem === 'unavailable'
              ? t('draftUnavailable')
              : from === undefined
                ? `${t('draftFound', { time })}${files.offeredStale ? ` ${t(files.remote ? 'cloudDraftStale' : 'draftStale')}` : ''}`
                : t('draftOfCopy', { file: from, time });
      out.push(
        this.notice(
          'draft',
          'warn',
          text,
          button(t(from === undefined ? 'restore' : 'copyHere'), () =>
            files.remote ? this.cloud.recover('restore') : files.restore(),
          ),
          ...(files.cloud?.canExport
            ? [button(t('cloudDraftDownload'), () => void this.cloud.recover('download'))]
            : []),
          button(t(from === undefined ? 'discard' : 'notHere'), () =>
            files.remote ? this.cloud.recover('discard') : files.discard(),
          ),
        ),
      );
    }
    if (files.draftsUnavailable) out.push(this.notice('noDrafts', 'warn', t('noDrafts')));
    if (files.slow) out.push(this.notice('working', 'info', t('working')));
    if (app.slowWait)
      out.push(
        this.notice(
          'waiting',
          'info',
          t('askedWaiting'),
          button(t('cancel'), () => app.stopWaiting()),
        ),
      );
    if (files.truncated) out.push(this.notice('truncated', 'info', t('truncated')));
    if (this.message) out.push(this.notice('message', 'warn', this.message));
    if (app.refused)
      out.push(
        // The list scrolls by itself, so that Close stays in reach.
        h(
          'div',
          { class: 'notice warn refused', 'data-about': 'refused' },
          h(
            'div',
            { class: 'list', role: 'region', tabindex: '0', 'aria-label': t('refusedFiles') },
            app.refused,
          ),
          button(t('close'), () => {
            app.refused = '';
            app.emit('ui');
          }),
        ),
      );
    // Replaced only when something in it changed, so nothing is read out again.
    const said = out.map((node) => node.outerHTML).join('');
    if (said !== this.noticed) {
      this.noticed = said;
      this.replaceNotices(out);
    }
    const names = app.selection.map((id) => app.node(id)?.name || id).join(', ');
    // A path still open is work that is not in the file.
    const kept = files.state === 'saved' && app.draft?.open() ? 'unsaved' : files.state;
    const state = app.file ? t(this.brief(kept)) : '';
    this.status.replaceChildren(
      h('span', { class: `state ${kept}` }, state),
      h('span', { class: 'chosen' }, names),
    );
    const spoken = [state, names].filter(Boolean).join('. ');
    if (this.spoken.textContent !== spoken) this.spoken.textContent = spoken;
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
      h(
        'details',
        {},
        h('summary', {}, t(coarse() ? 'helpByTouch' : 'help')),
        coarse() ? h('p', { class: 'note' }, t('helpTouch')) : null,
        h('p', { class: 'note' }, t('helpText')),
        ...features().flatMap((feature) =>
          feature.help ? [h('p', { class: 'note' }, t(feature.help))] : [],
        ),
      ),
    );
  }
}
