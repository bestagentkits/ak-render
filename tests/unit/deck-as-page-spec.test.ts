/** A deck handed to a page-spec command is named as a deck, not repaired into a page. */

import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { compile, deck, validate } from '../../src/index.js';
import { handleMcpMessage } from '../../src/mcp-server.js';

const VALID = deck.EXAMPLE_DECK;
const BROKEN = JSON.stringify({ kind: 'deck', version: 1 });
const NOTICE = /slide deck.*no web player and no PowerPoint export.*deck\.validateDeck/su;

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

  it('says so from validate and compile on the command line', async () => {
    for (const argv of [['validate', '-'], ['-']]) {
      let text = '';
      const write = (chunk: string) => {
        text += chunk;
      };
      const code = await run(argv, { stdout: write, stderr: write, stdin: () => VALID });
      expect(code).toBe(1);
      expect(text).toMatch(NOTICE);
      expect(text).not.toContain('blocks');
    }
  });

  it('says so from the MCP validate and render tools', async () => {
    for (const [name, extra] of [
      ['validate', {}],
      ['render', { out: 'deck-refused.html' }],
    ] as const) {
      const response = await handleMcpMessage(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: { spec: VALID, ...extra } },
        },
        { cwd: tmpdir(), home: tmpdir() },
      );
      const result = response?.result as { content: { text: string }[] } | undefined;
      expect(result?.content.map((part) => part.text).join('\n')).toMatch(NOTICE);
    }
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
