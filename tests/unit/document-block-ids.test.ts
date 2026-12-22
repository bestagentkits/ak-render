import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { assignBlockIds } from '../../src/document/block-ids.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import type { JsonValue } from '../../src/json.js';
import { materializeIds } from '../../src/spec/block-identity.js';

type Block = { type: string; id?: string; text?: string; title?: string };
type Spec = { version: number; meta: { title: string }; blocks: Block[] };

const text = (value: string): Block => ({ type: 'text', text: value });
const spec = (...blocks: Block[]): Spec => ({ version: 1, meta: { title: 'T' }, blocks });
const identified = (input: Spec, previous?: Spec) =>
  assignBlockIds(
    input as unknown as JsonValue,
    previous as unknown as JsonValue,
  ) as unknown as Spec;
const ids = (input: Spec) => input.blocks.map((block) => block.id);

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('block ids across edits made elsewhere', () => {
  const first = identified(spec(text('Alpha'), text('Beta')));
  const [alpha, beta] = ids(first);

  it('starts from the ids the compiler derives', () => {
    const derived = materializeIds(spec(text('Alpha'), text('Beta'))).spec;
    expect(first).toEqual(derived);
  });

  it('follows the content when a block is inserted, moved or edited', () => {
    const inserted = identified(spec(text('New'), text('Alpha'), text('Beta')), first);
    expect(ids(inserted).slice(1)).toEqual([alpha, beta]);
    expect(ids(inserted)[0]).not.toBe(alpha);
    expect(ids(identified(spec(text('Beta'), text('Alpha')), first))).toEqual([beta, alpha]);
    expect(ids(identified(spec(text('Alpha!'), text('Beta')), first))).toEqual([alpha, beta]);
  });

  it('never gives a removed id to another block', () => {
    const replaced = identified(spec({ type: 'hero', title: 'Hello' }, text('Beta')), first);
    expect(ids(replaced)[0]).not.toBe(alpha);
    const only = identified(spec(text('Beta')), first);
    expect(ids(only)).toEqual([beta]);
  });

  it('keeps them in the history without rewriting the file, and writes them on a save', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ak-docs-ids-'));
    roots.push(root);
    const file = join(root, 'a.yaml');
    const written = `# mine\n${stringify(spec(text('Alpha'), text('Beta')))}`;
    writeFileSync(file, written);
    const store = createFileDocumentStore({ root });
    const id = (await store.list())[0]?.id as string;
    const load = async () => {
      const loaded = await store.load(id);
      if (!loaded.ok) throw new Error(loaded.message);
      return { ...loaded, spec: loaded.document.spec as unknown as Spec };
    };
    const opened = await load();
    expect(ids(opened.spec)).toEqual([alpha, beta]);
    expect(readFileSync(file, 'utf8')).toBe(written);

    const outside = `# mine\n${stringify(spec(text('New'), text('Alpha'), text('Beta')))}`;
    writeFileSync(file, outside);
    expect((await store.list())[0]?.status).toBe('changed');
    const after = await load();
    expect(ids(after.spec).slice(1)).toEqual([alpha, beta]);
    expect(ids(after.spec)[0]).not.toBe(alpha);
    expect(readFileSync(file, 'utf8')).toBe(outside);
    expect((await store.list())[0]?.status).toBe('clean');
    expect((await load()).document.revision.id).toBe(after.document.revision.id);

    const next = structuredClone(after.spec);
    next.blocks.splice(1, 1);
    const saved = await store.save({
      id,
      spec: next,
      baseRevision: after.document.revision.id,
      actor: { kind: 'person' },
    });
    expect(saved.ok).toBe(true);
    const onDisk = parse(readFileSync(file, 'utf8')) as Spec;
    expect(onDisk.blocks.map((block) => block.text)).toEqual(['New', 'Beta']);
    expect(ids(onDisk)[1]).toBe(beta);
    expect(readFileSync(file, 'utf8')).toContain('# mine');
  });
});
