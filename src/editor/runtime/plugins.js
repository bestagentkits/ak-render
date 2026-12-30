/**
 * Editor behaviour beyond the schema: stable block ids, block commands
 * (move, duplicate, delete), the empty-line placeholder and the review
 * markers.
 */

import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { BLOCK_NODES } from './schema.js';

const BLOCKS = new Set(BLOCK_NODES);
const PREFIX = {
  paragraph: 'p',
  heading: 'h',
  hero: 'hero',
  quote: 'quote',
  callout: 'callout',
  horizontalRule: 'divider',
  akList: 'list',
  checklist: 'checklist',
  codeBlock: 'code',
  akTable: 'table',
  section: 'section',
  locked: 'block',
  widget: 'block',
};

/**
 * Give every block node a unique `blockId`. A new block, and the second of
 * two blocks with one id (a paste or a duplicate), gets a fresh id that no
 * block of the original spec uses. A copied locked block is removed again:
 * its subtree cannot get fresh ids in the page, and `onRefused` says so.
 */
export function blockIdExtension({ reserved, onRefused }) {
  let counter = 0;
  const fresh = (prefix, taken) => {
    for (;;) {
      counter += 1;
      const id = `${prefix}-${counter}`;
      if (!reserved.has(id) && !taken.has(id)) return id;
    }
  };
  // Widgets and locked blocks are named after their spec type (`kpi-1`).
  const prefixOf = (node) =>
    node.type.name === 'widget' || node.type.name === 'locked'
      ? String(node.attrs.specType ?? 'block').replace(/[^a-z0-9-]/gu, '') || 'block'
      : (PREFIX[node.type.name] ?? 'block');
  return Extension.create({
    name: 'akBlockIdGuard',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: new PluginKey('akBlockIds'),
          appendTransaction(_transactions, _old, state) {
            const taken = new Set();
            const assign = [];
            const drop = [];
            state.doc.descendants((child, pos) => {
              if (!BLOCKS.has(child.type.name)) return true;
              const id = child.attrs.blockId;
              if (id && !taken.has(id)) {
                taken.add(id);
              } else if (child.type.name === 'locked') {
                // A copy of a locked block: it keeps pointing at the block it
                // copies (`source`), and the merge copies that subtree with
                // fresh nested ids. A locked block from elsewhere (pasted from
                // another page) has nothing to copy and is removed.
                const source = child.attrs.source ?? id;
                if (source && reserved.has(source)) {
                  assign.push({ pos, prefix: prefixOf(child), source });
                } else {
                  drop.push({ pos, size: child.nodeSize });
                }
              } else {
                assign.push({ pos, prefix: prefixOf(child) });
              }
              // Only sections hold blocks; other blocks hold text.
              return child.type.name === 'section';
            });
            if (assign.length === 0 && drop.length === 0) return null;
            const tr = state.tr;
            for (const { pos, prefix, source } of assign) {
              const id = fresh(prefix, taken);
              taken.add(id);
              tr.setNodeAttribute(pos, 'blockId', id);
              if (source !== undefined) tr.setNodeAttribute(pos, 'source', source);
            }
            for (const { pos, size } of drop.reverse()) tr.delete(pos, pos + size);
            if (drop.length > 0) onRefused();
            return tr;
          },
        }),
      ];
    },
  });
}

/** The innermost block node around the selection: its depth, node and position. */
export function currentBlock(state) {
  const { $from } = state.selection;
  if (state.selection.node && BLOCKS.has(state.selection.node.type.name)) {
    return { node: state.selection.node, pos: state.selection.from, parentDepth: $from.depth };
  }
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (BLOCKS.has(node.type.name))
      return { node, pos: $from.before(depth), parentDepth: depth - 1 };
  }
  return undefined;
}

/**
 * Move, duplicate and delete. `canRemove(node)` may refuse a delete (a block
 * that a control elsewhere targets) by returning false. `aim()` may refuse any
 * of the keyboard shortcuts, as it does the toolbar buttons.
 */
