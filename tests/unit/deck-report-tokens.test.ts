/**
 * No short run of Markdown punctuation, repeated up to the size limit, may cost
 * much: it is refused quickly or read in bounded work. `DECK_TOKEN_SWEEP=1`
 * tries every token of one to three characters instead of the chosen ones.
 */
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';

const SIZE = 99_000;
const CONTEXTS: Record<string, (body: string) => string> = {
  alone: (body) => body,
  quote: (body) => `> ${body.replaceAll('\n', '\n> ')}`,
  list: (body) => `- ${body.replaceAll('\n', '\n  ')}`,
  table: (body) => `| a | b |\n|---|---|\n| ${body} |`,
  pre: (body) => `<pre>\n${body}\n</pre>`,
  div: (body) => `<div>\n${body}\n</div>`,
};
/** Processor milliseconds; prose of the same size costs a few hundred. */
const BOUND = 12_000;

function cost(token: string, context: (body: string) => string, size: number): number {
  // What a context adds to each line counts toward the size too.
  const wrapped = context(token.repeat(Math.ceil(size / token.length))).slice(0, size);
  const from = process.cpuUsage();
  composeDeckOutline({ report: `## A\n\n${wrapped}` });
  return process.cpuUsage(from).user / 1000;
}

const CHOSEN = [
  ...'*_~[]()<>!#-+=|`\\.:&;"\'{}/^a \n',
  '**',
  '*a',
  '_a',
  'a_',
  '~~',
  '~a',
  '[]',
  '[[',
  ']]',
  '](',
  '![',
  '[a',
  'a]',
  '()',
  '((',
  '<a',
  '<!',
  '</',
  '<>',
  '``',
  '`a',
  '\\[',
  '\\]',
  '&#',
  '&a',
  '| ',
  '- ',
  '> ',
  '1.',
  '# ',
  '[a]',
  'a] ',
  '](<',
  '![[',
  '](a',
  '[^a',
  '<a ',
  '<!-',
  '--!',
  '<a="',
  '*_ ',
  '[*]',
  '`` ',
  '<?a',
  '<![',
  'a*_',
  '**[',
  ']: ',
  '|-\n',
  '> \n',
  '- \n',
  'a\n\n',
  '*\n',
  ']\n',
  '<a\n',
  '<!a',
  'a<!',
  '!a<',
  '&[<',
  '(<[',
  '&[',
  '=\n',
  '+ ',
  '* ',
];

describe('repeated short tokens', () => {
  it.each(Object.keys(CONTEXTS))(
    'cost a bounded amount %s',
    (name) => {
      const context = CONTEXTS[name] as (body: string) => string;
      const dear = CHOSEN.flatMap((token) => {
        const ms = cost(token, context, SIZE);
        return ms < BOUND ? [] : [`${JSON.stringify(token)} ${Math.round(ms)} ms`];
      });
      expect(dear).toEqual([]);
    },
    900_000,
  );
});

/** Every token, first small and then, if that was dear, at full size. */
describe.runIf(process.env.DECK_TOKEN_SWEEP)('every short token', () => {
  const wide = [...'*_~[]()<>!#-+=|`\\:&."\'/a \n'];
  const narrow = [...'[]()<>*_`!&a \n'];
  const tokens = [
    ...wide,
    ...wide.flatMap((a) => wide.map((b) => a + b)),
    ...narrow.flatMap((a) => narrow.flatMap((b) => narrow.map((c) => a + b + c))),
  ];
  it('costs a bounded amount', () => {
    const log = process.env.DECK_TOKEN_SWEEP as string;
    for (const [name, context] of Object.entries(CONTEXTS)) {
      for (const token of tokens) {
        if (cost(token, context, SIZE / 8) < 400) continue;
        const ms = cost(token, context, SIZE);
        if (ms > 5000) appendFileSync(log, `${name} ${JSON.stringify(token)} ${Math.round(ms)}\n`);
      }
      appendFileSync(log, `done ${name}\n`);
    }
  }, 7_000_000);
});
