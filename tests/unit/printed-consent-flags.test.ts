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
  // A comment on what Studio saves write through.
  'canvas/studio/studio-save.ts': [/^ \* .*import or export with `--force`/u],
  'cli-document.ts': [
    /^ {2}' {2}ak-render document (?:restore|recover|export) <id> /u,
    /^ {2}'--confirm': 'confirm',$/u,
  ],
  'document/document-service.ts': [/needs confirm: true \(--confirm\); ask the person first/u],
};

// Match the complete static usage or parser line in its own file only.
// An interpolated command, a concrete target or an extra flag must still fail.
const CANVAS_GRAMMAR: Record<string, readonly string[]> = {
  'canvas/cli/agent.ts': [
    "const SWITCHES: Record<string, string> = { '--once': 'once', '--yes': 'confirm' };",
    "own: [...ARGS, '--proposal', '--revision', '--yes'],",
    "'ak-render canvas apply <file.akdesign> --proposal <id> --revision <r> --yes [--dry-run]',",
    "'ak-render canvas task cancel <file.akdesign> --grant <id> --yes',",
    "'ak-render canvas task merge <file.akdesign> --grant <id> --review <digest> --yes',",
    "'ak-render canvas task rollback <file.akdesign> --grant <id> --revision <merged> --yes',",
    "cancel: ['--yes'],",
    "merge: ['--review', '--yes'],",
    "rollback: ['--revision', '--yes'],",
  ],
  'canvas/cli/cloud.ts': [
    "'ak-render canvas cloud grant <id> <user> <viewer|reviewer|editor> --yes',",
    "'ak-render canvas cloud revoke <id> <user> --yes',",
    ": ['--yes']),",
    "const param = value === '--new' || value === '--yes' ? 'true' : rest[++i];",
    "if (!options.has('--yes')) throw new Usage();",
  ],
};

const carriesConsent = (name: string, line: string): boolean =>
  FLAG.test(line) &&
  !CANVAS_GRAMMAR[name]?.includes(line.trim()) &&
  !KEPT[name]?.some((kept) => kept.test(line));

const sources = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.ts$/u.test(entry.name) && !entry.name.includes('generated') ? [path] : [];
  });

describe('suggested commands', () => {
  it.each([
    ['canvas/cli/cloud.ts', "'ak-render canvas cloud revoke doc-id sam --yes',"],
    [
      'canvas/cli/cloud.ts',
      "suggest('ak-render canvas cloud grant <id> <user> <viewer|reviewer|editor> --yes');",
    ],
    [
      'canvas/cli/agent.ts',
      "'ak-render canvas task cancel <file.akdesign> --grant <id> --yes --force',",
    ],
    [
      'canvas/cli/agent.ts',
      "return 'ak-render canvas task merge ' + file + ' --grant ' + id + ' --review ' + review + ' --yes';",
    ],
    ['canvas/cli/agent.ts', "merge: ['--review', '--yes'], next: 'apply --yes',"],
    ['canvas/agent/tasks.ts', "'ak-render canvas task cancel <file.akdesign> --grant <id> --yes',"],
  ])('detect consent in a suggestion in %s: %s', (file, line) => {
    expect(carriesConsent(file, line)).toBe(true);
  });

  it('carry no consent flag', () => {
    const found = sources(SRC).flatMap((path) => {
      const name = relative(SRC, path).replaceAll('\\', '/');
      return readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => carriesConsent(name, line))
        .map((line) => `${name}: ${line.trim()}`);
    });
    expect(found).toEqual([]);
  });
});
