import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { COLOR_ROLES } from '../../src/deck/types.js';
import { presetNames } from '../../src/theme/presets.js';

const FILLS = [undefined, ...COLOR_ROLES] as const;

const shapes = (background: string, color?: string) =>
  FILLS.map((fill, i) => ({
    id: `${background}-${fill ?? 'default'}`,
    type: 'shape',
    shape: 'rect',
    ...(fill === undefined ? {} : { fill }),
    ...(color === undefined ? {} : { color }),
    text: 'Label',
    frame: { x: 10 + (i % 7) * 180, y: 100 + Math.floor(i / 7) * 120, w: 170, h: 100 },
  }));

const deck = (color?: string) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides: COLOR_ROLES.map((background) => ({
    layout: 'blank',
    background,
    objects: shapes(background, color),
  })),
});

/** The light-scheme label colour of every shape in the web deck, by object id. */
function webInks(html: string): Map<string, string> {
  const inks = new Map<string, string>();
  for (const m of html.matchAll(/:root #ak-o-([\w-]+) \.ak-shape-text\{--ink:(#\w{6})\}/gu)) {
    inks.set(m[1] as string, (m[2] as string).toUpperCase());
  }
  return inks;
}

/** The same from the PowerPoint file. */
function fileInks(bytes: Uint8Array | undefined): Map<string, string> {
  const file = new TextDecoder().decode(bytes);
  const scheme = /<a:clrScheme[\s\S]*?<\/a:clrScheme>/u.exec(file)?.[0] ?? '';
  const theme = new Map(
    [...scheme.matchAll(/<a:(\w+)><a:srgbClr val="(\w{6})"\/>/gu)].map((m) => [m[1], m[2]]),
  );
  const inks = new Map<string, string>();
  for (const [sp] of file.matchAll(/<p:sp>[\s\S]*?<\/p:sp>/gu)) {
    const name = /name="([^"]+)"/u.exec(sp)?.[1] ?? '';
    const run = /<a:r>[\s\S]*?<a:(srgb|scheme)Clr val="(\w+)"/u.exec(sp);
    if (run === null) continue;
    const hex = run[1] === 'srgb' ? run[2] : theme.get(run[2]);
    inks.set(name, `#${hex}`.toUpperCase());
  }
  return inks;
}

/** The fills a turned-around slide paints differently in the two outputs. */
const PAINTED_APART = /^(?:accent|muted)-(?:accent-contrast|border)$|^text-accent-contrast$/u;

describe('shape labels in the web deck and the PowerPoint file', () => {
  it.each(presetNames())('are the same colour: %s', (theme) => {
    const input = { ...deck(), theme };
    const web = webInks(compileDeck(input, { allowOverflow: true }).html);
    const file = fileInks(exportDeckPptx(input, { allowFallback: true }).bytes);
    expect(web.size).toBe(COLOR_ROLES.length * FILLS.length);
    const apart = [...web].filter(([id, ink]) => !PAINTED_APART.test(id) && file.get(id) !== ink);
    expect(apart.map(([id, ink]) => `${id}: web ${ink}, file ${file.get(id)}`)).toEqual([]);
  });

  it('keep an author colour and report the same shapes', () => {
    const reported = (diagnostics: { nodeId?: string; details?: Record<string, unknown> }[]) =>
      diagnostics
        .filter((d) => d.details?.rule === 'ui/text-contrast')
        .map((d) => d.nodeId ?? '')
        .filter((id) => !PAINTED_APART.test(id));
    const web = compileDeck(deck('accent'), { allowOverflow: true });
    const file = exportDeckPptx(deck('accent'), { allowFallback: true });
    const inBoth = new Set(reported(web.diagnostics));
    expect(reported(file.diagnostics).filter((id) => !inBoth.has(id))).toEqual([]);
    expect(reported(file.diagnostics).length).toBeGreaterThan(0);
  });
});
