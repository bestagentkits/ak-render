/**
 * What Docs Studio and `docs export`, which work on pages, say to run for a
 * deck. Every command takes full paths, so it runs from any folder.
 */

import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import {
  documentStep,
  editSteps,
  exportStep,
  notForDecks,
  renderStep,
  validateStep,
} from '../../cli-deck-steps.js';
import { validateDeck } from '../../deck/validate.js';
import type { FileDocumentInfo } from '../../document/file-store.js';

/** A deck that opens: see it, change it, render it. */
export function deckSteps(root: string, info: FileDocumentInfo, title: string): string[] {
  return [
    ...editSteps(root, info.id, Math.max(info.headRevision, 1), title),
    renderStep(join(root, info.path)),
  ];
}

/** The revision before the unreadable one, written out under a free name. */
function readableStep(root: string, info: FileDocumentInfo): string {
  const stem = info.path.slice(0, info.path.length - extname(info.path).length);
  let out = `${stem}-readable.yaml`;
  for (let n = 2; existsSync(join(root, out)); n += 1) out = `${stem}-readable-${n}.yaml`;
  const revision = String(Math.max(info.headRevision - 1, 1));
  return documentStep(root, ['export', info.id, '--revision', revision, '--out', out]);
}

/** A deck with something wrong: the commands that show it or mend it, in order. */
export function deckRepairSteps(root: string, info: FileDocumentInfo): string[] {
  if (info.blocked !== undefined) return [];
  const head = String(info.headRevision);
  if (info.status === 'damaged') {
    const recover = documentStep(root, ['recover', info.id]);
    // Recovering records the file, so a lost or broken one comes first.
    if (info.file === 'invalid') return [validateStep(join(root, info.path)), recover];
    if (info.file === 'missing') return [readableStep(root, info), recover];
    return [recover];
  }
  if (info.status === 'missing') {
    const words = ['restore', info.id, '--revision', head, '--base', head];
    return [documentStep(root, words)];
  }
  return [validateStep(join(root, info.path))];
}

function validates(file: string): boolean {
  try {
    return validateDeck(readFileSync(file, 'utf8')).ok;
  } catch {
    return false;
  }
}

/** Why `docs export` will not take a deck, and the next step that works. */
export function deckExportRefusal(root: string, info: FileDocumentInfo, out: string): string {
  if (info.blocked !== undefined) {
    return `docs export does not work on a deck; ${info.path} is ${info.blocked}, so remove or move it first`;
  }
  const refuse = (what: string, step: string) => notForDecks('docs export', what, step);
  // These write, so the command asks and the person's answer adds the flag.
  const asks = (what: string, step: string) =>
    `${refuse(what, step)}, which asks the person before it writes`;
  const file = join(root, info.path);
  const [mend = validateStep(file)] = deckRepairSteps(root, info);
  if (info.status === 'missing') return asks('bring the deleted file back', mend);
  if (info.status === 'damaged') {
    const [first, then] = deckRepairSteps(root, info) as [string, string?];
    if (then === undefined) return asks('recover its history', first);
    const before =
      info.file === 'missing'
        ? `${info.path} is missing too: first write a readable version with \`${first}\` and copy it to ${info.path}`
        : `${info.path} does not validate either: first fix it, checking it with \`${first}\``;
    // A file with the very content of the readable revision needs no recovery.
    return `docs export does not work on a deck; ${before}. If the history still cannot be read then, recover it with \`${then}\`, which asks the person before it writes`;
  }
  if (info.status === 'invalid' || info.status === 'unreadable' || !validates(file)) {
    return refuse('fix the file, checking it', validateStep(file));
  }
  return asks('export it', exportStep(root, info.path, out));
}
