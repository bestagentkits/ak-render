/**
 * The commands a refusal or a listing names for a deck, written so that they
 * run as printed: from any folder where a full path is known, with every word
 * quoted for the shell of this platform.
 */

import { existsSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { quote } from './cli-document.js';
import { checkDeck } from './deck/html/cli.js';

const line = (words: readonly string[]) => ['ak-render', ...words.map(quote)].join(' ');

/** `talk.yaml` renders to `talk.html` beside it. */
const pageFor = (file: string) =>
  file === '-' ? 'deck.html' : `${file.slice(0, file.length - extname(file).length)}.html`;

export const renderStep = (file: string, out = pageFor(file)) => line([file, '--out', out]);
export const validateStep = (file: string) => line(['validate', file]);

/** `talk.yaml` exports to `talk.pptx` beside it. */
export const pptxStep = (file: string) =>
  line(['export', file, '--format', 'pptx', '--out', pageFor(file).replace(/html$/u, 'pptx')]);

/** Whether a page can be made of the deck in `file`, which validating alone does not tell. */
export const checkDeckFile = (file: string, text: string) =>
  checkDeck(text, { source: file, dir: file === '-' ? process.cwd() : dirname(resolve(file)) });

/** The two files a deck that can be drawn is turned into. */
const deliverSteps = (file: string) =>
  `render it with \`${renderStep(file)}\` or export PowerPoint with \`${pptxStep(file)}\``;

/** `deck.yaml`, or `deck-2.yaml` and so on: a name nothing has here. */
function freeName(stem: string, extension = '.yaml'): string {
  let name = `${stem}${extension}`;
  for (let n = 2; existsSync(name); n += 1) name = `${stem}-${n}${extension}`;
  return name;
}

/** Compose a deck outline input into a spec beside it, under a free name. */
export function composeStep(file: string): string {
  if (file === '-') return line(['compose', file, '--spec-out', freeName('deck')]);
  const input = resolve(file);
  const stem = input.slice(0, input.length - extname(input).length);
  return line(['compose', input, '--spec-out', freeName(`${stem}.deck`)]);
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
  const elsewhere = isAbsolute(within) || parts.some((part) => part.startsWith('.'));
  // What is made here is a page: it never takes the name of a spec file.
  if (elsewhere || !/\.html?$/iu.test(name)) {
    const stem = basename(out, extname(out)).replace(/^\.+/u, '') || 'deck';
    name = `${stem}.html`;
    for (let n = 2; existsSync(join(root, name)); n += 1) name = `${stem}-${n}.html`;
  }
  return documentStep(resolve(root), ['export', path, '--out', name]);
}

/** Why a command for pages will not take a deck, and what works on it. */
export const notForDecks = (command: string, what: string, step: string) =>
  `${command} does not work on a deck; ${what} with \`${step}\``;

/** A deck that can be drawn can be rendered; any other has to be checked first. */
export function renderRefusal(command: string, file: string, text: string): string {
  return checkDeckFile(file, text).ok
    ? `${command} does not work on a deck; ${deliverSteps(file)}`
    : notForDecks(command, 'fix the file, checking it', validateStep(file));
}

/** A motion command reads pages; a deck gets its static audit instead. */
export function motionRefusal(command: string, file: string, text: string): string {
  const checked = notForDecks(command, 'check it', auditStep(file));
  return checkDeckFile(file, text).ok ? `${checked}, then ${deliverSteps(file)}` : checked;
}

/** `repair` mends pages only: say how a deck is checked, then changed. */
export function repairRefusal(file: string, text: string): string {
  const { ok, deck } = checkDeckFile(file, text);
  const title = deck?.meta.title;
  // `patch` edits a file, so what came on standard input is saved to one first.
  const target = file === '-' ? freeName('deck') : file;
  const ops = JSON.stringify([{ op: 'replace', path: '/meta/title', value: title }]);
  const step =
    title === undefined
      ? 'fix what it lists in the file'
      : `change it with \`${line(['patch', target, ops])}\`, writing your change in its place`;
  const change = file === '-' ? `save it to ${target} and ${step}` : step;
  const check = file === '-' ? ', piping the same input in' : '';
  const deliver = ok ? `. Once it validates, ${deliverSteps(target)}` : '';
  return `${notForDecks('repair', 'check it', validateStep(file))}${check}, then ${change}${deliver}`;
}
