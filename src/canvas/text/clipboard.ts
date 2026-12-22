/**
 * Copy and paste. AK reads plain text and its own typed-run format; an HTML
 * clipboard is never read. Pasted data is untrusted and validated.
 */
import type { TextRun, Token } from '../../design/types.js';
import { validateDesign } from '../../design/validate.js';
import { isPlainObject } from '../../json.js';
import { type EditState, insertStyled, pasteText, selectionOf } from './editing.js';
import { type StyledText, sliceRuns } from './runs.js';

export const CLIPBOARD_TYPE = 'application/x-ak-render-text+json';
/** Longest typed payload that is parsed. */
const MAX_PAYLOAD = 4 * 1024 * 1024;

export interface ClipboardData {
  'text/plain': string;
  [CLIPBOARD_TYPE]: string;
}

export function copySelection(state: EditState): ClipboardData {
  const value = sliceRuns(state, ...selectionOf(state));
  return {
    'text/plain': value.text,
    [CLIPBOARD_TYPE]: JSON.stringify({ version: 1, text: value.text, runs: value.runs }),
  };
}

/** The typed payload when it is well formed; runs are checked as a design would be. */
export function parseClipboard(
  payload: string,
  tokens: Record<string, Token> = {},
): StyledText | undefined {
  if (payload.length > MAX_PAYLOAD) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return undefined;
  }
  if (!isPlainObject(value) || value.version !== 1) return undefined;
  const { text, runs } = value;
  if (typeof text !== 'string' || !Array.isArray(runs)) return undefined;
  const problems = validateDesign({
    format: 'akdesign',
    version: 1,
    id: 'clipboard',
    children: ['board'],
    nodes: {
      board: { id: 'board', type: 'artboard', x: 0, y: 0, width: 1, height: 1, children: ['t'] },
      t: { id: 't', type: 'text', x: 0, y: 0, width: 1, height: 1, text, runs },
    },
    tokens,
  });
  // A field this version does not know is a warning there; here it is refused.
  if (problems.length > 0) return undefined;
  return { text, runs: runs as TextRun[] };
}

/** Pastes typed runs when they match the plain text, else the plain text alone. */
export function paste(
  state: EditState,
  data: { 'text/plain'?: string; [CLIPBOARD_TYPE]?: string },
  tokens?: Record<string, Token>,
): EditState {
  const plain = data['text/plain'] ?? '';
  const payload = data[CLIPBOARD_TYPE];
  const typed = payload ? parseClipboard(payload, tokens) : undefined;
  // Platform clipboards may rewrite line endings, which is not a different text.
  const lines = (text: string) => text.replace(/\r\n?/g, '\n');
  return typed && lines(typed.text) === lines(plain)
    ? insertStyled(state, typed)
    : pasteText(state, plain);
}