export const blockCommands = Extension.create({
  name: 'akBlockCommands',
  addOptions: () => ({ canRemove: () => true, aim: () => true, onMoved: () => {} }),
  addCommands() {
    const options = this.options;
    return {
      moveBlock:
        (direction) =>
        ({ state, dispatch }) => {
          const block = currentBlock(state);
          if (block === undefined) return false;
          const $pos = state.doc.resolve(block.pos);
          const parent = $pos.parent;
          const index = $pos.index();
          const target = direction === 'up' ? index - 1 : index + 1;
          if (target < 0 || target >= parent.childCount) return false;
          // A section's first child is its title, never a block to swap with.
          if (parent.type.name === 'section' && target === 0) return false;
          const neighbour = parent.child(target);
          if (dispatch) {
            const tr = state.tr;
            const offset = state.selection.from - block.pos;
            if (direction === 'up') {
              const start = block.pos - neighbour.nodeSize;
              tr.delete(block.pos, block.pos + block.node.nodeSize);
              tr.insert(start, block.node);
              tr.setSelection(state.selection.constructor.near(tr.doc.resolve(start + offset)));
            } else {
              const end = block.pos + block.node.nodeSize;
              tr.delete(end, end + neighbour.nodeSize);
              tr.insert(block.pos, neighbour);
              const moved = block.pos + neighbour.nodeSize;
              tr.setSelection(state.selection.constructor.near(tr.doc.resolve(moved + offset)));
            }
            dispatch(tr.scrollIntoView());
            // Once the view shows the move.
            requestAnimationFrame(() => options.onMoved(block.node.attrs.blockId));
          }
          return true;
        },
      duplicateBlock:
        () =>
        ({ state, dispatch }) => {
          const block = currentBlock(state);
          if (block === undefined) return false;
          if (dispatch) {
            const end = block.pos + block.node.nodeSize;
            // The id guard gives the copy (the second of the two) a fresh id;
            // a locked copy also records the block it copies.
            dispatch(state.tr.insert(end, block.node.copy(block.node.content)).scrollIntoView());
          }
          return true;
        },
      deleteBlock:
        () =>
        ({ state, dispatch }) => {
          const block = currentBlock(state);
          if (block === undefined) return false;
          const $pos = state.doc.resolve(block.pos);
          if ($pos.parent.type.name === 'section' && $pos.parent.childCount <= 2) return false;
          if (!options.canRemove(block.node)) return false;
          if (dispatch) {
            const tr = state.tr.delete(block.pos, block.pos + block.node.nodeSize);
            if (tr.doc.childCount === 0) tr.insert(0, state.schema.nodes.paragraph.create());
            dispatch(tr.scrollIntoView());
          }
          return true;
        },
    };
  },
  addKeyboardShortcuts() {
    // A refused shortcut is still handled: the key must not do something else.
    const run = (command) => () => (this.options.aim() ? command(this.editor.commands) : true);
    return {
      'Alt-ArrowUp': run((c) => c.moveBlock('up')),
      'Alt-ArrowDown': run((c) => c.moveBlock('down')),
      'Mod-Shift-d': run((c) => c.duplicateBlock()),
      'Mod-Shift-Backspace': run((c) => c.deleteBlock()),
    };
  },
});

/** A hint on the empty line that holds the caret ("Type / to insert a block"). */
export function placeholderExtension(strings) {
  const hints = {
    paragraph: strings.placeholder,
    heading: strings.headingHint,
    calloutTitle: strings.titleHint,
    calloutText: strings.textHint,
  };
  return Extension.create({
    name: 'akPlaceholder',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            decorations: (state) => {
              const { $from, empty } = state.selection;
              if (!empty || !this.editor.isEditable) return null;
              const parent = $from.parent;
              const text = hints[parent.type.name];
              if (text === undefined || parent.content.size > 0) return null;
              const pos = $from.before();
              return DecorationSet.create(state.doc, [
                Decoration.node(pos, pos + parent.nodeSize, {
                  class: 'ak-ed-empty',
                  'data-placeholder': text,
                }),
              ]);
            },
          },
        }),
      ];
    },
  });
}

export const reviewKey = new PluginKey('akReview');

/**
 * Marks changed and new blocks while the review set is non-empty, with a
 * label in the page's language.
 */
export function reviewExtension(strings) {
  const labels = { changed: strings.reviewChanged, new: strings.reviewNew };
  return Extension.create({
    name: 'akReview',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: reviewKey,
          state: {
            init: () => null,
            apply: (tr, value) => {
              const next = tr.getMeta(reviewKey);
              return next === undefined ? value : next;
            },
          },
          props: {
            decorations(state) {
              const marks = reviewKey.getState(state);
              if (marks === null) return null;
              const decorations = [];
              state.doc.descendants((child, pos) => {
                if (!BLOCKS.has(child.type.name)) return true;
                const mark = marks.get(child.attrs.blockId);
                if (mark !== undefined) {
                  decorations.push(
                    Decoration.node(pos, pos + child.nodeSize, {
                      class: `ak-ed-${mark}`,
                      'data-review': mark,
                      'data-review-label': labels[mark] ?? mark,
                    }),
                  );
                }
                return child.type.name === 'section';
              });
              return DecorationSet.create(state.doc, decorations);
            },
          },
        }),
      ];
    },
  });
}
