/**
 * Where the keyboard goes when an action in a panel takes its own control away:
 * to the nearest one that does the same or stands where it stood, never to the
 * canvas, where the arrow keys move the artwork.
 */

const CONTROLS = 'button,input,select,textarea,summary';

interface Place {
  control: HTMLElement;
  name: string;
  title: string;
  section: number;
  index: number;
}

const nameOf = (control: Element): string =>
  control.getAttribute('aria-label') ??
  control.getAttribute('data-field') ??
  control.textContent ??
  '';

const titleOf = (section: Element | undefined): string =>
  section?.firstElementChild?.textContent ?? '';

const usable = (control: HTMLElement): boolean =>
  control.isConnected && !control.matches(':disabled') && control.getClientRects().length > 0;

export function panelFocus(panel: HTMLElement): { note(): void; restore(): void } {
  let held: Place | undefined;
  return {
    /** Before the panel is drawn again. */
    note() {
      const control = document.activeElement;
      if (held || !(control instanceof HTMLElement) || !panel.contains(control)) return;
      if (!control.matches(CONTROLS)) return;
      const sections = [...panel.querySelectorAll('section')];
      const section = control.closest('section') ?? undefined;
      held = {
        control,
        name: nameOf(control),
        title: titleOf(section),
        section: section ? sections.indexOf(section) : -1,
        index: [...(section ?? panel).querySelectorAll(CONTROLS)].indexOf(control),
      };
    },
    /** After it: a redraw may have removed, disabled or renamed what had focus. */
    restore() {
      const was = held;
      held = undefined;
      if (!was || document.querySelector('dialog[open]')) return;
      const active = document.activeElement;
      // Focus moved on purpose stays where it went.
      if (active && active !== document.body && active !== was.control) return;
      if (active === was.control && usable(was.control) && nameOf(was.control) === was.name) return;
      const sections = [...panel.querySelectorAll('section')];
      const section =
        sections.find((s) => was.title && titleOf(s) === was.title) ??
        sections[Math.min(was.section, sections.length - 1)];
      const all = [...(section ?? panel).querySelectorAll<HTMLElement>(CONTROLS)];
      const near = all
        .map((control, index) => ({ control, away: Math.abs(index - was.index) }))
        .filter((entry) => usable(entry.control))
        .sort((a, b) => a.away - b.away);
      const next = near.find((entry) => nameOf(entry.control) === was.name) ?? near[0];
      next?.control.focus();
    },
  };
}
