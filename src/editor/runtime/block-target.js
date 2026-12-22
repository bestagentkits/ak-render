/**
 * Which block a command acts on.
 *
 * The toolbar names one block, by id. A command runs only while the selection
 * is still in that block; otherwise it changes nothing and says so. The name
 * follows what the user does (pointing at a block, keys, typing, commands),
 * never a selection the browser or a script moved on its own.
 */

import { Extension } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { currentBlock } from './plugins.js';

const nameKey = new PluginKey('akBlockTarget');

function positionOf(doc, id) {
  let found = null;
  doc.descendants((node, pos) => {
    if (found === null && node.attrs?.blockId === id) found = { node, pos };
    return found === null;
  });
  return found;
}

const selectedId = (state) => currentBlock(state)?.node.attrs.blockId ?? null;

export function blockTargetExtension() {
  return Extension.create({
    name: 'akBlockTarget',
    addProseMirrorPlugins() {
      // False from the moment a whole block is selected until the next key,
      // pointer or input: the browser may move the DOM selection off such a
      // block by itself, a little after the click that chose it.
      let handled = true;
      // True from a caret key until the pointer is used or a block is selected:
      // the selection it moves can arrive late on a busy machine.
      let steering = false;
      const handle = () => {
        handled = true;
        return false;
      };
      const point = () => {
        steering = false;
        return handle();
      };
      return [
        new Plugin({
          key: nameKey,
          state: {
            init: (_config, state) => selectedId(state),
            apply(tr, named, _old, state) {
              const steered = steering && tr.selectionSet;
              if (tr.selectionSet && state.selection instanceof NodeSelection) {
                handled = false;
                steering = false;
              }
              const pointed = tr.getMeta(nameKey);
              if (pointed !== undefined) return pointed;
              // Keys, typing and commands scroll; a pointer selection says so.
              if (steered || tr.scrolledIntoView || tr.getMeta('pointer') === true) {
                return selectedId(state);
              }
              if (named === null || (tr.docChanged && positionOf(state.doc, named) === null)) {
                return selectedId(state);
              }
              return named;
            },
          },
          props: {
            handleDOMEvents: {
              keydown(_view, event) {
                if (/^(Arrow|Home|End|Page)/u.test(event.key) && !event.altKey) steering = true;
                return handle();
              },
              beforeinput: handle,
              compositionstart: handle,
              pointerdown: point,
              mousedown: point,
              touchstart: point,
              // Not on pointerdown: a touch that scrolls chooses no block.
              pointerup(view, event) {
                const id = event.target.closest?.('[data-block-id]')?.dataset.blockId;
                if (id) view.dispatch(view.state.tr.setMeta(nameKey, id));
                return false;
              },
            },
            // Asked only for selections read back from the DOM.
            createSelectionBetween(view) {
              if (handled || !(view.state.selection instanceof NodeSelection)) return null;
              const kept = view.state.selection;
              queueMicrotask(() => {
                if (!view.isDestroyed && view.state.selection === kept) view.focus();
              });
              return kept;
            },
          },
        }),
      ];
    },
  });
}

/** The named block: its id, node and position, or `{ id }` once it is gone. */
export function namedBlock(state, id = nameKey.getState(state)) {
  if (id === null) return { id };
  // Usually the selection is in it, and then the document need not be walked:
  // this runs on every keystroke.
  const selected = currentBlock(state);
  if (selected?.node.attrs.blockId === id) return { id, ...selected };
  return { id, ...positionOf(state.doc, id) };
}

/**
 * Check that a command may act on block `id`. Returns `'ready'`, `'gone'`, or
 * `'moved'` after selecting the named block again, so the next press acts on
 * the block the toolbar names.
 */
export function aimAt(view, id) {
  const { state } = view;
  const { node, pos } = namedBlock(state, id);
  if (node === undefined) return 'gone';
  if (selectedId(state) === id) return 'ready';
  const selection = node.isAtom
    ? NodeSelection.create(state.doc, pos)
    : TextSelection.near(state.doc.resolve(pos + 1));
  view.dispatch(state.tr.setSelection(selection).setMeta(nameKey, id));
  view.focus();
  return 'moved';
}
