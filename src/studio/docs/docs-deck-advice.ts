/**
 * What Docs Studio, which edits pages, says to run for a deck. Every command
 * takes full paths, so it runs from any folder.
 */

import { join } from 'node:path';
import { documentStep, editSteps, renderStep, validateStep } from '../../cli-deck-steps.js';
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
    return [documentStep(root, ['recover', info.id, '--confirm'])];
  }
  if (info.status === 'missing') {
    const words = ['restore', info.id, '--revision', head, '--base', head, '--confirm'];
    return [documentStep(root, words)];
  }
  return [validateStep(join(root, info.path))];
}
