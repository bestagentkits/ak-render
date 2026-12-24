/** Blocks in the narrow columns a row of objects leaves, and set larger than asked. */
import { expect, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { presetNames } from '../../src/theme/presets.js';
import { drawnFit } from '../helpers/deck-drawn.js';
import { slideDeck } from '../helpers/deck-slides.js';

test.use({ viewport: { width: 1280, height: 720 } });

const title = { type: 'text', slot: 'title', text: 'Plan' };
const phase = (text: string) => ({ type: 'text', slot: 'phases', text });
const tree = (names: readonly string[]) => ({
  type: 'block',
  slot: 'phases',
  block: {
    type: 'file-tree',
    items: names.map((name) => ({ path: `src/${name}`, status: 'modified' })),
  },
});

const SHORT = ['index.ts', 'types.ts', 'schema.ts', 'routes.ts', 'utils.ts'];
const LONG = SHORT.map((name) => `billing-export-runner-${name}`);

for (const [label, names] of [
  ['short', SHORT],
  ['long', LONG],
] as const) {
  for (const others of [2, 3]) {
    test(`a tree of ${label} names beside ${others} phases is whole when silent`, async ({
      context,
    }) => {
      const failures: string[] = [];
      for (const theme of presetNames()) {
        const phases = Array.from({ length: others }, () => phase('Now\nShip the export'));
        const deck = slideDeck('roadmap', [title, tree(names), ...phases], theme);
        const result = compileDeck(deck, { allowOverflow: true });
        const found = result.diagnostics.some((d) =>
          String(d.details?.rule).startsWith('deck/block'),
        );
        const drawn = await drawnFit(context, result.html);
        if (!found && drawn.problem) failures.push(`${theme}: ${drawn.problem}`);
      }
      expect(failures).toEqual([]);
    });
  }
}

test('a block set larger than asked stays inside its frame', async ({ context }) => {
  const nested = {
    type: 'block',
    slot: 'left',
    block: {
      type: 'file-tree',
      items: ['a', 'b', 'c', 'd', 'e']
        .map((name) => ({ path: `packages/protocol/src/${name}.ts`, status: 'added' }))
        .concat({ path: 'packages/protocol/src/ui/', status: 'added' }),
    },
  };
  const failures: string[] = [];
  for (const theme of presetNames()) {
    const right = { type: 'text', slot: 'right', text: 'Where it lives' };
    const result = compileDeck(slideDeck('comparison', [title, nested, right], theme), {
      allowOverflow: true,
    });
    if (result.diagnostics.some((d) => String(d.details?.rule).startsWith('deck/block'))) continue;
    const drawn = await drawnFit(context, result.html);
    if (drawn.problem) failures.push(`${theme}: ${drawn.problem}`);
  }
  expect(failures).toEqual([]);
});
