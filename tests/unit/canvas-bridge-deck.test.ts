import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { resolveCanvasFrame } from '../../src/canvas/bridge/resolve.js';
import { audienceDeck } from '../../src/deck/audience.js';
import type { BlockObject, DeckDocument } from '../../src/deck/types.js';
import { validateDeck } from '../../src/deck/validate.js';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';

let dir: Folder;
let block: Record<string, unknown>;
let assets: Record<string, unknown>;
beforeEach(() => {
  dir = folder();
  dir.write('page.yaml', PAGE);
  dir.write('art.akdesign', designText(full('Slide headline')));
  const done = dir.cli(
    'canvas',
    'frame',
    'embed',
    dir.at('page.yaml'),
    dir.at('art.akdesign'),
    '--frame',
    'board',
    '--alt',
    'The plan at a glance',
  );
  expect(done.err).toBe('');
  const page = parse(dir.read('page.yaml'));
  block = page.blocks.at(-1);
  assets = page.assets;
});
afterEach(() => dir.remove());

const deck = (): DeckDocument => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Deck' },
  assets,
  slides: [
    {
      layout: 'blank',
      objects: [{ type: 'block', frame: { x: 100, y: 100, w: 640, h: 200 }, block }],
    },
  ],
});
const errors = (value: DeckDocument) =>
  validateDeck(value).diagnostics.filter((d) => d.severity === 'error');

describe('a design frame on a slide', () => {
  it('is valid as the block object a deck already has', () => {
    expect(errors(deck())).toEqual([]);
  });

  it('points at the object when its pinned copy is gone', () => {
    const broken = deck();
    delete broken.assets;
    expect(errors(broken).map((d) => d.path)).toContain('slides[0].objects[0].block.snapshot');
  });

  it('leaves where the copy came from out of the audience deck', () => {
    const copy = audienceDeck(deck());
    const shown = (copy.slides[0]?.objects?.[0] as BlockObject | undefined)?.block ?? {};
    expect(shown.source).toBeUndefined();
    expect(shown.snapshot).toBe(block.snapshot);
    expect(Object.keys(copy.assets ?? {})).toHaveLength(1);
    expect(JSON.stringify(copy)).not.toContain('art.akdesign');
  });

  it('carries no hidden layer or private name into the audience deck', () => {
    const source = full('Slide headline');
    Object.assign(source.nodes['dot-1'] as object, { hidden: true, name: 'NAME-OF-HIDDEN' });
    dir.write('secret.akdesign', designText(source));
    dir.write('other.yaml', PAGE);
    dir.cli(
      'canvas',
      'frame',
      'embed',
      dir.at('other.yaml'),
      dir.at('secret.akdesign'),
      '--frame',
      'board',
      '--alt',
      'Plan',
    );
    const pinned = parse(dir.read('other.yaml'));
    const copy = audienceDeck({
      ...deck(),
      assets: pinned.assets,
      slides: [
        {
          layout: 'blank',
          objects: [
            { type: 'block', frame: { x: 0, y: 0, w: 640, h: 200 }, block: pinned.blocks.at(-1) },
          ],
        },
      ],
    });
    const carried = Object.values(copy.assets ?? {})
      .map((asset) => Buffer.from((asset as { data: string }).data, 'base64').toString())
      .join();
    expect(carried).toContain('Slide headline');
    for (const secret of ['NAME-OF-HIDDEN', 'SECRET-LAYER-NAME', '"plan"', '"dot-1"'])
      expect(carried).not.toContain(secret);
  });

  it('fits the frame into its box, centred and in proportion', () => {
    // A 320 by 200 frame in a 640 by 200 box keeps its height.
    const placed = resolveCanvasFrame(block, assets, { x: 100, y: 100, w: 640, h: 200 }, 's1-');
    expect(placed).toMatchObject({ x: 260, y: 100, width: 320, height: 200, scale: 1 });
    expect(placed.viewBox).toBe('0 0 320 200');
    expect(placed.alt).toBe('The plan at a glance');
    expect(placed.body).toContain('Slide headline');
    expect(placed.faces.size).toBeGreaterThan(0);
    expect(placed.text.map((entry) => entry.text)).toEqual([
      'Slide headline',
      'revenue',
      'Read the report',
    ]);
  });

  it('gives each drawing its own ids and the same bytes every time', () => {
    const box = { x: 0, y: 0, w: 1280, h: 720 };
    const first = resolveCanvasFrame(block, assets, box, 's1-');
    expect(resolveCanvasFrame(block, assets, box, 's1-')).toEqual(first);
    expect(first.scale).toBe(3.6);
    expect(resolveCanvasFrame(block, assets, box, 's2-').body).not.toContain('s1-');
  });
});
