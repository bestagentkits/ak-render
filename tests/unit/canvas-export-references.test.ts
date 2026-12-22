import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { writeDesignPackage } from '../../src/canvas/io/package.js';
import { designToText } from '../../src/canvas/io/text-format.js';
import { withoutUnusedAssets } from '../../src/canvas/io/unused-assets.js';
import { type DesignDocument, parseDesign, serializeDesign } from '../../src/design/index.js';
import { type asset, card } from './design-fixture.js';

const bytes = Buffer.from('GIF89aONLY-BY-REFERENCE');
const picture = {
  mime: 'image/gif',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  size: bytes.length,
  data: bytes.toString('base64'),
};
const face = {
  mime: 'font/woff2',
  sha256: 'a'.repeat(64),
  size: 4,
  family: 'Only Here',
  weight: 400,
  fontStyle: 'normal' as const,
};

function parsed(document: DesignDocument): DesignDocument {
  const result = parseDesign(serializeDesign(document));
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.document;
}

/** The card with one more asset, `extra`, and a change that may refer to it. */
function kept(extra: object, change: (document: DesignDocument) => void): string[] {
  const document = card();
  document.assets = { ...document.assets, extra: extra as typeof asset };
  change(document);
  return Object.keys(withoutUnusedAssets(parsed(document)).document.assets ?? {}).sort();
}

const on = (document: DesignDocument, id: string, fields: object) => {
  document.nodes[id] = { ...document.nodes[id], ...fields } as never;
};

const PICTURE_ROUTES: [string, (document: DesignDocument) => void][] = [
  ['an instance override', (d) => on(d, 'use', { overrides: { label: { asset: 'extra' } } })],
  ['a widget preview', (d) => on(d, 'chart', { preview: 'extra' })],
  [
    'a paint',
    (d) => on(d, 'title', { fills: [{ kind: 'solid', color: '#000000', texture: 'extra' }] }),
  ],
  ['a text style', (d) => on(d, 'title', { textStyle: { fillImage: 'extra' } })],
  ['a crop', (d) => on(d, 'photo', { crop: { x: 0, y: 0, width: 1, height: 1, mask: 'extra' } })],
  ['constraints', (d) => on(d, 'title', { constraints: { mask: 'extra' } })],
  ['a token', (d) => Object.assign(d.tokens?.ink as object, { swatch: 'extra' })],
  ['another asset', (d) => Object.assign(d.assets?.img as object, { darkVariant: 'extra' })],
  ['a key of an unknown field', (d) => on(d, 'title', { variants: { extra: 1 } })],
  ['an unknown root field', (d) => Object.assign(d, { later: [{ deep: ['extra'] }] })],
];

const FONT_ROUTES: [string, (document: DesignDocument) => void][] = [
  ['a literal font family', (d) => on(d, 'title', { textStyle: { fontFamily: 'only here' } })],
  [
    'a run',
    (d) => on(d, 'title', { runs: [{ start: 0, end: 3, textStyle: { fontFamily: 'Only Here' } }] }),
  ],
  [
    'an override text style',
    (d) => on(d, 'use', { overrides: { label: { textStyle: { fontFamily: 'Only Here' } } } }),
  ],
  [
    'a font token',
    (d) => Object.assign(d.tokens as object, { other: { type: 'font', value: 'Only Here' } }),
  ],
];

describe('what keeps an asset', () => {
  it('nothing, when only its own entry names it', () => {
    expect(kept({ ...picture, note: 'extra' }, () => {})).toEqual(['img']);
    expect(kept(face, () => {})).toEqual(['img']);
  });

  it.each(PICTURE_ROUTES)('%s', (_, change) => {
    expect(kept(picture, change)).toEqual(['extra', 'img']);
  });

  it.each(FONT_ROUTES)('%s', (_, change) => {
    expect(kept(face, change)).toEqual(['extra', 'img']);
  });
});

describe('unknown content that looks like a font choice', () => {
  it.each([5, null, ['a'], { token: 3 }])('does not stop any export: %j', (fontFamily) => {
    for (const shape of ['node', 'field']) {
      const document = card();
      if (shape === 'node')
        document.nodes.title = {
          id: 'title',
          type: 'hologram',
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          textStyle: { fontFamily },
        } as never;
      else on(document, 'photo', { future: { textStyle: { fontFamily } } });
      const whole = parsed(document);
      expect(writeDesignPackage(whole).ok).toBe(true);
      for (const format of ['json', 'yaml'] as const) {
        const { document: pruned } = withoutUnusedAssets(whole);
        expect(designToText(pruned, format).ok).toBe(true);
      }
    }
  });
});
