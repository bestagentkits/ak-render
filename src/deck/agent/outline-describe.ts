/**
 * The `content` of the `deck-outline` intent as discovery serves it, on the two
 * surfaces that compose decks: only the command line reads a report file.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { DEFAULT_PRESET } from '../../theme/presets.js';
import { DECK_OUTLINE_INTENT } from './outline-compose.js';

export interface DeckOutlineDescription {
  intent: typeof DECK_OUTLINE_INTENT;
  summary: string;
  defaultTheme: string;
  content: Record<string, unknown>;
}

const text = (description: string) => ({ type: 'string', description });

export function deckOutlineDescription(surface: 'cli' | 'mcp'): DeckOutlineDescription {
  const file = surface === 'cli';
  return {
    intent: DECK_OUTLINE_INTENT,
    summary: `A talk outline with timings, speaker notes and sources from a long report, as a deck (${file ? 'command line' : 'local MCP'}). Text is excerpted, not rewritten; tables, code, images and what does not fit are counted in a warning.`,
    defaultTheme: DEFAULT_PRESET,
    content: {
      type: 'object',
      additionalProperties: false,
      ...(file ? { oneOf: [{ required: ['report'] }, { required: ['reportFile'] }] } : {}),
      ...(file ? {} : { required: ['report'] }),
      properties: {
        report: {
          type: ['string', 'object'],
          description: 'The report: CommonMark text of at most 100000 characters, or a Page Spec.',
        },
        ...(file ? { reportFile: text('The report as a file beside the input, instead.') } : {}),
        durationMinutes: { type: 'number', minimum: 1, maximum: 180, default: 20 },
        title: text('Talk title; else the report heading.'),
        reportRef: text('Name of the report in source references, a relative path.'),
        lang: text('"vi" gives Vietnamese agenda and summary headings; else English.'),
        theme: text('Built-in theme preset.'),
        listOmitted: {
          type: 'boolean',
          default: false,
          description: 'Name every part left out, not only the counts and the first ten.',
        },
      },
    },
  };
}

/** A refusal of an intent name, with the one only these surfaces compose. */
export function withDeckIntent(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return diagnostics.map((entry) =>
    entry.message.startsWith('unknown intent')
      ? { ...entry, message: `${entry.message}, ${DECK_OUTLINE_INTENT}` }
      : entry,
  );
}

/** Why `repair`, `publish` or `audit-motion` will not take a deck over MCP, and what will. */
export const deckUnsupported = (
  command: 'repair' | 'publish' | 'audit-motion',
  outline = false,
): string =>
  outline
    ? `${command} does not work on a deck; compose it first with compose, giving intent "${DECK_OUTLINE_INTENT}" and the same content, with \`dryRun\` for the spec without writing it, or \`out\` for the page (add \`returnSpec\` for the spec too)`
    : `${command} does not work on a deck; ${
        command === 'repair'
          ? 'check it with validate and change it with patch'
          : command === 'publish'
            ? 'check it with validate, then render it with render'
            : 'check it with audit-ui, passing the same spec'
      }`;
