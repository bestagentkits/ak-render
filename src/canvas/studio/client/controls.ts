/** Toolbar controls: icon buttons with tooltips, and menu buttons. */
import { h } from './dom.js';
import { type IconName, icon } from './icons.js';

export interface ToolOptions {
  /** Stable name, kept across redraws so focus can return to it. */
  action: string;
  label: string;
  icon: IconName | (string & {});
  shortcut?: string | undefined;
  run(): void;
  pressed?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Shown beside the icon where there is room. */
  caption?: string | undefined;
  extra?: Record<string, string | undefined>;
}

let tips = 0;

/** A button named by its label, with a tooltip on hover and on keyboard focus. */
export function tool(options: ToolOptions): HTMLSpanElement {
  const { action, label, shortcut, pressed, disabled, caption } = options;
  tips += 1;
  const id = `ak-tip-${tips}`;
  const control: HTMLButtonElement = h(
    'button',
    {
      type: 'button',
      class: 'icon',
      'data-action': action,
      'aria-label': label,
      'aria-describedby': id,
      'aria-pressed': pressed === undefined ? undefined : String(pressed),
      'aria-keyshortcuts': shortcut?.replaceAll('Ctrl', 'Control'),
      disabled: disabled || undefined,
      // Acting on a button puts its tooltip away, off whatever it opened.
      onclick: () => {
        control.parentElement?.classList.add('hushed');
        options.run();
      },
      ...options.extra,
    },
    icon(options.icon),
    caption ? h('span', { class: 'caption', 'aria-hidden': 'true' }, caption) : null,
  );
  return tipped(control, id, shortcut ? `${label} (${shortcut})` : label);
}

function tipped(control: HTMLElement, id: string, text: string): HTMLSpanElement {
  const wrap = h(
    'span',
    { class: 'tool' },
    control,
    h('span', { class: 'tip', role: 'tooltip', id }, text),
  );
  // A tooltip can be put away without moving.
  wrap.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') wrap.classList.add('hushed');
  });
  wrap.addEventListener('pointerleave', () => wrap.classList.remove('hushed'));
  wrap.addEventListener('focusout', () => wrap.classList.remove('hushed'));
  return wrap;
}

export interface MenuItem {
  value: string;
  label: string;
  icon?: IconName | undefined;
  /** For a choice among several: whether this is the one in force. */
  checked?: boolean | undefined;
  disabled?: boolean | undefined;
  run(): void;
}

/**
 * A button that opens a menu. Arrows only move; an item acts on Enter or a
 * click, and Escape closes the menu with focus back on the button.
 */
export function menu(options: {
  action: string;
  label: string;
  icon: IconName;
  caption?: string | undefined;
  disabled?: boolean | undefined;
  value?: string | undefined;
  items: ReadonlyArray<MenuItem | 'rule' | { note: string }>;
}): HTMLSpanElement {
  tips += 1;
  const id = `ak-tip-${tips}`;
  const list = h('div', { class: 'menu', role: 'menu', 'aria-label': options.label });
  list.hidden = true;
  const control = h(
    'button',
    {
      type: 'button',
      class: 'icon',
      'data-action': options.action,
      'data-value': options.value,
      'aria-label': options.value ? `${options.label}: ${options.value}` : options.label,
      'aria-describedby': id,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      disabled: options.disabled || undefined,
    },
    icon(options.icon),
    options.caption
      ? h('span', { class: 'caption', 'aria-hidden': 'true' }, options.caption)
      : null,
  );
  const wrap = tipped(control, id, options.label);
  wrap.classList.add('menu-button');
  const entries = () => [...list.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const close = (refocus: boolean) => {
    if (list.hidden) return;
    list.hidden = true;
    control.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    if (refocus) control.focus();
  };
  const outside = (event: Event) => {
    if (!wrap.contains(event.target as Node)) close(false);
  };
  const open = (last = false) => {
    list.hidden = false;
    control.setAttribute('aria-expanded', 'true');
    list.classList.remove('flip');
    if (list.getBoundingClientRect().right > window.innerWidth - 4) list.classList.add('flip');
    document.addEventListener('pointerdown', outside, true);
    const all = entries();
    (all.find((e) => e.getAttribute('aria-checked') === 'true') ?? all.at(last ? -1 : 0))?.focus();
  };
  for (const item of options.items) {
    if (item === 'rule') list.append(h('hr', {}));
    else if ('note' in item) list.append(h('p', { class: 'note' }, item.note));
    else
      list.append(
        h(
          'button',
          {
            type: 'button',
            role: item.checked === undefined ? 'menuitem' : 'menuitemradio',
            tabindex: '-1',
            'data-action': item.value,
            'data-value': item.value,
            'aria-checked': item.checked === undefined ? undefined : String(item.checked),
            disabled: item.disabled || undefined,
            onclick: () => {
              close(true);
              item.run();
            },
          },
          item.icon ? icon(item.icon) : h('span', { class: 'glyph', 'aria-hidden': 'true' }),
          h('span', { class: 'label' }, item.label),
        ),
      );
  }
  control.addEventListener('click', () => (list.hidden ? open() : close(true)));
  control.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open(event.key === 'ArrowUp');
    }
  });
  list.addEventListener('keydown', (event) => {
    // The menu's keys are its own, never the canvas's.
    event.stopPropagation();
    const all = entries();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to: Record<string, number> = {
      ArrowDown: (at + 1) % all.length,
      ArrowUp: (at - 1 + all.length) % all.length,
      Home: 0,
      End: all.length - 1,
    };
    if (event.key in to) {
      event.preventDefault();
      all[to[event.key] as number]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'Tab') close(true);
  });
  wrap.append(list);
  return wrap;
}
