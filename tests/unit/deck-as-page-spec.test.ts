/** A deck handed to a page-spec command is named as a deck, not repaired into a page. */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { run } from '../../src/cli.js';
import { compile, deck, validate } from '../../src/index.js';
import { handleMcpMessage } from '../../src/mcp-server.js';

const VALID = deck.EXAMPLE_DECK;
const BROKEN = JSON.stringify({ kind: 'deck', version: 1 });
const NOTICE = /slide deck.*--format pptx.*deck\.validateDeck, compileDeck, exportDeckPptx/su;

describe('a deck where a page spec is expected', () => {
  it('fails validate with one truthful diagnostic when the deck is sound', () => {
    const result = validate(VALID, { suggest: true });
    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'SPEC_VALIDATION_ERROR',
        severity: 'error',
        path: '$.kind',
        message: expect.stringMatching(NOTICE),
      }),
    ]);
  });

  it('adds what validateDeck finds', () => {
    const own = deck.validateDeck(BROKEN).diagnostics;
    expect(own.length).toBeGreaterThan(0);
    const [notice, ...rest] = validate(BROKEN).diagnostics;
    expect(notice?.message).toMatch(NOTICE);
    expect(rest).toEqual(own);
  });

  it('refuses to compile it for the same reason', () => {
    expect(() => compile(VALID)).toThrow(NOTICE);
  });

  it('takes it as a deck on the command line, and names the deck commands elsewhere', async () => {
    const invoke = async (argv: string[]) => {
      let text = '';
      const write = (chunk: string) => {
        text += chunk;
      };
      const code = await run(argv, { stdout: write, stderr: write, stdin: () => VALID });
      return { code, text };
    };
    expect((await invoke(['validate', '-'])).code).toBe(0);
    const repair = await invoke(['repair', '-']);
    expect(repair.code).not.toBe(0);
    expect(repair.text).toMatch(/does not work on a deck.*--format pptx/su);
  });

  it('is taken as a deck by the MCP validate and render tools', async () => {
    const room = mkdtempSync(join(tmpdir(), 'deck-mcp-'));
    try {
      for (const [name, extra] of [
        ['validate', {}],
        ['render', { out: 'talk.html' }],
      ] as const) {
        const response = await handleMcpMessage(
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: { spec: VALID, ...extra } },
          },
          { cwd: room, home: room },
        );
        const result = response?.result as { isError?: boolean; content: { text: string }[] };
        expect(result.isError).toBeUndefined();
        expect(result.content[0]?.text).toContain('"slides"');
      }
      expect(readFileSync(join(room, 'talk.html'), 'utf8')).toContain('data-ak-slide');
    } finally {
      rmSync(room, { recursive: true, force: true });
    }
  });

  it('fails MCP validate for a deck that render would refuse to draw', async () => {
    // A design frame inside another block validates, but a slide cannot size it.
    const source = readFileSync(
      new URL('../../fixtures/pages/canvas-frame.yaml', import.meta.url),
      'utf8',
    );
    const { assets, blocks } = parse(source);
    const block = blocks.find((one: { type: string }) => one.type === 'canvas-frame');
    delete block.widgets;
    const frame = { x: 100, y: 100, w: 640, h: 360 };
    const spec = JSON.stringify({
      kind: 'deck',
      version: 1,
      meta: { title: 'Deck' },
      assets,
      slides: [
        {
          layout: 'blank',
          objects: [{ type: 'block', frame, block: { type: 'stack', blocks: [block] } }],
        },
      ],
    });
    expect(deck.validateDeck(spec).ok).toBe(true);
    const response = await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'validate', arguments: { spec } },
      },
      { cwd: tmpdir(), home: tmpdir() },
    );
    const result = response?.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]?.text ?? '')).toMatchObject({ ok: false, kind: 'deck' });
  });

  it('leaves a page with a stray kind field alone', () => {
    const page = {
      kind: 'deck',
      version: 1,
      meta: { title: 'T' },
      blocks: [{ type: 'text', text: 'a' }],
    };
    expect(validate(page).ok).toBe(true);
  });
});
