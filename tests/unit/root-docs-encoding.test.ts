/**
 * Root Markdown files are read by GitHub, npm and agents as UTF-8. A single
 * Latin-1 byte (for example a lone 0xA9 for ©) renders as a replacement
 * character, so every root `.md` must decode as strict UTF-8.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const files = readdirSync(root).filter((name) => name.endsWith('.md'));
const decoder = new TextDecoder('utf-8', { fatal: true });

describe('root Markdown encoding', () => {
  it('finds the root Markdown files', () => {
    expect(files).toContain('THIRD_PARTY_NOTICES.md');
  });

  it.each(files)('%s is valid UTF-8', (name) => {
    const bytes = readFileSync(join(root, name));
    expect(() => decoder.decode(bytes)).not.toThrow();
  });
});
