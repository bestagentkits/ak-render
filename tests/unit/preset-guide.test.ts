import { describe, expect, it } from 'vitest';
import { themesResult } from '../../src/mcp/mcp-tool-definitions.js';
import { PRESET_GUIDE, presetDetail, presetSummary } from '../../src/theme/preset-guide.js';
import { builtinPresetEntries, presetNames } from '../../src/theme/presets.js';
import { parsePresetDocument } from '../../src/theme/theme-catalog.js';

describe('preset guide', () => {
  it('has an entry for every built-in preset and none for a removed one', () => {
    expect(Object.keys(PRESET_GUIDE).sort()).toEqual(presetNames());
  });

  it('reads fonts and colours from the preset tokens', () => {
    const entries = builtinPresetEntries();
    const editorial = entries.editorial;
    if (editorial === undefined) throw new Error('no editorial preset');
    expect(presetSummary(entries, editorial)).toMatchObject({
      fonts: 'Fraunces / system serif',
      colors: ['color-background', 'color-text', 'color-accent']
        .map((token) => editorial.tokens[token])
        .join(' '),
    });
  });

  it('describes a file preset through its extends chain, without a borrowed mood', () => {
    const entries = builtinPresetEntries();
    const mine = parsePresetDocument(
      { name: 'mine', extends: 'editorial', tokens: { 'color-accent': '#123456' } },
      { origin: 'project' },
    );
    entries.mine = mine;
    const detail = presetDetail(entries, mine);
    expect(detail.fonts.heading).toBe('Fraunces');
    expect(detail.colors.light.endsWith('#123456')).toBe(true);
    expect(detail.mood).toBeUndefined();
  });

  it('lists one preset per line as valid JSON', () => {
    const reply = themesResult({ entries: builtinPresetEntries(), problems: [] });
    const body = reply.content[0]?.text ?? '';
    const parsed = JSON.parse(body) as { default: string; presets: { name: string }[] };
    expect(parsed.default).toBe('editorial');
    expect(parsed.presets.map((preset) => preset.name)).toEqual(presetNames());
    expect(body.split('\n')).toHaveLength(parsed.presets.length + 2);
  });
});
