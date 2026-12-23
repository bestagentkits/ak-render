/**
 * What Docs Studio and `docs export`, which work on pages, say to run for a
 * deck. Every command takes full paths, so it runs from any folder.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** A deck with something wrong: the one command that shows it or mends it. */
export function deckRepairSteps(root: string, info: FileDocumentInfo): string[] {
  if (info.blocked !== undefined) return [];
  const head = String(info.headRevision);
  if (info.status === 'damaged') {
    return [documentStep(root, ['recover', info.id])];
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
  if (info.status === 'damaged') return asks('recover its history', mend);
  if (info.status === 'invalid' || info.status === 'unreadable' || !validates(file)) {
    return refuse('fix the file, checking it', validateStep(file));
  }
  return asks('export it', exportStep(root, info.path, out));
}
