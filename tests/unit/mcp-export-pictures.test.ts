/**
 * What `export` with `show: true` puts in its reply. The browser is stood in
 * for by a writer of PNG headers, so the limits are checked without one.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { handleMcpMessage } from '../../src/mcp-server.js';

const slide = { width: 1280, height: 720, bytes: 100, count: 12 };

vi.mock('../../src/export/page-export.js', async (original) => ({
  ...(await original<typeof import('../../src/export/page-export.js')>()),
  exportPage: async (options: { out: string; deck?: boolean }) => {
    const png = Buffer.alloc(slide.bytes);
    png.writeUInt32BE(slide.width, 16);
    png.writeUInt32BE(slide.height, 20);
    const count = options.deck ? slide.count : 1;
    const files = Array.from({ length: count }, (_, index) =>
      options.deck ? options.out.replace('.png', `-${index + 1}.png`) : options.out,
    );
    for (const file of files) writeFileSync(file, png);
    return {
      format: 'png',
      out: options.out,
      bytes: slide.bytes * count,
      missingAssets: 0,
      blockedRequests: 0,
      ...(options.deck ? { deck: { files, slides: count, stills: 0 } } : {}),
    };
  },
}));

const workspace = mkdtempSync(join(tmpdir(), 'ak-render-pictures-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const DECK = `kind: deck\nversion: 1\nmeta: { title: Plan }\nslides:\n${'  - layout: title-content\n    objects:\n      - { type: text, slot: title, text: Hi }\n'.repeat(12)}`;
const PAGE = 'version: 1\nmeta: {title: P}\nblocks:\n  - type: text\n    text: hi\n';

async function show(args: Record<string, unknown>) {
  const response = await handleMcpMessage(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'export',
        arguments: { format: 'png', out: 'out.png', show: true, ...args },
      },
    },
    { cwd: workspace, home: workspace },
  );
  const result = response?.result as {
    content: { type: string; text?: string; mimeType?: string }[];
  };
  return {
    reply: JSON.parse(result.content[0]?.text ?? ''),
    images: result.content.slice(1),
  };
}

describe('pictures in an export reply', () => {
  it('attaches the page', async () => {
    const { reply, images } = await show({ spec: PAGE });
    expect(reply.shown).toEqual([1]);
    expect(images).toEqual([expect.objectContaining({ type: 'image', mimeType: 'image/png' })]);
  });

  it('attaches at most eight slides and names the rest', async () => {
    const { reply, images } = await show({ spec: DECK });
    expect(images).toHaveLength(8);
    expect(reply.notShown).toHaveLength(4);
    expect(reply.files).toHaveLength(12);
  });

  it('attaches the slides asked for', async () => {
    const { reply } = await show({ spec: DECK, slides: [11, 40] });
    expect(reply.shown).toEqual([11]);
    expect(reply.notShown).toEqual(['40: there are 12']);
  });

  it('attaches a slide asked for twice once', async () => {
    const { reply, images } = await show({ spec: DECK, slides: [2, 9, 2, 2, 2] });
    expect(reply.shown).toEqual([2, 9]);
    expect(images).toHaveLength(2);
  });

  it('refuses "slides" that would be ignored', async () => {
    const response = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'export',
          arguments: { format: 'png', out: 'out.png', spec: DECK, slides: [2] },
        },
      },
      { cwd: workspace, home: workspace },
    );
    expect(JSON.stringify(response)).toContain('add show: true');
  });

  it('leaves out a picture too large to read', async () => {
    slide.height = 9000;
    const { reply, images } = await show({ spec: PAGE });
    slide.height = 720;
    expect(images).toHaveLength(0);
    expect(reply.notShown[0]).toContain('smaller width');
  });
});
