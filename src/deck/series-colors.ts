/**
 * The six series colours of a deck chart: the web deck's stylesheet and the
 * PowerPoint theme are both written from this table. A `share` mixes the role
 * into the background in sRGB.
 */

export type SeriesRole = 'accent' | 'success' | 'danger' | 'muted';

export const SERIES_COLORS: readonly { role: SeriesRole; share?: number }[] = [
  { role: 'accent' },
  { role: 'accent', share: 44 },
  { role: 'success' },
  { role: 'success', share: 45 },
  { role: 'danger' },
  { role: 'muted' },
];

const token = (role: SeriesRole | 'background'): string =>
  `var(--ak-color-${role === 'muted' ? 'text-muted' : role})`;

/** One `--s` rule per series class. */
export const SERIES_CSS = SERIES_COLORS.map(({ role, share }, i) => {
  const value =
    share === undefined
      ? token(role)
      : `color-mix(in srgb,${token(role)} ${share}%,${token('background')})`;
  return `.ak-chart-s${i}{--s:${value}}`;
}).join('\n');

/** `over` at `share` percent on `under`; both `#rrggbb`. */
export function mixHex(over: string, under: string, share: number): string {
  const channel = (color: string, at: number) => Number.parseInt(color.slice(1 + at, 3 + at), 16);
  return `#${[0, 2, 4]
    .map((at) =>
      Math.round((channel(over, at) * share + channel(under, at) * (100 - share)) / 100)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/** The six colours as `#rrggbb`, from the colour of each role. */
export function seriesHex(colors: Record<SeriesRole | 'background', string>): string[] {
  return SERIES_COLORS.map(({ role, share }) =>
    share === undefined ? colors[role] : mixHex(colors[role], colors.background, share),
  );
}
