import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runExport } from '../../src/canvas/cli/export.js';
import type { CanvasIoCliFlags } from '../../src/canvas/io/command.js';
import { CANVAS_IO_LIMITS } from '../../src/canvas/io/limits.js';
import { compileEditableCanvas } from '../../src/canvas/offline/compile.js';
import { checkSize, localDesign, nativeSource } from '../../src/canvas/offline/file.js';
import { pack } from '../../src/canvas/offline/pack.js';
import { serializeDesign } from '../../src/design/serialize.js';
import { board, fontAsset } from './canvas-export-fixtures.js';
import { postcard } from './canvas-offline-fixtures.js';

describe('opt-in editable Canvas HTML', () => {
  it('keeps the whole native design and original font bytes while carrying a browser-readable font', () => {
    const design = postcard();
    const original = serializeDesign(design);
    const payload = pack(design);
    const local = localDesign(payload);
    expect(local.assets?.brand?.data).not.toBe(design.assets?.brand?.data);
    expect(nativeSource(design, serializeDesign(local))).toBe(original);
    expect(serializeDesign(design)).toBe(original);
    const copy = compileEditableCanvas(design);
    expect(copy.html).toContain('ak-canvas-source');
    expect(copy.html).toContain('PRIVATE PRESS NOTE');
    expect(copy.html).toContain('data:image/svg+xml;base64,');
    expect(copy.html).toContain('sha256-');
    expect(copy.bytes).toBe(Buffer.byteLength(copy.html));
    expect(compileEditableCanvas(postcard()).html).toBe(copy.html);
    expect(copy.bytes).toBeLessThanOrEqual(CANVAS_IO_LIMITS.documentBytes);
  });

  it('escapes authored closing tags and leaves no executable source in markup', () => {
    const text = '</script><script>throw new Error("unexpected")</script>';
    const copy = compileEditableCanvas(
      board([{ type: 'text', id: 'words', text, x: 0, y: 0, width: 180, height: 90 }], {
        name: text,
      }),
    );
    expect(copy.html).not.toContain(text);
    // The self-contained writer carries its own opening tags as strings.
    // Only the two real tags are allowed to close in this file.
    expect(copy.html.match(/<\/script>/giu)).toHaveLength(2);
    const raw =
      /<script type="application\/json" id="ak-canvas-source">(.+?)<\/script>/u.exec(
        copy.html,
      )?.[1] ?? '';
    expect(JSON.parse(JSON.parse(raw).source).nodes.words.text).toBe(text);
  });

  it('refuses missing or restricted fonts, unresolved pictures and an oversized output', () => {
    const words = {
      type: 'text',
      id: 'words',
      x: 0,
      y: 0,
      width: 140,
      height: 35,
      text: 'abc',
      textStyle: { fontFamily: 'Unlisted' },
    };
    expect(() => compileEditableCanvas(board([words]))).toThrow(/Unlisted/);
    expect(() => compileEditableCanvas(board([], { assets: { secret: fontAsset(4) } }))).toThrow(
      /cannot be embedded/,
    );
    const missing = { mime: 'image/png', size: 100, sha256: 'a'.repeat(64) };
    expect(() => compileEditableCanvas(board([], { assets: { photo: missing } }))).toThrow(
      /bytes for asset photo/,
    );
    expect(() => checkSize(CANVAS_IO_LIMITS.documentBytes)).not.toThrow();
    expect(() => checkSize(CANVAS_IO_LIMITS.documentBytes + 1)).toThrow(/64 MiB/);
  });

  it('requires an explicit format, keeps publication clean and never overwrites on refusal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'canvas-offline-'));
    const path = join(dir, 'card.akdesign');
    const copy = join(dir, 'card.editable.html');
    const clean = join(dir, 'card.html');
    const original = serializeDesign(postcard());
    writeFileSync(path, original);
    const run = async (flags: Partial<CanvasIoCliFlags> = {}, extra: string[] = []) => {
      let out = '';
      const code = await runExport(
        [path, ...extra],
        {
          stdout: (s) => {
            out += s;
          },
          stderr: (s) => {
            out += s;
          },
        },
        { json: true, format: 'editable-html', ...flags },
      );
      return { code, ...JSON.parse(out) };
    };
    try {
      expect(await run({ dryRun: true })).toMatchObject({
        code: 0,
        format: 'editable-html',
        dryRun: true,
        output: copy,
      });
      expect(existsSync(copy)).toBe(false);
      expect(await run({ frame: 'board' })).toMatchObject({ code: 2, error: { code: 'USAGE' } });
      expect(await run({ out: path }, ['--force'])).toMatchObject({ code: 2 });
      expect(await run({}, ['--include-history'])).toMatchObject({ code: 2 });
      expect(await run()).toMatchObject({
        code: 0,
        format: 'editable-html',
        warnings: expect.arrayContaining([expect.objectContaining({ code: 'EDITABLE_HTML' })]),
      });
      const first = readFileSync(copy, 'utf8');
      expect(first).toBe(compileEditableCanvas(postcard()).html);
      expect(await run()).toMatchObject({ code: 1, error: { code: 'OUTPUT_EXISTS' } });
      expect(await run({ format: undefined, out: clean })).toMatchObject({
        code: 0,
        format: 'html',
      });
      const page = readFileSync(clean, 'utf8');
      expect(page).not.toMatch(/ak-canvas-|akdesign|PRIVATE PRESS NOTE|press-private|<script\b/i);
      expect(page).toContain('Mùa vàng');
      expect(await run({ format: 'html', out: clean }, ['--force'])).toMatchObject({
        code: 0,
        format: 'html',
      });
      expect(readFileSync(clean, 'utf8')).toBe(page);
      expect(readFileSync(path, 'utf8')).toBe(original);
      writeFileSync(path, serializeDesign(board([], { assets: { secret: fontAsset(4) } })));
      expect(await run({}, ['--force'])).toMatchObject({
        code: 1,
        error: { code: 'EDITABLE_HTML' },
      });
      expect(readFileSync(copy, 'utf8')).toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
