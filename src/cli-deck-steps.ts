/**
 * The commands a refusal or a listing names for a deck, written so that they
 * run as printed: from any folder where a full path is known, with every word
 * quoted for the shell of this platform.
 */

import { existsSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { quote } from './cli-document.js';

const line = (words: readonly string[]) => ['ak-render', ...words.map(quote)].join(' ');

/** `talk.yaml` renders to `talk.html` beside it. */
const pageFor = (file: string) =>
  file === '-' ? 'deck.html' : `${file.slice(0, file.length - extname(file).length)}.html`;

export const renderStep = (file: string, out = pageFor(file)) => line([file, '--out', out]);
export const validateStep = (file: string) => line(['validate', file]);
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
