/**
 * The commands a refusal or a listing names for a deck, written so that they
 * run as printed: from any folder where a full path is known, with every word
 * quoted for the shell of this platform.
 */

import { existsSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { quote } from './cli-document.js';
import { validateDeck } from './deck/validate.js';

const line = (words: readonly string[]) => ['ak-render', ...words.map(quote)].join(' ');

/** `talk.yaml` renders to `talk.html` beside it. */
const pageFor = (file: string) =>
  file === '-' ? 'deck.html' : `${file.slice(0, file.length - extname(file).length)}.html`;

export const renderStep = (file: string, out = pageFor(file)) => line([file, '--out', out]);
export const validateStep = (file: string) => line(['validate', file]);

/** Compose a deck outline input into a spec beside it, under a free name. */
export function composeStep(file: string): string {
  if (file === '-') return line(['compose', file, '--spec-out', 'deck.yaml']);
  const input = resolve(file);
  const stem = input.slice(0, input.length - extname(input).length);
  let out = `${stem}.deck.yaml`;
  for (let n = 2; existsSync(out); n += 1) out = `${stem}.deck-${n}.yaml`;
  return line(['compose', input, '--spec-out', out]);
}
export const auditStep = (file: string) => line(['audit-ui', file]);

/** A `document` call on the folder `root`, as a person. */
export const documentStep = (root: string, words: readonly string[]) =>
  line(['document', ...words, '--root', root, '--actor', 'person']);

/**
 * Seeing what a deck holds, then changing it. The operation sets the title to
 * what it already says, so it runs as it is and shows where to write another.
 */
export function editSteps(root: string, id: string, revision: number, title: string): string[] {
  const ops = JSON.stringify([{ op: 'replace', path: '/meta/title', value: title }]);
  return [
    documentStep(root, ['outline', id]),
    documentStep(root, ['patch', id, ops, '--base', String(revision)]),
  ];
}

/** A clean copy of a deck in the folder, without notes, for `out` or a free name like it. */
export function exportStep(root: string, path: string, out: string): string {
  const within = relative(resolve(root), resolve(out));
  const parts = within.split(sep);
  let name = parts.join('/');
  if (isAbsolute(within) || parts.some((part) => part.startsWith('.'))) {
    const stem = basename(out, extname(out)).replace(/^\.+/u, '') || 'deck';
    name = `${stem}.html`;
    for (let n = 2; existsSync(join(root, name)); n += 1) name = `${stem}-${n}.html`;
  }
  return documentStep(resolve(root), ['export', path, '--out', name, '--confirm']);
}

/** Why a command for pages will not take a deck, and what works on it. */
export const notForDecks = (command: string, what: string, step: string) =>
  `${command} does not work on a deck; ${what} with \`${step}\``;

/** A deck that validates can be rendered; any other has to be checked first. */
export function renderRefusal(command: string, file: string, text: string): string {
  return validateDeck(text).ok
    ? notForDecks(command, 'render it', renderStep(file))
    : notForDecks(command, 'fix the file, checking it', validateStep(file));
}

/** `repair` mends pages only: say how a deck is checked, then changed. */
export function repairRefusal(file: string, text: string): string {
  const title = validateDeck(text).deck?.meta.title;
  const change =
    title === undefined
      ? 'fix what it lists in the file'
      : `change it with \`${line(['patch', file, JSON.stringify([{ op: 'replace', path: '/meta/title', value: title }])])}\`, writing your change in its place`;
  return `${notForDecks('repair', 'check it', validateStep(file))}, then ${change}`;
}
