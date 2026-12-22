/**
 * Which block a command acts on.
 *
 * One block is named, by id: the toolbar says it, an outline shows it and the
 * commands act on it. The name follows what the user does (clicking a block,
 * dragging, keys, typing, commands, opening settings), never a selection the
 * browser or a script moved on its own. After such a move a command changes
 * nothing, selects the named block again and says so.
 */

import { Extension } from '@tiptap/core';
import { AllSelection, NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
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

/**
 * The block a selection is about. A range that only touches a block, such as a
 * drag that starts after its last character, has nothing of it selected: the
 * range is about the first block whose content it holds.
 */
function selectionBlock(state) {
  const { selection, doc } = state;
  // The whole page is selected: no one block.
  if (selection instanceof AllSelection) return undefined;
  if (selection.empty || selection.node) return currentBlock(state);
  let at = null;
  let leaf;
  doc.nodesBetween(selection.from, selection.to, (node, pos) => {
    if (at !== null) return false;
    // A line break by itself is not something a person sees as selected.
    if (node.isText) at = Math.max(pos, selection.from);
    else if (node.isAtom && node.type.name !== 'hardBreak') {
      at = pos;
      leaf = node;
    }
    return at === null;
  });
  if (at === null) return undefined;
  return currentBlock({ selection: { $from: doc.resolve(at), from: at, node: leaf } });
}

const selectedId = (state) => selectionBlock(state)?.node.attrs.blockId ?? null;

/** The block commands run on: the one that holds the start of the selection. */
const commandId = (state) => currentBlock(state)?.node.attrs.blockId ?? null;

/** Keys that only move or extend the selection. */
const movesCaret = (event) =>
  (/^(Arrow|Home|End|Page)/u.test(event.key) && !event.altKey) ||
  ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a');

export function blockTargetExtension() {
  return Extension.create({
    name: 'akBlockTarget',
    addProseMirrorPlugins() {
      const tiptap = this.editor;
      // False from the moment a whole block is selected until the next key,
      // pointer or input: the browser may move the DOM selection off such a
      // block by itself, a little after the click that chose it.
      let handled = true;
      // True from a caret key or a drag until the next press or until a block
      // is selected: the selection it moves can arrive late on a busy machine.
      let steering = false;
      let pressedAt = null;
      const handle = () => {
        handled = true;
        return false;
      };
      const point = (_view, event) => {
        steering = false;
        if (event.type === 'pointerdown') pressedAt = { x: event.clientX, y: event.clientY };
        return handle();
      };
      return [
        new Plugin({
          key: nameKey,
          state: {
            init: (_config, state) => ({ id: selectedId(state), strayed: false }),
            apply(tr, value, before, state) {
              const steered = steering && tr.selectionSet;
              if (tr.selectionSet && state.selection instanceof NodeSelection) {
                handled = false;
                steering = false;
              }
              const follow = (id) => ({ id, strayed: false });
              const pointed = tr.getMeta(nameKey);
              if (pointed !== undefined) return follow(pointed);
              // Keys, typing and commands scroll; a pointer selection says so.
              if (steered || tr.scrolledIntoView || tr.getMeta('pointer') === true) {
                return follow(selectedId(state));
              }
              // A new id given to the block that holds the cursor (the second
              // half of a split, a pasted copy): the name stays with the cursor.
              if (tr.getMeta('appendedTransaction') && value.id === selectedId(before)) {
                return follow(selectedId(state));
              }
              if (
                value.id === null ||
                (tr.docChanged && positionOf(state.doc, value.id) === null)
              ) {
                return follow(selectedId(state));
              }
              if (!tr.selectionSet) return value;
              return { id: value.id, strayed: selectedId(state) !== value.id };
            },
          },
          props: {
            // The outline on the named block, only where it can be acted on.
            decorations(state) {
              if (!tiptap.isEditable) return null;
              const { node, pos } = namedBlock(state);
              if (node === undefined) return null;
              return DecorationSet.create(state.doc, [
                Decoration.node(pos, pos + node.nodeSize, { class: 'ak-ed-target' }),
              ]);
            },
            handleDOMEvents: {
              keydown(_view, event) {
                if (movesCaret(event)) steering = true;
                return handle();
              },
              beforeinput: handle,
              compositionstart: handle,
              pointerdown: point,
              mousedown: point,
              touchstart: point,
              // Not on pointerdown: a touch that scrolls chooses no block.
              pointerup(view, event) {
                const from = pressedAt;
                pressedAt = null;
                const dragged =
                  event.shiftKey ||
                  (from !== null && Math.hypot(event.clientX - from.x, event.clientY - from.y) > 5);
                // A click or tap names the block under it. A drag or a
                // shift-click names the first block with selected content.
                const id = dragged
                  ? selectedId(view.state)
                  : event.target.closest?.('[data-block-id]')?.dataset.blockId;
                if (dragged) steering = true;
                // Clicking the selected block again changes no selection, and
                // the browser may still move off it just after.
                else if (view.state.selection.node?.attrs.blockId === id) handled = false;
                // A drag over no content at all names nothing.
                if (id || id === null) view.dispatch(view.state.tr.setMeta(nameKey, id));
                return false;
              },
            },
            // Asked only for selections read back from the DOM.
            createSelectionBetween(view) {
              if (handled || !(view.state.selection instanceof NodeSelection)) return null;
              const kept = view.state.selection;
              queueMicrotask(() => {
                // Not out of the settings panel or another field.
                const focused = document.activeElement;
                const free = focused === document.body || view.dom.contains(focused);
                if (free && !view.isDestroyed && view.state.selection === kept) view.focus();
              });
              return kept;
            },
          },
        }),
      ];
    },
  });
}

/** The id of the named block, or null when no block is named. */
export const namedId = (state) => nameKey.getState(state)?.id ?? null;

/** The named block: its id, node and position, or `{ id }` once it is gone. */
export function namedBlock(state, id = namedId(state)) {
  if (id === null) return { id };
  // Usually the selection is in it, and then the document need not be walked:
  // this runs on every keystroke.
  const selected = currentBlock(state);
  if (selected?.node.attrs.blockId === id) return { id, ...selected };
  return { id, ...positionOf(state.doc, id) };
}

/** Select the block `id` and name it. */
export function selectBlock(view, id) {
  const { state } = view;
  const { node, pos } = namedBlock(state, id);
  if (node === undefined) return false;
  const selection = node.isAtom
    ? NodeSelection.create(state.doc, pos)
    : TextSelection.near(state.doc.resolve(pos + 1));
  view.dispatch(state.tr.setSelection(selection).setMeta(nameKey, id));
  return true;
}

/**
 * Prepare a command on block `id`. Returns `'ready'` with the selection in
 * that block, `'gone'`, or `'moved'` after the browser or a script had moved
 * the selection away: the block is selected again, so the next press acts.
 */
export function aimAt(view, id) {
  const { state } = view;
  if (namedBlock(state, id).node === undefined) return 'gone';
  if (commandId(state) === id) return 'ready';
  const strayed = nameKey.getState(state).strayed;
  selectBlock(view, id);
  if (!strayed) return 'ready';
  view.focus();
  return 'moved';
}
