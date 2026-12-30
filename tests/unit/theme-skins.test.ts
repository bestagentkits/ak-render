import { describe, expect, it } from 'vitest';
import { compile } from '../../src/render/render.js';
import { SKIN_SHEETS } from '../../src/render/skins/index.js';

/** Everything a skin writes for selectors that name `part`, without its scope. */
function rules(skin: string, part: string): string {
  const css = (SKIN_SHEETS[skin] ?? []).map((sheet) => sheet.css).join('\n');
  return css
    .split('\n')
    .filter((line) => !line.startsWith('@media') && line.split('{')[0]?.includes(part))
    .map((line) => line.replaceAll(`html[data-r-skin="${skin}"] `, ''))
    .join('\n');
}

const skins = Object.keys(SKIN_SHEETS);

describe('skins', () => {
  it.each(['.ak-callout', '.ak-code', '.ak-diagram-fallback'])(
    'gives %s a treatment of its own in every skin',
    (part) => {
      const treatments = skins.map((skin) => rules(skin, part));
      for (const [index, treatment] of treatments.entries()) {
        expect(treatment, skins[index]).not.toBe('');
      }
      expect(new Set(treatments).size).toBe(skins.length);
    },
  );

  it('keeps section heads on the same edge as the content below them', () => {
    for (const skin of ['magazine', 'studio']) {
      expect(rules(skin, '> .ak-section-head{'), skin).not.toContain('text-align:center');
    }
  });

  it('leaves the terminal body ground free of stripes and scanlines', () => {
    const ground = rules('phosphor', 'body')
      .split('\n')
      .find((line) => line.startsWith('body{'));
    expect(ground).toContain('background:');
    expect(ground).not.toContain('repeating-linear-gradient');
    expect(rules('phosphor', '.ak-card')).not.toContain('repeating-linear-gradient');
  });

  it('ships the diagram treatment only with a diagram', () => {
    const page = (block: string) =>
      compile(`version: 1\nmeta: { title: Page }\nblocks:\n  - ${block}\n`, { theme: 'blueprint' })
        .html;
    const rule = 'html[data-r-skin="drafting"] .ak-diagram-fallback';
    expect(page('{ type: callout, title: Note, text: A note. }')).not.toContain(rule);
    expect(page('{ type: diagram-panel, title: Flow, spec: { nodes: [{ id: a }] } }')).toContain(
      rule,
    );
  });
});
