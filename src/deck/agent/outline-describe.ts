/**
 * The `content` of the `deck-outline` intent as discovery serves it, on the two
 * surfaces that compose decks: only the command line reads a report file.
 */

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
    summary: `A talk outline with timings, speaker notes and sources from a long report, as a deck (${file ? 'command line' : 'local MCP'}). Text is excerpted, not rewritten; tables, code and what does not fit are counted in a warning.`,
    defaultTheme: DEFAULT_PRESET,
    content: {
      type: 'object',
      additionalProperties: false,
      ...(file ? { oneOf: [{ required: ['report'] }, { required: ['reportFile'] }] } : {}),
      ...(file ? {} : { required: ['report'] }),
      properties: {
        report: {
          type: ['string', 'object'],
          description: 'The report: Markdown text, or a Page Spec.',
        },
        ...(file ? { reportFile: text('The report as a file beside the input, instead.') } : {}),
        durationMinutes: { type: 'number', minimum: 1, maximum: 180, default: 20 },
        title: text('Talk title; else the report heading.'),
        reportRef: text('Name of the report in source references, a relative path.'),
        lang: text('"vi" gives Vietnamese agenda and summary headings; else English.'),
        theme: text('Built-in theme preset.'),
      },
    },
  };
}
