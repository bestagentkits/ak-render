import { describe, expect, it } from 'vitest';
import {
  applyCommands,
  type DesignDocument,
  parseDesign,
  resetCommands,
  serializeDesign,
  validateDesign,
} from '../../src/design/index.js';

const doc = () => ({
  format: 'akdesign',
  version: 1,
  id: 'd',
  children: ['star', 'curve'],
  nodes: {
    star: {
      id: 'star',
      type: 'shape',
      shape: 'star',
      sides: 5,
      ratio: 0.4,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      strokes: [
        { paint: { kind: 'solid', color: '#000000' }, width: 2, cap: 'round', join: 'bevel' },
      ],
    },
    curve: {
      id: 'curve',
      type: 'path',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      subpaths: [
        {
          closed: false,
          points: [
            { x: 0, y: 0, kind: 'smooth' },
            { x: 10, y: 10 },
          ],
        },
      ],
    },
  },
});

describe('vector schema fields', () => {
  it('knows ratio, cap, join and point kind, and keeps them through save and reopen', () => {
    expect(validateDesign(doc())).toEqual([]);
    const reopened = parseDesign(serializeDesign(doc() as unknown as DesignDocument));
    expect(reopened.ok && reopened.document).toEqual(doc());
  });

  it.each([
    ['star', 'ratio', 1.5],
    ['star', 'strokes', [{ paint: { kind: 'solid', color: '#000' }, width: 1, cap: 'flat' }]],
    ['curve', 'subpaths', [{ closed: false, points: [{ x: 0, y: 0, kind: 'sharp' }] }]],
  ])('refuses a bad %s.%s', (id, key, value) => {
    const bad = doc() as unknown as { nodes: Record<string, Record<string, unknown>> };
    (bad.nodes[id] as Record<string, unknown>)[key] = value;
    expect(validateDesign(bad).some((d) => d.severity === 'error')).toBe(true);
  });

  it('covers ratio with the content lock', () => {
    const locked = applyCommands(doc() as unknown as DesignDocument, [
      { type: 'setLocks', id: 'star', locks: { content: true } },
    ]);
    if (!locked.ok) throw new Error(locked.message);
    const edit = applyCommands(locked.document, [
      { type: 'set', id: 'star', props: { ratio: 0.8 } },
    ]);
    expect(!edit.ok && edit.code).toBe('LOCKED');
  });

  it('puts the star ratio back with a content reset', () => {
    const baseline = doc() as unknown as DesignDocument;
    const edited = applyCommands(baseline, [{ type: 'set', id: 'star', props: { ratio: 0.8 } }]);
    if (!edited.ok) throw new Error(edited.message);
    expect(resetCommands(edited.document, baseline, 'star', 'content')).toEqual([
      { type: 'set', id: 'star', props: { ratio: 0.4 } },
    ]);
  });
});
