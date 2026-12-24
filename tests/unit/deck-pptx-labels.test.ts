import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../../src/audit/color-contrast.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { COLOR_ROLES } from '../../src/deck/types.js';
import { presetNames } from '../../src/theme/presets.js';

const deck = (slides: unknown[]) => ({ kind: 'deck', version: 1, meta: { title: 'T' }, slides });
const FILLS = [undefined, 'none', ...COLOR_ROLES] as const;

const shape = (id: string, fill: string | undefined, i: number, extra: object = {}) => ({
  id,
  type: 'shape',
  shape: 'rect',
  ...(fill === undefined ? {} : { fill }),
  text: 'Label',
  frame: { x: 10 + (i % 7) * 180, y: 100 + Math.floor(i / 7) * 120, w: 170, h: 100 },
  ...extra,
});

const slides = [
  ...COLOR_ROLES.map((background) => ({
    layout: 'blank',
    background,
    objects: FILLS.map((fill, i) => shape(`${background}-${i}`, fill, i)),
  })),
  // A step or phase shape sets its second line as muted detail.
  ...(['process', 'roadmap'] as const).flatMap((layout) =>
    COLOR_ROLES.map((background) => ({
      layout,
      background,
      objects: ['accent', 'muted', 'text', 'surface', 'none'].map((fill, i) => ({
        id: `${layout}-${background}-${fill}`,
        type: 'shape',
        shape: 'rect',
        fill,
        text: 'Head\ndetail',
        slot: layout === 'process' ? 'steps' : 'phases',
        ...(i > 3 ? { fill: 'background' } : {}),
      })),
    })),
  ),
];

/** Every label run of every shape in the file, against what is behind it. */
function labels(bytes: Uint8Array | undefined) {
  const file = new TextDecoder().decode(bytes);
  const scheme = /<a:clrScheme[\s\S]*?<\/a:clrScheme>/u.exec(file)?.[0] ?? '';
  const theme = new Map(
    [...scheme.matchAll(/<a:(\w+)><a:srgbClr val="(\w{6})"\/>/gu)].map((m) => [m[1], `#${m[2]}`]),
  );
  const colour = (xml: string): string => {
    const m = /<a:(srgb|scheme)Clr val="(\w+)"/u.exec(xml);
    const found = m?.[1] === 'srgb' ? `#${m[2]}` : theme.get(m?.[2]);
    if (found === undefined) throw new Error(`no colour in ${xml.slice(0, 80)}`);
    return found;
  };
  const out: { name: string; ink: string; behind: string }[] = [];
  for (const [slide] of file.matchAll(/<p:sld [\s\S]*?<\/p:sld>/gu)) {
    const bg = /<p:bgPr>([\s\S]*?)<a:effectLst/u.exec(slide)?.[1];
    const page = bg === undefined ? (theme.get('lt1') as string) : colour(bg);
    for (const [sp] of slide.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/gu)) {
      const name = /name="([^"]+)"/u.exec(sp)?.[1] ?? '';
      if (name.startsWith('Decoration')) continue;
      const own =
        /<\/a:(?:prstGeom|custGeom)>(<a:noFill\/>|<a:solidFill>[\s\S]*?<\/a:solidFill>)/u.exec(
          sp,
        )?.[1];
      const behind = own === undefined || own === '<a:noFill/>' ? page : colour(own);
      for (const [run] of sp.matchAll(/<a:r>[\s\S]*?<\/a:r>/gu)) {
        out.push({ name, ink: colour(run), behind });
      }
    }
  }
  return out;
}

describe('shape labels', () => {
  it.each(
    presetNames().flatMap(
      (theme) =>
        [
          [theme, 'light'],
          [theme, 'dark'],
        ] as const,
    ),
  )('read at 4.5:1 on every fill and background: %s, %s', (theme, scheme) => {
    const result = exportDeckPptx(deck(slides), { theme, scheme, allowFallback: true });
    const found = labels(result.bytes);
    expect(found.length).toBeGreaterThan(COLOR_ROLES.length * FILLS.length);
    expect(found.filter((l) => contrastRatio(l.ink, l.behind) < 4.5)).toEqual([]);
  });

  it("keeps an author's colour and warns when it cannot be read", () => {
    const result = exportDeckPptx(
      deck([
        {
          layout: 'blank',
          objects: [
            shape('faint', 'accent', 0, { color: 'accent' }),
            shape('clear', 'surface', 1, { color: 'text' }),
          ],
        },
      ]),
      { strict: true },
    );
    expect(result.ok).toBe(true);
    const [faint] = labels(result.bytes).filter((l) => l.name === 'faint');
    expect(faint?.ink).toBe(faint?.behind);
    const found = result.diagnostics.filter((d) => d.details?.rule === 'ui/text-contrast');
    expect(found).toMatchObject([{ severity: 'warning', nodeId: 'faint' }]);
    expect(found[0]?.message).toContain('"faint"');
  });
});
