import { describe, expect, it } from 'vitest';
import * as deck from '../../src/deck/index.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { EMU_PER_UNIT } from '../../src/deck/stage.js';
import type { DeckDocument, DeckObject } from '../../src/deck/types.js';

/** One stored (uncompressed) entry of the exported package, as text. */
function part(bytes: Uint8Array, wanted: string): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; view.getUint32(at, true) === 0x04034b50; ) {
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength));
    const start = at + 30 + nameLength;
    if (name === wanted) return new TextDecoder().decode(bytes.subarray(start, start + size));
    at = start + size;
  }
  return '';
}

/** The number of an attribute in a piece of XML, 0 where it is absent. */
const attribute = (xml: string, name: string): number =>
  Number(xml.split(` ${name}="`)[1]?.split('"')[0] ?? 0);

/** The centre and turn of every decoration shape of the first slide, in stage units. */
function decoration(d: DeckDocument) {
  const xml = part(exportDeckPptx(d).bytes as Uint8Array, 'ppt/slides/slide1.xml');
  return xml
    .split('<p:sp>')
    .filter((shape) => shape.includes('name="Decoration '))
    .map((shape) => {
      const box = shape.slice(shape.indexOf('<a:xfrm'), shape.indexOf('</a:xfrm>'));
      const [x, y, w, h] = ['x', 'y', 'cx', 'cy'].map(
        (key) => attribute(box, key) / EMU_PER_UNIT,
      ) as [number, number, number, number];
      const name = shape.split('name="Decoration ')[1]?.split('"')[0]?.replace(/^\d+ /u, '');
      return { name, x: x + w / 2, y: y + h / 2, rot: attribute(box, 'rot') / 60_000 };
    });
}

const text = (id: string, slot: string, head: string, row: string) =>
  ({ id, slot, type: 'text', items: [head, row] }) as unknown as DeckObject;
const plain = (id: string, slot: string, words: string) =>
  ({ id, slot, type: 'text', text: words }) as DeckObject;
const listed = (id: string, slot: string) =>
  ({
    id,
    slot,
    type: 'text',
    items: [{ text: 'One' }, { text: 'Two' }, { text: 'Three' }],
  }) as unknown as DeckObject;

/** Each layout that decorates an object, and how many shapes belong to object `a`. */
const CASES: [string, number, DeckObject[]][] = [
  ['comparison', 2, [plain('a', 'left', 'Now\n\nSlow'), plain('b', 'right', 'Next\n\nFast')]],
  ['process', 4, [text('a', 'steps', 'Plan', 'One'), text('b', 'steps', 'Ship', 'Two')]],
  ['roadmap', 3, [text('a', 'phases', 'Plan', 'One'), text('b', 'phases', 'Ship', 'Two')]],
  ['agenda', 2, [listed('a', 'body')]],
  ['kpi', 1, [plain('a', 'metrics', '42'), plain('b', 'metrics', '7')]],
  ['quote', 1, [plain('q', 'quote', 'Less.'), plain('a', 'attribution', 'A. Author')]],
];

describe('decoration of a turned object in PowerPoint', () => {
  for (const [layout, own, objects] of CASES) {
    it(`turns with its object on a ${layout} slide`, () => {
      const before: DeckDocument = {
        kind: 'deck',
        version: 1,
        meta: { title: 'Turned' },
        slides: [{ id: 's', layout, objects }],
      };
      const found = deck.resolveDeck(before).slides[0]?.objects.find((o) => o.id === 'a');
      const { x = 0, y = 0, w = 0, h = 0 } = found?.frame ?? {};
      const centre = { x: x + w / 2, y: y + h / 2 };
      const turned = deck.rotateObjects(before, ['a'], 90);
      expect(turned.ok).toBe(true);
      const [was, now] = [decoration(before), decoration(turned.deck)];
      expect(now.map((s) => s.name)).toEqual(was.map((s) => s.name));
      let moved = 0;
      now.forEach((shape, i) => {
        const old = was[i] as (typeof was)[number];
        if (shape.rot === 0) {
          expect(shape).toEqual(old);
          return;
        }
        moved += 1;
        expect(shape.rot).toBe(90);
        // A quarter turn clockwise about the object's centre.
        expect(shape.x).toBeCloseTo(centre.x - (old.y - centre.y), 1);
        expect(shape.y).toBeCloseTo(centre.y + (old.x - centre.x), 1);
      });
      expect(moved).toBe(own);
    });
  }
});
