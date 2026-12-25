/**
 * A command that is suggested never carries the person's consent: the flag is
 * theirs to add once the tool has asked. The source is read, so a new message
 * is held to it too.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '../../src');
const FLAG = /--(?:overwrite|confirm|force|yes)(?![\w-])/u;

/** Usage lines, the flag table and the explanations that were already printed. */
const KEPT: Record<string, RegExp[]> = {
  'cli-docs.ts': [
    /docs restore <path\|id> <revision> \[--root <folder>\] \[--overwrite\]/u,
    /Ask the person: the same restore with --overwrite/u,
    /^ {2}(?:pull|export): '(?:pull|export) <id> --out /u,
  ],
  'cli-docs-cloud.ts': [/ask the person before replacing it with --overwrite/u],
  // Canvas usage lines, and the reading of a flag the person typed.
  'canvas/cli/export.ts': [/'ak-render canvas export </u, /readArgs\(|options\.has\('--force'\)/u],
  'canvas/cli/import.ts': [/'ak-render canvas import </u, /readArgs\(|options\.has\('--force'\)/u],
  'canvas/cli/library.ts': [
    /'ak-render canvas library /u,
    /\['--force'\] : \[\]|options\.has\('--force'\)/u,
  ],
  'canvas/agent/service.ts': [/needs confirm: true \(--yes on the command line\)/u],
  'canvas/cli/agent.ts': [
    /^const SWITCHES: /u,
    /^ {4}own: \[\.\.\.ARGS, '--proposal', '--revision', '--yes'\],$/u,
    /'ak-render canvas apply </u,
  ],
  // A comment on what Studio saves write through.
  'canvas/studio/studio-save.ts': [/^ \* .*import or export with `--force`/u],
  'cli-document.ts': [
    /^ {2}' {2}ak-render document (?:restore|recover|export) <id> /u,
    /^ {2}'--confirm': 'confirm',$/u,
  ],
  'document/document-service.ts': [/needs confirm: true \(--confirm\); ask the person first/u],
};

const sources = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.ts$/u.test(entry.name) && !entry.name.includes('generated') ? [path] : [];
  });

describe('suggested commands', () => {
  it('carry no consent flag', () => {
    const found = sources(SRC).flatMap((path) => {
      const name = relative(SRC, path).replaceAll('\\', '/');
      return readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => FLAG.test(line) && !KEPT[name]?.some((kept) => kept.test(line)))
        .map((line) => `${name}: ${line.trim()}`);
    });
    expect(found).toEqual([]);
  });
});
