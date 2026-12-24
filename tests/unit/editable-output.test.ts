import { describe, expect, it } from 'vitest';
import { EDITOR_RUNTIME, TIPTAP_VERSION } from '../../src/editor/editor-runtime.generated.js';
import { compile } from '../../src/render/render.js';
import { builtinThemeCatalog, parsePresetDocument } from '../../src/theme/theme-catalog.js';
import { reportSpec } from './document-fixtures.js';

function cspOf(html: string): string {
  return (/Content-Security-Policy" content="([^"]+)"/u.exec(html)?.[1] ?? '').replaceAll(
    '&#39;',
    "'",
  );
}

function editSource(html: string): unknown {
  const match = /<script type="application\/json" id="ak-edit-source">([\s\S]*?)<\/script>/u.exec(
    html,
  );
  if (match?.[1] === undefined) throw new Error('no edit source');
  return JSON.parse(match[1]);
}

describe('editable output', () => {
  it('warns that a live preview frame ignores editable', () => {
    const preview = compile(reportSpec(), {
      editable: true,
      livePreview: { enter: [], change: [] },
    });
    expect(preview.html).not.toContain('ak-edit-source');
    expect(preview.warnings).toContainEqual(
      expect.objectContaining({
        severity: 'warning',
        path: '$',
        details: { option: 'editable', reason: 'live-preview' },
      }),
    );
    const plain = compile(reportSpec(), { livePreview: { enter: [], change: [] } });
    expect(plain.warnings.some((warning) => warning.details?.option === 'editable')).toBe(false);
  });

  it('leaves an ordinary page without any editor byte', () => {
    const html = compile(reportSpec()).html;
    expect(html).not.toContain('ak-edit-source');
    expect(html).not.toContain('Tiptap');
    expect(html).not.toContain('.ak-ed-bar');
    expect(compile(reportSpec(), { editable: false }).html).toBe(html);
  });

  it('embeds the spec with materialized ids and the bundled editor', () => {
    const result = compile(reportSpec(), { editable: true });
    const source = editSource(result.html) as { blocks: { id?: string }[] };
    expect(source.blocks.every((block) => typeof block.id === 'string')).toBe(true);
    expect(source.blocks[2]?.id).toBe('snippet');
    expect(result.html).toContain(`Tiptap ${TIPTAP_VERSION}`);
    expect(result.html).toContain(EDITOR_RUNTIME.slice(0, 200));
    // The static page is still the whole content for no-JS readers and print.
    expect(result.html).toContain('id="ak-main-content"');
    expect(result.html).toContain('Báo cáo quý 3');
  });

  it('carries a deterministic document identity, or the one it is given', () => {
    const identity = (html: string) =>
      JSON.parse(
        /<script type="application\/json" id="ak-edit-document">([\s\S]*?)<\/script>/u.exec(
          html,
        )?.[1] ?? 'null',
      );
    const first = identity(compile(reportSpec(), { editable: true }).html);
    expect(first.id).toMatch(/^doc-[a-z0-9]{14}$/u);
    expect(identity(compile(reportSpec(), { editable: true }).html)).toEqual(first);
    expect(
      identity(compile(reportSpec(), { editable: true, documentId: 'doc-kept' }).html),
    ).toEqual({
      id: 'doc-kept',
    });
    expect(() => compile(reportSpec(), { editable: true, documentId: 'Bad ID' })).toThrow(
      /documentId/u,
    );
    expect(compile(reportSpec()).html).not.toContain('ak-edit-document');
    // A document id only matters to an editable page.
    expect(compile(reportSpec(), { documentId: 'doc-kept' }).html).toBe(compile(reportSpec()).html);
  });

  it('carries an inert compiler and opted-in history only when given', () => {
    const plain = compile(reportSpec(), { editable: true }).html;
    expect(plain).not.toContain('id="ak-edit-compiler"');
    expect(plain).not.toContain('id="ak-edit-history"');
    const withCompiler = compile(reportSpec(), {
      editable: true,
      editorCompiler: 'globalThis.x = 1;',
      editableHistory: { format: 'ak-history/1', documentId: 'doc-a', snapshots: [], assets: {} },
      theme: 'newspaper',
    }).html;
    expect(withCompiler).toContain(
      '<script type="text/plain" id="ak-edit-compiler">globalThis.x = 1;</script>',
    );
    expect(withCompiler).toContain(
      '<script type="application/json" id="ak-edit-history">{"format"',
    );
    expect(withCompiler).toMatch(
      /id="ak-edit-document">\{"id":"doc-[a-z0-9]+","theme":"newspaper"\}/u,
    );
    expect(() =>
      compile(reportSpec(), { editable: true, editorCompiler: 'a="</script>"' }),
    ).toThrow(/<\/script/u);
    // None of it reaches an ordinary page.
    expect(
      compile(reportSpec(), { editorCompiler: 'globalThis.x = 1;', editableHistory: {} }).html,
    ).toBe(compile(reportSpec()).html);
  });

  it('is deterministic and keeps the nonce-only policy', () => {
    const first = compile(reportSpec(), { editable: true });
    const second = compile(reportSpec(), { editable: true });
    expect(second.html).toBe(first.html);
    const csp = cspOf(first.html);
    expect(csp).toMatch(/script-src 'nonce-ak[0-9a-z]+'/u);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain('unsafe');
    expect(first.html).not.toMatch(/<script[^>]+src=/u);
  });

  it('gives a page with no other runtime the editor script', () => {
    const spec = { version: 1, meta: { title: 'Plain' }, blocks: [{ type: 'text', text: 'Hi' }] };
    const plain = compile(spec, { themeToggle: false });
    expect(cspOf(plain.html)).toContain("script-src 'none'");
    const editable = compile(spec, { themeToggle: false, editable: true });
    expect(cspOf(editable.html)).toMatch(/script-src 'nonce-/u);
    expect(editSource(editable.html)).toMatchObject({ blocks: [{ type: 'text', text: 'Hi' }] });
  });

  it('cannot close the source element from spec text', () => {
    const spec = {
      version: 1,
      meta: { title: '</script><script>alert(1)</script>' },
      blocks: [{ type: 'text', text: 'a </script> b \u2028 c' }],
    };
    const html = compile(spec, { editable: true }).html;
    const source = /id="ak-edit-source">([\s\S]*?)<\/script>/u.exec(html)?.[1] ?? '';
    expect(source).not.toContain('<');
    expect(editSource(html)).toMatchObject({
      meta: { title: '</script><script>alert(1)</script>' },
      blocks: [{ text: 'a </script> b \u2028 c' }],
    });
  });

  it('carries custom presets as typed data, without their path, and leaves built-ins out', () => {
    const catalog = builtinThemeCatalog();
    catalog.entries['acme-brand'] = parsePresetDocument(
      { name: 'acme-brand', extends: 'editorial', tokens: { 'color-accent': '#c2410c' } },
      { origin: 'file', file: '/home/someone/themes/acme-brand.yaml' },
    );
    const spec = { ...(reportSpec() as Record<string, unknown>), theme: { preset: 'acme-brand' } };
    const html = compile(spec, { editable: true, themeCatalog: catalog }).html;
    const identity = JSON.parse(/id="ak-edit-document">([^<]*)</u.exec(html)?.[1] ?? '{}') as {
      themes?: unknown[];
    };
    expect(identity.themes).toEqual([
      {
        name: 'acme-brand',
        version: 1,
        description: 'Custom theme preset.',
        extends: 'editorial',
        tokens: { 'color-accent': '#c2410c' },
        dark: {},
      },
    ]);
    expect(html).not.toContain('/home/someone');
    // A built-in theme needs nothing extra.
    const plain = compile(reportSpec(), { editable: true }).html;
    expect(/id="ak-edit-document">[^<]*themes/u.test(plain)).toBe(false);
    // An ordinary page carries none of it.
    expect(compile(spec, { themeCatalog: catalog }).html).not.toContain('ak-edit-document');
  });
});
