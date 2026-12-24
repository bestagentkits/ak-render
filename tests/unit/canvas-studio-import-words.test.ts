import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { probeImage } from '../../src/canvas/image/probe.js';
import { importSvg } from '../../src/canvas/image/svg-import.js';
import { IMPORT_WORDS, noteKey, refusalKey } from '../../src/canvas/studio/model/import-words.js';

const svg = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${inner}</svg>`;

const refusal = (source: string) => {
  const result = importSvg(source);
  if (result.ok) throw new Error('expected a refusal');
  return refusalKey(result.message);
};

describe('canvas studio import words', () => {
  it('has both languages for every key', () => {
    for (const [en, vi] of Object.values(IMPORT_WORDS)) {
      expect(en.length).toBeGreaterThan(0);
      expect(vi).not.toBe(en);
    }
  });

  it('names why a file is refused', () => {
    expect(refusal(svg('<style>@media print{}</style>'))).toBe('no.atRules');
    expect(refusal(svg('<image href="https://example.com/a.png"/>'))).toBe('no.outside');
    expect(refusal(`<!DOCTYPE svg>${svg('')}`)).toBe('no.xml');
    expect(refusal('<html/>')).toBe('no.notSvg');
    expect(refusalKey('a design holds at most 2000 pictures and fonts')).toBe('no.assets');
    expect(refusalKey('the file holds too many values')).toBe('no.values');
    const probed = probeImage(new Uint8Array([1, 2, 3]));
    expect(probed.ok ? '' : refusalKey(probed.message)).toBe('no.pictureKind');
  });

  it('has its own words for every reason the importer writes', () => {
    const source = readFileSync('src/canvas/image/svg-import.ts', 'utf8');
    const written = [
      ...source.matchAll(/(?:say|note|instead|push)\([^;]*?'([^'\n]+ [^'\n]+)'\)?/gu),
      ...source.matchAll(/(?:refused:|^ {2}\w+:|\?|:) '([a-z][^'\n]+ [^'\n]+)',?$/gmu),
    ].map((found) => found[1] as string);
    const reasons = [...new Set(written)].filter(
      (text) => /^[a-z]/u.test(text) && !/^the file |^a design /u.test(text),
    );
    expect(reasons.length).toBeGreaterThan(30);
    expect(reasons.filter((text) => noteKey(text) === 'note.other')).toEqual([]);
  });
});
