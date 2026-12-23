import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../../src/audit/color-contrast.js';
import { accentOn } from '../../src/deck/accent-ink.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { fromTokens } from '../../src/deck/series-colors.js';
import { COLOR_ROLES, type ColorRole } from '../../src/deck/types.js';
import { DiagnosticBag } from '../../src/diagnostics.js';
import { resolveTheme } from '../../src/theme/load-theme.js';
import { presetNames } from '../../src/theme/presets.js';

const SCHEMES = presetNames().flatMap((theme): [string, 'light' | 'dark'][] => [
  [theme, 'light'],
  [theme, 'dark'],
]);
const TURNED = ['accent', 'muted', 'text'] as const;
const tokens = (theme: string, scheme: 'light' | 'dark') =>
  (resolveTheme(theme, new DiagnosticBag()) as NonNullable<ReturnType<typeof resolveTheme>>)[
    scheme
  ];
const deck = (slides: unknown[]) => ({ kind: 'deck', version: 1, meta: { title: 'T' }, slides });
const rect = (id: string, i: number, extra: object) => ({
  id,
  type: 'shape',
  shape: 'rect',
  frame: { x: 10 + (i % 7) * 180, y: 100 + Math.floor(i / 7) * 120, w: 170, h: 100 },
  ...extra,
});

/** The fill the web deck paints for a role on a slide of that background. */
function webFill(colors: Record<ColorRole, string>, slide: ColorRole, fill: ColorRole): string {
  if (!(TURNED as readonly string[]).includes(slide)) return colors[fill];
  const words = slide === 'text' ? colors.background : colors['accent-contrast'];
  if (fill === 'text' || fill === 'muted') return words;
  if (fill === 'accent') return accentOn(colors, slide);
  return colors[fill];
}

function read(bytes: Uint8Array | undefined) {
  const file = new TextDecoder().decode(bytes);
  const scheme = /<a:clrScheme[\s\S]*?<\/a:clrScheme>/u.exec(file)?.[0] ?? '';
  const theme = new Map(
    [...scheme.matchAll(/<a:(\w+)><a:srgbClr val="(\w{6})"\/>/gu)].map((m) => [m[1], `#${m[2]}`]),
  );
  const colour = (xml: string): string => {
    const m = /<a:(srgb|scheme)Clr val="(\w+)"/u.exec(xml);
    return (m?.[1] === 'srgb' ? `#${m[2]}` : (theme.get(m?.[2]) as string)).toLowerCase();
  };
  const slides = [...file.matchAll(/<p:sld [\s\S]*?<\/p:sld>/gu)].map(([xml]) => {
    const bg = /<p:bgPr>([\s\S]*?)<a:effectLst/u.exec(xml)?.[1];
    const page = bg === undefined ? colour('<a:schemeClr val="lt1"') : colour(bg);
    const shapes = [...xml.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/gu)].map(([sp]) => {
      const own = /<\/a:prstGeom>(<a:noFill\/>|<a:solidFill>[\s\S]*?<\/a:solidFill>)/u.exec(
        sp,
      )?.[1];
      return {
        name: /name="([^"]+)"/u.exec(sp)?.[1] ?? '',
        fill: own === undefined || own === '<a:noFill/>' ? undefined : colour(own),
        inks: [...sp.matchAll(/<a:r>[\s\S]*?<\/a:r>/gu)].map(([run]) => colour(run)),
      };
    });
    return { page, shapes };
  });
  return slides;
}

