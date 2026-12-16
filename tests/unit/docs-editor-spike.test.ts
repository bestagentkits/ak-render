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
  type InlineRun,
  parseInline,
  projectSpec,
  serializeInline,
} from '../../experiments/docs-editor/src/adapter.js';
import { buildEditable } from '../../experiments/docs-editor/src/editable-export.js';
import { escapeInlineText, escapeText } from '../../src/render/escape.js';
import { compile } from '../../src/render/render.js';

const FIXTURE = new URL('../../experiments/docs-editor/fixtures/small.yaml', import.meta.url);
const load = () => parse(readFileSync(FIXTURE, 'utf8')) as Record<string, never>;
const SENTENCE = 'Đội ngũ đề xuất giữ nguyên ngân sách quý bốn.';
const RICH = '/blocks/1/blocks/1/text';
const MARKED =
  'Chi phí hạ tầng giảm **12%** nhờ chuyển sang `cache` theo vùng. Cấu hình **`edge` mới** áp dụng từ tháng mười.';

/** Runs as the compiler would draw them, one <strong> per strong stretch. */
function renderRuns(runs: InlineRun[]): string {
  let html = '';
  runs.forEach((run, index) => {
    const body = run.code ? `<code>${escapeText(run.text)}</code>` : escapeText(run.text);
    const opens = run.strong && runs[index - 1]?.strong !== true;
    const closes = run.strong && runs[index + 1]?.strong !== true;
    html += `${opens ? '<strong>' : ''}${body}${closes ? '</strong>' : ''}`;
  });
  return html;
}

/** What an editor binding hands back: every prose entry read as runs and written again. */
function throughEditor(entries: Entry[]): EditedEntry[] {
  return entries.map((entry) => {
    if (entry.kind === 'widget' || !entry.inline) return entry;
    const stored = serializeInline(parseInline(entry.text));
    return stored.unsupported.length > 0
      ? { ...entry, unsupported: stored.unsupported }
      : { ...entry, text: stored.text };
  });
}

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
    expect(result.changes[0]?.value.endsWith('từ tháng mười. Thêm câu.')).toBe(true);
  });

  it('keeps the separators and whitespace of paragraphs it did not edit', () => {
    const text = '  A một.\n\n\nB hai.  \n\n \n\nC ba.\n';
    const spec = { version: 1, blocks: [{ type: 'rich-text', text }] } as never;
    const entries = projectSpec(spec);
    expect(entries.map((entry) => (entry.kind === 'widget' ? '' : entry.text))).toEqual([
      'A một.',
      'B hai.',
      'C ba.',
    ]);
    expect(applyEdits(spec, entries).changes).toEqual([]);
    const result = applyEdits(
      spec,
      edit(entries, '/blocks/0/text', () => 'B đã sửa.', 1),
    );
    expect(result.changes.map((change) => change.value)).toEqual([
      '  A một.\n\n\nB đã sửa.  \n\n \n\nC ba.\n',
    ]);
    const simple = { version: 1, blocks: [{ type: 'rich-text', text: 'A\n\n\nB' }] } as never;
    const changed = applyEdits(
      simple,
      edit(projectSpec(simple), '/blocks/0/text', () => 'B2', 1),
    );
    expect(changed.changes[0]?.value).toBe('A\n\n\nB2');
  });
});

describe('docs editor spike: inline marks', () => {
  it('reads prose exactly as escapeInlineText renders it', () => {
    const samples = [
      MARKED,
      'Chi phí hạ tầng giảm nhờ chuyển sang `cache` theo vùng.',
      '**`edge` mới** và **đậm** rồi `mã`',
      '2 ** 8 ** 2 giữ nguyên',
      '`a ** b` trong mã',
      '** không đậm ** và **đậm**',
      'dấu ` lẻ và ` ` trống',
      '**mở mà không đóng',
      '**a `b ** c` d**',
    ];
    for (const sample of samples) {
      expect(renderRuns(parseInline(sample)), sample).toBe(escapeInlineText(sample));
      expect(serializeInline(parseInline(sample)), sample).toEqual({
        text: sample,
        unsupported: [],
      });
    }
    expect(parseInline(MARKED).filter((run) => run.strong || run.code)).toEqual([
      { text: '12%', code: false, strong: true },
      { text: 'cache', code: true, strong: false },
      { text: 'edge', code: true, strong: true },
      { text: ' mới', code: false, strong: true },
    ]);
  });

  it('refuses runs whose markup would not read back the same', () => {
    const plain = (text: string): InlineRun => ({ text, code: false, strong: false });
    expect(
      serializeInline([plain('a '), { text: ' đậm', code: false, strong: true }]).unsupported,
    ).toEqual(['inline-markup']);
    expect(serializeInline([{ text: 'a`b', code: true, strong: false }]).unsupported).toEqual([
      'inline-markup',
    ]);
    expect(serializeInline([plain('gõ **chữ** thường')]).unsupported).toEqual(['inline-markup']);
    expect(serializeInline([plain('a'), { text: 'b', code: false, strong: true }]).text).toBe(
      'a**b**',
    );
  });

  it('marks only fields that render inline markup', () => {
    const entries = projectSpec(load()).filter((entry) => entry.kind !== 'widget');
    expect(entries.filter((entry) => !entry.inline).map((entry) => entry.ref)).toEqual([
      '/blocks/0/title', // hero title: escapeText, no marks
    ]);
  });

  it('round-trips a paragraph with bold and code spans byte for byte when a sentence next to it changes', () => {
    const spec = load();
    const entries = throughEditor(projectSpec(spec));
    expect(applyEdits(spec, entries).changes).toEqual([]);

    // Edit the paragraph before the marked one.
    const before = applyEdits(
      spec,
      edit(entries as Entry[], RICH, (old) => old.replace('Đà Nẵng.', 'Đà Nẵng và Huế.'), 0),
    );
    expect(before.refusals).toEqual([]);
    expect(before.changes[0]?.value).toBe(
      `Tăng trưởng đến chủ yếu từ khách hàng doanh nghiệp ở Hà Nội và Đà Nẵng và Huế.\n\n${MARKED}`,
    );

    // Edit the plain sentence inside the marked paragraph, through runs.
    const runs = parseInline(MARKED);
    const last = runs[runs.length - 1] as InlineRun;
    runs[runs.length - 1] = { ...last, text: last.text.replace('tháng mười.', 'tháng mười một.') };
    const stored = serializeInline(runs);
    expect(stored.unsupported).toEqual([]);
    const inside = applyEdits(
      spec,
      edit(entries as Entry[], RICH, () => stored.text, 1),
    );
    expect(inside.refusals).toEqual([]);
    expect(diffPaths(spec, inside.spec)).toEqual([RICH]);
    expect(inside.changes[0]?.value).toBe(
      `Tăng trưởng đến chủ yếu từ khách hàng doanh nghiệp ở Hà Nội và Đà Nẵng.\n\n${MARKED.replace('tháng mười.', 'tháng mười một.')}`,
    );
    const html = compile(inside.spec).html;
    expect(html).toContain('<strong>12%</strong>');
    expect(html).toContain('<strong><code>edge</code> mới</strong>');
  });

  it('keeps the original bytes when an editor rewrites markup to the same runs', () => {
    const spec = { version: 1, blocks: [{ type: 'text', text: '**a****b** c' }] } as never;
    const entries = projectSpec(spec);
    const merged = edit(
      entries,
      '/blocks/0/text',
      () => serializeInline(parseInline('**a****b** c')).text,
    );
    expect((merged[0] as { text: string }).text).toBe('**ab** c');
    expect(applyEdits(spec, merged).changes).toEqual([]);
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
