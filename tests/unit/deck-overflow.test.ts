import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import type { RenderError } from '../../src/errors.js';
import { blockDeck, exampleBlock } from '../helpers/deck-blocks.js';

function findings(deck: unknown): { rule: unknown; severity: string }[] {
  try {
    compileDeck(deck);
    return [];
  } catch (error) {
    const found = (error as RenderError).details?.diagnostics as
      | { severity: string; details?: { rule?: string } }[]
      | undefined;
    return (found ?? []).map((d) => ({ rule: d.details?.rule, severity: d.severity }));
  }
}

const cramped = blockDeck(exampleBlock('timeline', 'long'));
const table = {
  kind: 'deck',
  version: 1,
  meta: { title: 'Rows' },
  slides: [
    {
      id: 'a',
      layout: 'title-content',
      objects: [
        { type: 'text', text: 'Title' },
        {
          type: 'table',
          columns: ['Service', 'Owner'],
          rows: Array.from({ length: 30 }, (_, i) => [`api-${i}`, 'Lan']),
        },
      ],
    },
  ],
};

describe('content a slide would clip', () => {
  it.each([
    ['a long timeline block', cramped, 'deck/block-overflow'],
    ['a long table', table, 'deck/table-overflow'],
  ])('is an error for %s', (_, deck, rule) => {
    expect(() => compileDeck(deck)).toThrow(/clipped/u);
    expect(findings(deck)).toContainEqual({ rule, severity: 'error' });
  });

  it('is a warning only when asked for', () => {
    const result = compileDeck(cramped, { allowOverflow: true });
    expect(result.diagnostics.map((d) => d.severity)).toEqual(['warning']);
  });

  it.each(['dialog', 'calendar', 'chart'])('refuses a %s block with a reason', (type) => {
    const block =
      type === 'dialog'
        ? { type, title: 'T', text: 'hi' }
        : type === 'calendar'
          ? { type, month: '2026-03' }
          : { type, kind: 'bar', labels: ['a'], series: [{ label: 'x', values: [1] }] };
    expect(() => compileDeck(blockDeck(block), { allowOverflow: true })).toThrow(
      /no static form that fits a slide/u,
    );
  });

  it('refuses such a block inside a container too', () => {
    const inside = { type: 'stack', blocks: [{ type: 'search', label: 'Find', target: 'x' }] };
    expect(() => compileDeck(blockDeck(inside))).toThrow();
  });

  it('draws a short widget large', () => {
    const { html } = compileDeck(blockDeck(exampleBlock('list', 'small')));
    expect(html).toContain('.ak-widget{zoom:1.5}');
  });

  it('fails render and validate on the command line, unless overflow is allowed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ak-deck-'));
    try {
      const file = join(dir, 'deck.json');
      const out = join(dir, 'deck.html');
      writeFileSync(file, JSON.stringify(table));
      const errors: string[] = [];
      const io = { stdout: () => {}, stderr: (text: string) => void errors.push(text) };
      expect(run([file, '--out', out], io)).toBe(1);
      expect(existsSync(out)).toBe(false);
      expect(errors.join('')).toMatch(/error: slides\[0\]/u);
      expect(run(['validate', file], io)).toBe(1);
      expect(run([file, '--out', out, '--allow-overflow'], io)).toBe(0);
      expect(existsSync(out)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
