/** Keys of the canvas. Everything here also has a button or a panel control. */
import {
  duplicate,
  group,
  nudge,
  remove,
  restack,
  setTool,
  setWorkspace,
  toggleHidden,
  toggleLocked,
  ungroup,
} from './actions.js';
import type { App } from './app.js';
import { inField } from './dom.js';
import type { Files } from './files.js';
import { openLayer } from './gestures.js';
import { features } from './registry.js';
import type { Stage } from './stage.js';

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** Whether a key press is the one a tool names, such as `P` or `Ctrl+Shift+P`. */
function isShortcut(shortcut: string, event: KeyboardEvent): boolean {
  const parts = shortcut.toLowerCase().split('+');
  const key = shortcut.endsWith('+') ? '+' : parts.at(-1);
  return (
    event.key.toLowerCase() === key &&
    (event.ctrlKey || event.metaKey) === parts.includes('ctrl') &&
    event.altKey === parts.includes('alt') &&
    event.shiftKey === parts.includes('shift')
  );
}

/** Returns a probe for whether space is held, which turns a drag into panning. */
export function attachKeyboard(app: App, stage: Stage, files: Files): () => boolean {
  let space = false;
  const release = () => {
    space = false;
    stage.element.classList.toggle('panning', app.tool === 'hand');
  };

  const command = (event: KeyboardEvent): boolean => {
    const key = event.key.toLowerCase();
    const mod = event.ctrlKey || event.metaKey;
    if (mod && key === 'z') {
      if (event.shiftKey) app.redo();
      else app.undo();
    } else if (mod && key === 'y') app.redo();
    else if (mod && key === 'd') duplicate(app);
    else if (mod && key === 'g') {
      if (event.shiftKey) ungroup(app);
      else group(app);
    } else if (mod && event.shiftKey && key === 'h') toggleHidden(app);
    else if (mod && event.shiftKey && key === 'l') toggleLocked(app);
    else if (mod && key === 'a') {
      const holder = app.scope === null ? undefined : app.layout.nodes.get(app.scope);
      app.select(holder ? holder.children : app.layout.roots);
    } else if (mod || event.altKey) return false;
    else if (key === 'v') setTool(app, stage, 'select');
    else if (key === 'h') setTool(app, stage, 'hand');
    else if (key === '0') stage.fitAll();
    else if (key === '1') stage.actualSize();
    else if (key === '+' || key === '=') stage.zoom(1.25);
    else if (key === '-') stage.zoom(1 / 1.25);
    else if (key === 'delete' || key === 'backspace') remove(app);
    else if (key === ']') restack(app, event.shiftKey ? 'front' : 'forward');
    else if (key === '}') restack(app, 'front');
    else if (key === '[') restack(app, event.shiftKey ? 'back' : 'backward');
    else if (key === '{') restack(app, 'back');
    // An Escape with nothing to step out of stops a file that waits.
    else if (key === 'escape') {
      if (!app.leave()) app.stopWaiting();
    } else return false;
    return true;
  };

  /** An arrow moved layers, to be said when the burst ends. */
  let nudged = false;
  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    // Saving, fields and dialogs are settled here; features see what is left.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      // Leaving a field commits it, so what was typed is saved too.
      const field = document.activeElement;
      if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.blur();
      void files.save();
      return;
    }
    if (inField(event.target) || document.querySelector('dialog[open]')) return;
    const onCanvas = event.target === stage.element || event.target === document.body;
    if (onCanvas && event.key === ' ') {
      space = true;
      stage.element.classList.add('panning');
      event.preventDefault();
      return;
    }
    // A feature has the first word, arrows and Enter included.
    for (const feature of features())
      if (feature.keydown?.(app, event)) {
        event.preventDefault();
        return;
      }
    const own = features()
      .flatMap((feature) => feature.tools ?? [])
      .find((tool) => tool.shortcut && isShortcut(tool.shortcut, event));
    if (own && app.file !== '' && !own.disabled?.(app)) {
      event.preventDefault();
      // The tool in hand is always one the toolbar shows.
      if (own.hidden?.(app)) setWorkspace(app, 'graphics');
      own.run(app, stage);
      return;
    }
    if (onCanvas) {
      const arrow = ARROWS[event.key];
      if (arrow && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const step = event.shiftKey ? 10 : 1;
        if (app.selection.length) nudged = nudge(app, arrow[0] * step, arrow[1] * step) || nudged;
        else stage.pan(-arrow[0] * step * 20, -arrow[1] * step * 20);
        event.preventDefault();
        return;
      }
      if (event.key === 'Enter' && app.selection.length === 1) {
        openLayer(app, app.selection[0] as string);
        event.preventDefault();
        return;
      }
    }
    if (command(event)) event.preventDefault();
  });
  window.addEventListener('keyup', (event) => {
    if (event.key === ' ') release();
    // Letting go of the arrow ends the burst: it is one undo step.
    if (!(event.key in ARROWS)) return;
    app.endGesture();
    if (nudged) app.announce(app.placement());
    nudged = false;
  });
  window.addEventListener('blur', () => {
    release();
    if (app.file) app.endGesture();
  });
  return () => space;
}
