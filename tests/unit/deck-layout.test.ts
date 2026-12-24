import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';
import {
  diffStacked,
  gridColumns,
  kanbanColumns,
  layoutRules,
  splitWidths,
} from '../../src/deck/html/layout.js';
import { diff, kanban, nestedDeck, PATHS } from '../helpers/deck-nested.js';

const findings = (block: Record<string, unknown>, frame: readonly [number, number]) =>
  compileDeck(nestedDeck(block, frame, 'editorial'), { allowOverflow: true })
    .diagnostics.map((d) => d.details?.rule)
    .filter((rule) => String(rule).startsWith('deck/block-'));

describe('slide block layout', () => {
  it('keeps a split side by side at the shares its ratio names', () => {
    expect(splitWidths({ ratio: 'wide-left' }, 544).map(Math.round)).toEqual([352, 176]);
    expect(splitWidths({}, 1120)).toEqual([552, 552]);
  });

  it('wraps board columns evenly once they are too narrow to read', () => {
    expect(kanbanColumns(kanban(6, 6), 1120)).toBe(6);
    expect(kanbanColumns(kanban(6, 6), 544)).toBe(3);
    expect(kanbanColumns(kanban(4, 4), 544)).toBe(2);
  });

  it('gives a grid the columns asked for while each cell can be read', () => {
    const cards = { columns: 3, blocks: [{ type: 'card', text: 'Short' }] };
    expect(gridColumns(cards, 1120)).toBe(3);
    expect(gridColumns(cards, 300)).toBe(2);
  });

  it('puts paths on their own line in a narrow slot and names the rules per block', () => {
    expect(diffStacked(544)).toBe(true);
    expect(diffStacked(1120)).toBe(false);
    const rules = layoutRules(
      { type: 'split', blocks: [{ type: 'diff-summary', id: 'changes', items: [] }] },
      1120,
    );
    expect(rules.some(([selector]) => selector === '[data-ak-id="changes"] tbody th')).toBe(true);
  });

  it('draws an ordinary board and change list without a finding', () => {
    expect(findings(kanban(6, 6), [1120, 456])).toEqual([]);
    expect(findings(diff(PATHS.ordinary, 3), [544, 456])).toEqual([]);
  });

  it('warns about a combination nothing measures and never refuses it', () => {
    const card = { type: 'card', title: 'A', text: 'word '.repeat(300) };
    const inner = { type: 'split', blocks: [card, card] };
    expect(findings({ type: 'split', blocks: [inner, card] }, [544, 456])).toEqual([
      'deck/block-tight',
    ]);
  });
});
