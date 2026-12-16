// Feasibility spike for the offline document editor (#217, ADR 0007): the
// library-neutral Page Spec projection must write back only the text a
// person changed and refuse anything it cannot store. The browser half
// (BlockNote and Tiptap from file://) lives in experiments/docs-editor.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  applyEdits,
  type EditedEntry,
  type Entry,
  projectSpec,
} from '../../experiments/docs-editor/src/adapter.js';
import { buildEditable } from '../../experiments/docs-editor/src/editable-export.js';
import { compile } from '../../src/render/render.js';

const FIXTURE = new URL('../../experiments/docs-editor/fixtures/small.yaml', import.meta.url);
const load = () => parse(readFileSync(FIXTURE, 'utf8')) as Record<string, never>;
const SENTENCE = 'Đội ngũ đề xuất giữ nguyên ngân sách quý bốn.';

/** Leaf paths whose values differ. */
function diffPaths(a: unknown, b: unknown, path = ''): string[] {
  if (isDeepStrictEqual(a, b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap((key) =>
      diffPaths(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${path}/${key}`,
      ),
    );
  }
  return [path];
}

function edit(
  entries: Entry[],
  ref: string,
  text: (old: string) => string,
  part = 0,
): EditedEntry[] {
  return entries.map((entry) =>
    entry.kind !== 'widget' && entry.ref === ref && entry.part === part
      ? { ...entry, text: text(entry.text) }
      : entry,
  );
}

describe('docs editor spike: Page Spec projection', () => {
  it('projects prose as editable entries and every other block as one opaque widget', () => {
    const entries = projectSpec(load());
    const widgets = entries.filter((entry) => entry.kind === 'widget').map((entry) => entry.ref);
    expect(widgets).toEqual([
      '/blocks/1/blocks/2', // kpi
      '/blocks/2/blocks/0', // chart
      '/blocks/3/blocks/0', // checklist
      '/blocks/4', // tabs with a binding and a nested slot
    ]);
    const richText = entries.filter((entry) => entry.ref === '/blocks/1/blocks/1/text');
    expect(richText).toHaveLength(2);
  });

  it('saves an unedited document as the identical spec and identical bytes', () => {
    const spec = load();
    const result = applyEdits(spec, projectSpec(spec));
    expect(result.refusals).toEqual([]);
    expect(result.changes).toEqual([]);
    expect(result.spec).toEqual(spec);
    expect(compile(result.spec).hash).toBe(compile(spec).hash);
  });

  it('changes only the edited sentence and keeps IDs, props, bindings and nested slots', () => {
    const spec = load();
    const entries = projectSpec(spec);
    const result = applyEdits(
      spec,
      edit(entries, '/blocks/1/blocks/0/text', (old) =>
        old.replace(SENTENCE, 'Đội ngũ đề xuất tăng ngân sách.'),
      ),
    );
    expect(result.refusals).toEqual([]);
    expect(diffPaths(spec, result.spec)).toEqual(['/blocks/1/blocks/0/text']);
    const before = compile(spec);
    const after = compile(result.spec);
    expect(after.ir.nodes.map((node) => node.id)).toEqual(before.ir.nodes.map((node) => node.id));
    const changed = after.ir.nodes.filter(
      (node, index) => !isDeepStrictEqual(node, before.ir.nodes[index]),
    );
    expect(changed.map((node) => node.id)).toEqual(['ket-luan']);
    for (const marker of ['ak-edit', 'ProseMirror', 'blocknote', 'tiptap']) {
      expect(after.html).not.toContain(marker);
    }
  });

  it('rewrites a multi-paragraph field only when one of its paragraphs changed', () => {
    const spec = load();
    const result = applyEdits(
      spec,
      edit(projectSpec(spec), '/blocks/1/blocks/1/text', (old) => `${old} Thêm câu.`, 1),
    );
    expect(result.changes.map((change) => change.path)).toEqual(['/blocks/1/blocks/1/text']);
    expect(result.changes[0]?.value.split('\n\n')).toHaveLength(2);
    expect(result.changes[0]?.value.endsWith('theo vùng. Thêm câu.')).toBe(true);
  });

  it('refuses what it cannot store instead of dropping it', () => {
    const spec = load();
    const entries = projectSpec(spec);
    const cases: [EditedEntry[], string][] = [
      [entries.filter((entry) => entry.ref !== '/blocks/4'), 'BLOCK_REMOVED'],
      [[...entries.slice(1), ...entries.slice(0, 1)], 'BLOCK_MOVED'],
      [[...entries, { ref: undefined, text: 'Đoạn mới' }], 'UNMAPPED_BLOCK'],
      [
        entries.map((entry, index) =>
          index === 0 && entry.kind !== 'widget' ? { ...entry, unsupported: ['bold'] } : entry,
        ),
        'UNSUPPORTED_CONTENT',
      ],
    ];
    for (const [edited, code] of cases) {
      const result = applyEdits(spec, edited);
      expect(result.refusals.map((refusal) => refusal.code)).toContain(code);
      expect(result.spec).toBe(spec);
      expect(result.changes).toEqual([]);
    }
  });
});

describe('docs editor spike: editable export', () => {
  it('adds only its own nonces to the page policy and keeps the static page readable', () => {
    const spec = load();
    const html = compile(spec).html;
    const editable = buildEditable(html, spec, { css: '.x{}', js: 'void 0;</script>' });
    const policy = (doc: string) =>
      (doc.match(/Content-Security-Policy" content="([^"]*)"/u)?.[1] ?? '').replaceAll(
        '&#39;',
        "'",
      );
    const was = policy(html).split('; ');
    const now = policy(editable).split('; ');
    expect(now.filter((directive) => !was.includes(directive)).map((d) => d.split(' ')[0])).toEqual(
      ['style-src', 'script-src'],
    );
    expect(policy(editable)).not.toMatch(/unsafe/u);
    expect(now).toContain("connect-src 'none'");
    expect(editable.startsWith(html.slice(0, html.indexOf('<meta http-equiv')))).toBe(true);
    expect(editable).toContain(html.slice(html.indexOf('<body'), html.lastIndexOf('</body>')));
    expect(editable).not.toContain('void 0;</script>');
  });
});
