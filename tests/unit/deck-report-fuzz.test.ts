import { describe, expect, it } from 'vitest';
import { scanHidden } from '../../src/deck/agent/hidden-markdown.js';
import { inlineText } from '../../src/deck/agent/inline-markdown.js';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';

// biome-ignore lint/suspicious/noExplicitAny: replies and specs are read loosely.
type Any = any;

/** A fixed-seed generator, so a failure can be run again. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

/** A report of every construct, with each visible sentence and hidden mark tagged. */
function report(seed: number) {
  const pick = random(seed);
  const visible: { tag: string; line: number }[] = [];
  const hidden: string[] = [];
  const lines: string[] = [];
  let n = 0;
  const next = () => {
    n += 1;
    return n;
  };
  const say = (prefix = '') => {
    const tag = `vis${next()}x`;
    visible.push({ tag, line: lines.length + 1 });
    lines.push(`${prefix}Item ${tag} rose ${pick(90)} percent in TP. Huế and vs. the plan.`);
  };
  const secret = () => {
    const tag = `hid${next()}x`;
    hidden.push(tag);
    return tag;
  };
  const block = (...text: string[]) => lines.push(...text, '');
  const makers = [
    () => {
      for (let i = pick(5) + 1; i > 0; i -= 1) say();
      block();
    },
    () => {
      for (let i = pick(8) + 1; i > 0; i -= 1) say('- ');
      block();
    },
    () => {
      say('> ');
      block();
    },
    () => block(`<!-- ${secret()} -->`),
    () => block('<!--', secret(), '', secret(), '-->'),
    () => block(`[//]: # (${secret()})`),
    () => block(`[ref${pick(99)}]: https://example.test/${secret()}`),
    () => block('<div hidden>', '', secret(), '', '</div>'),
    () => block(`<script>`, secret(), '', '</script>'),
    () => block('<details>', `<summary>`),
    () => {
      say('<p>');
      block('</p>');
    },
    () => block('```js', `code ${pick(99)}`, '## not a heading', '```'),
    () => block('| a | b |', '|---|---|', `| ${pick(9)} | 2 |`),
    () => block(`## Section ${next()}`),
    () => block(`### Sub ${next()}`),
  ];
  if (pick(2) === 0) block('---', `owner: ${secret()}`, '---');
  block('## Start');
  for (let i = 0; i < 60; i += 1) (makers[pick(makers.length)] as () => void)();
  return { text: lines.join('\n'), visible, hidden };
}

describe('every sentence is carried or accounted for', () => {
  it.each(Array.from({ length: 60 }, (_, i) => i + 1))('seed %i', (seed) => {
    const made = report(seed);
    const result = composeDeckOutline({ report: made.text, durationMinutes: 5 }) as Any;
    expect(result.ok).toBe(true);
    const deck = JSON.stringify(result.spec);
    const all = JSON.stringify(result);
    const parts: Any[] =
      result.diagnostics.find((d: Any) => d.details?.rule === 'deck/omitted')?.details.parts ?? [];
    expect(made.hidden.filter((tag) => all.includes(tag))).toEqual([]);
    const lost = made.visible.filter(
      ({ tag, line }) =>
        !deck.includes(tag) && !parts.some((p) => line >= p.line && line <= (p.endLine ?? p.line)),
    );
    expect(lost).toEqual([]);
  });
});

const steps = (read: (text: string, meter: { steps: number }) => unknown, text: string) => {
  const meter = { steps: 0 };
  read(text, meter);
  return meter.steps;
};

describe('reading costs in proportion to the text', () => {
  it.each(['[', '[1, ', '**a b* ', '*a b* ', '` `` ', '<a x="', '<i>x', '[x]('])(
    '%j repeated',
    (shape) => {
      const small = shape.repeat(Math.ceil(5_000 / shape.length));
      const large = shape.repeat(Math.ceil(40_000 / shape.length));
      for (const read of [inlineText, scanHidden]) {
        const [a, b] = [steps(read, small), steps(read, large)];
        expect(b).toBeLessThan(large.length * 6);
        expect(b).toBeLessThan(a * 10 + 100);
      }
    },
  );

  it('reads nested links without recursion', () => {
    const nested = `${'['.repeat(8000)}x${'](u)'.repeat(8000)}`;
    expect(inlineText(nested)).toBe('x');
  });
});