describe('what a slide paints under words', () => {
  const slides = COLOR_ROLES.map((background) => ({
    layout: 'blank',
    background,
    objects: COLOR_ROLES.map((fill, i) =>
      rect(`${background}--${fill}`, i, { fill, text: 'Label' }),
    ),
  }));

  it.each(SCHEMES)('fills shapes as the web deck does: %s, %s', (theme, scheme) => {
    const colors = fromTokens(tokens(theme, scheme));
    const out = read(exportDeckPptx(deck(slides), { theme, scheme }).bytes);
    expect(out).toHaveLength(slides.length);
    const wrong: string[] = [];
    for (const [s, background] of COLOR_ROLES.entries()) {
      for (const { name, fill, inks } of out[s]?.shapes ?? []) {
        if (!name.startsWith(`${background}--`)) continue;
        const role = name.split('--')[1] as ColorRole;
        const web = webFill(colors, background, role);
        // Mixed colours round a channel either way.
        if (contrastRatio(fill as string, web) > 1.03) wrong.push(`${name} ${fill} web ${web}`);
        if (inks.some((ink) => contrastRatio(ink, fill as string) < 4.5)) wrong.push(`${name} ink`);
      }
      // A pill of the theme's contrast colour stands out on a turned slide.
      if ((TURNED as readonly string[]).includes(background)) {
        const pill = out[s]?.shapes.find((x) => x.name === `${background}--accent-contrast`);
        expect(contrastRatio(pill?.fill as string, out[s]?.page as string)).toBeGreaterThan(3);
      }
    }
    expect(wrong).toEqual([]);
  });

  const boxed = COLOR_ROLES.flatMap((background) => [
    {
      layout: 'comparison',
      background,
      objects: ['left', 'right'].map((slot) => ({
        type: 'text',
        slot,
        text: 'Head\nA row under it',
      })),
    },
    {
      layout: 'blank',
      background,
      objects: [
        { type: 'block', block: { type: 'stats', items: [{ label: 'a', value: '1' }] } },
        { type: 'image', alt: 'A picture' },
      ].map((o, i) => ({ ...o, frame: { x: 80 + i * 560, y: 200, w: 520, h: 300 } })),
    },
  ]);

  it.each(SCHEMES)('keeps words on cards and stand-ins readable: %s, %s', (theme, scheme) => {
    const out = read(exportDeckPptx(deck(boxed), { theme, scheme, allowFallback: true }).bytes);
    expect(out).toHaveLength(boxed.length);
    const surface = fromTokens(tokens(theme, scheme)).surface;
    const faint: string[] = [];
    out.forEach(({ shapes }, s) => {
      for (const { name, fill, inks } of shapes) {
        if (name.startsWith('Decoration')) continue;
        for (const ink of inks) {
          if (contrastRatio(ink, fill ?? surface) < 4.5) faint.push(`${s} ${name} ${ink}`);
        }
      }
    });
    expect(faint).toEqual([]);
  });
});

describe('the words of a line', () => {
  const line = (rotation = 0, y = 300) =>
    deck([
      {
        layout: 'blank',
        objects: [
          {
            id: 'l',
            type: 'shape',
            shape: 'arrow',
            text: 'Label on a line',
            frame: { x: 100, y, w: 420, h: 80, rotation },
          },
        ],
      },
    ]);
  /** The stroke, then its label, as `[x, y, w, h]` in stage units. */
  const boxes = (input: unknown) => {
    const xml = new TextDecoder().decode(exportDeckPptx(input, { strict: true }).bytes);
    return [...xml.matchAll(/<p:(cxnSp|sp)>[\s\S]*?<\/p:\1>/gu)]
      .filter(([shape]) => /name="l"/u.test(shape))
      .map(([shape]) => {
        const box = /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/u.exec(shape);
        return (box?.slice(1) ?? []).map((v) => Number(v) / 9525);
      });
  };

  it('sit beside the stroke, not under it', () => {
    const [stroke, label] = boxes(line());
    expect((label?.[1] ?? 0) + (label?.[3] ?? 0)).toBeLessThanOrEqual((stroke?.[1] ?? 0) - 2);
    const [top, below] = boxes(line(0, 0));
    expect(below?.[1]).toBeGreaterThanOrEqual((top?.[1] ?? 0) + 2);
  });

  it('turn with it', () => {
    const [stroke, label] = boxes(line(90));
    // Beside a vertical stroke, on its right.
    const centre = (label?.[0] ?? 0) + (label?.[2] ?? 0) / 2;
    expect(centre - (label?.[3] ?? 0) / 2).toBeGreaterThanOrEqual((stroke?.[0] ?? 0) + 210 + 2);
  });
});

describe('strict', () => {
  it('passes what is only drawn another way, and notes reveal steps', () => {
    const result = exportDeckPptx(
      deck([
        {
          layout: 'blank',
          objects: [
            rect('line', 0, { shape: 'line', text: 'Hi' }),
            rect('oval', 1, { shape: 'ellipse', text: 'A rather long label' }),
            rect('later', 2, { text: 'Then', step: 1 }),
          ],
        },
      ]),
      { strict: true },
    );
    expect(result.ok, JSON.stringify(result.report)).toBe(true);
    const note = result.report?.deck.find((n) => n.code === 'reveal-steps');
    expect(note).toMatchObject({ loss: 'none' });
    expect(note?.message).toContain('"later"');
  });

  it('names every object it fails on', () => {
    const result = exportDeckPptx(
      deck([
        {
          layout: 'blank',
          objects: [
            {
              id: 'go',
              type: 'text',
              text: [{ text: 'away', href: './other.html' }],
              frame: { x: 0, y: 0, w: 300, h: 80 },
            },
          ],
        },
      ]),
      { strict: true },
    );
    expect(result.ok).toBe(false);
    const errors = result.diagnostics.filter((d) => d.severity === 'error');
    expect(errors).toMatchObject([{ nodeId: 'go', path: 'slides[0].objects[0]' }]);
    expect(errors[0]?.message).toMatch(/"go".*link/u);
  });
});
