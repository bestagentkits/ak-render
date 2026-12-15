import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../..', import.meta.url));
const corpusDir = join(root, 'fixtures/editorial-rubric/corpus');

/** Every `story` block anywhere in the spec: top level, sections and layout regions. */
function stories(node: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(node)) return node.flatMap(stories);
  if (node === null || typeof node !== 'object') return [];
  const record = node as Record<string, unknown>;
  const own = record.type === 'story' ? [record] : [];
  return [...own, ...Object.values(record).flatMap(stories)];
}

/** The axis table in docs/audit-ui.md: spec name to its Stories and Photos columns. */
function documentedAxes(): Map<string, { stories: number; photos: number }> {
  const doc = readFileSync(join(root, 'docs/audit-ui.md'), 'utf8');
  const rows = new Map<string, { stories: number; photos: number }>();
  for (const line of doc.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim());
    const name = /^`([a-z0-9-]+)`$/u.exec(cells[1] ?? '')?.[1];
    if (name === undefined || cells.length < 9) continue;
    rows.set(name, { stories: Number(cells[5]), photos: Number(cells[6]) });
  }
  return rows;
}

const specs = readdirSync(corpusDir)
  .filter((file) => file.endsWith('.yaml'))
  .map((file) => file.replace(/\.yaml$/u, ''))
  .sort();

describe('editorial report corpus', () => {
  const axes = documentedAxes();

  it('documents every corpus spec, and only those, in the axis table', () => {
    expect(specs).toHaveLength(12);
    expect([...axes.keys()].sort()).toEqual(specs);
  });

  for (const name of specs) {
    it(`${name} has the stories and photos its table row states`, () => {
      const spec = parse(readFileSync(join(corpusDir, `${name}.yaml`), 'utf8')) as unknown;
      const found = stories(spec);
      const photos = found.filter((story) => typeof story.image === 'string').length;
      expect({ stories: found.length, photos }).toEqual(axes.get(name));
      // A file named for its story count keeps it.
      const named = /-(\d+)-stories$/u.exec(name)?.[1];
      if (named !== undefined) expect(found.length).toBe(Number(named));
    });
  }
});
