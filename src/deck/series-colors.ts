/**
 * The series colours of a deck chart, chosen from the theme's own colours for
 * the background the chart sits on. The web deck and the PowerPoint export both
 * ask here, so a series has one colour in both.
 *
 * Every pair a chart can show together is told apart by lightness as well as
 * hue, so it survives red-green colour blindness.
 */

import { COLOR_ROLES, type ColorRole } from './types.js';

/** As many series as a deck chart accepts. */
export const SERIES_COUNT = 8;
export const MIN_CONTRAST = 3;
/** Smallest difference between two series, as Oklab distance times 100. */
export const MIN_DISTANCE = 12;
/** The same, as seen with protanopia and with deuteranopia. */
export const MIN_DISTANCE_COLOR_BLIND = 8;

export interface SeriesRoles {
  accent: string;
  success: string;
  danger: string;
  warning: string;
  info: string;
  muted: string;
  text: string;
  background: string;
}

type Triple = [number, number, number];

const linear = (color: string): Triple =>
  [0, 2, 4].map((at) => {
    const v = Number.parseInt(color.slice(1 + at, 3 + at), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as Triple;

const oklab = ([r, g, b]: Triple): Triple => {
  const l = Math.cbrt(Math.max(0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b));
  const m = Math.cbrt(Math.max(0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b));
  const s = Math.cbrt(Math.max(0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b));
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};

/** Full protanopia and deuteranopia on linear RGB (Machado et al., 2009). */
const BLIND: readonly (readonly Triple[])[] = [
  [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
];

interface Seen {
  color: string;
  full: Triple;
  blind: Triple[];
  luminance: number;
}

function seen(color: string): Seen {
  const rgb = linear(color);
  const through = BLIND.map((matrix) =>
    oklab(
      matrix.map((row) =>
        Math.min(1, Math.max(0, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2])),
      ) as Triple,
    ),
  );
  return {
    color,
    full: oklab(rgb),
    blind: through,
    luminance: 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2],
  };
}

const gap = (a: Triple, b: Triple): number =>
  100 * Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);

export function colorDistance(a: string, b: string): { full: number; blind: number } {
  const [one, two] = [seen(a), seen(b)];
  return {
    full: gap(one.full, two.full),
    blind: Math.min(...one.blind.map((lab, i) => gap(lab, two.blind[i] as Triple))),
  };
}

const ratio = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

export function seriesContrast(a: string, b: string): number {
  return ratio(seen(a).luminance, seen(b).luminance);
}

/** The colour of a lightness, chroma and hue, less saturated until a screen has it. */
function fromOklch(lightness: number, chroma: number, hue: number): string {
  for (let c = chroma; ; c -= 0.005) {
    const at = Math.max(0, c);
    const a = at * Math.cos(hue);
    const b = at * Math.sin(hue);
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (at > 0 && rgb.some((v) => v < -0.0005 || v > 1.0005)) continue;
    return `#${rgb
      .map((v) => {
        const x = Math.min(1, Math.max(0, v));
        const encoded = x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
        return Math.round(encoded * 255)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')}`;
  }
}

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

/** Lighter and darker, fuller and quieter versions of the hues given. */
function shades(sources: readonly { hue: number; chroma: number }[]): Seen[] {
  return sources.flatMap(({ hue, chroma }) =>
    [1, 0.55].flatMap((part) =>
      // No shade so near black or white that its hue no longer reads.
      Array.from({ length: 31 }, (_, i) => seen(fromOklch(0.34 + i * 0.02, chroma * part, hue))),
    ),
  );
}

const hueOf = (color: string): { hue: number; chroma: number } => {
  const [, a, b] = seen(color).full;
  return { hue: Math.atan2(b, a), chroma: Math.hypot(a, b) };
};

/** How far a pair is from the thresholds; 1 or more passes. */
function margin(a: Seen, b: Seen): number {
  let least = gap(a.full, b.full) / MIN_DISTANCE;
  // A plain loop: this runs for every candidate against every colour taken.
  for (let i = 0; i < a.blind.length && least > 0; i += 1) {
    const blind = gap(a.blind[i] as Triple, b.blind[i] as Triple) / MIN_DISTANCE_COLOR_BLIND;
    if (blind < least) least = blind;
  }
  return least;
}

export interface SeriesSet {
  colors: string[];
  /** False when a background leaves no room for eight that all pass. */
  complete: boolean;
}

const known = new Map<string, SeriesSet>();

/** The places the theme's own roles take, the ones that change last. */
const OWN_PLACES = [
  { at: 2, role: 'success' },
  { at: 4, role: 'danger' },
  { at: 5, role: 'muted' },
] as const;

/** Which of those places to keep, most first. */
const KEPT = [7, 3, 5, 6, 1, 2, 4, 0];

/**
 * Eight colours for one background. The first is the accent. Success, danger
 * and muted text keep their places where they pass; every other place takes the
 * shade of the theme's hues farthest from the rest, and only when those run out
 * a hue the theme does not have.
 */
export function seriesColors(roles: SeriesRoles): SeriesSet {
  const key = Object.values(roles).join();
  const cached = known.get(key);
  if (cached !== undefined) return cached;
  const background = seen(roles.background).luminance;
  const readable = (c: Seen): boolean => ratio(c.luminance, background) >= MIN_CONTRAST;
  const own = shades(
    [roles.accent, roles.success, roles.danger, roles.warning, roles.info].map(hueOf),
  ).filter(readable);
  const wheel = (chroma: number): Seen[] =>
    shades(Array.from({ length: 12 }, (_, i) => ({ hue: (i * Math.PI) / 6, chroma }))).filter(
      readable,
    );
  const accentChroma = Math.max(0.09, hueOf(roles.accent).chroma);
  const other = wheel(accentChroma);
  // Stronger shades come next; neon ones, black and white are the last resort.
  const strong = wheel(0.19);
  const extremes = [seen('#000000'), seen('#ffffff')].filter(readable);
  const last = [...wheel(0.3), ...extremes];
  const accent = seen(roles.accent);

  /** How clear `c` is of those taken; it stops once no better than `floor`. */
  const room = (c: Seen, taken: readonly (Seen | undefined)[], floor = -1): number => {
    let least = Number.MAX_VALUE;
    for (const t of taken) {
      if (t !== undefined) least = Math.min(least, margin(c, t));
      if (least <= floor) break;
    }
    return least;
  };
  /** The candidate farthest from those taken, which leaves room for more. */
  const widest = (
    pool: readonly Seen[],
    taken: readonly (Seen | undefined)[],
  ): Seen | undefined => {
    let best: Seen | undefined;
    let most = -1;
    for (const candidate of pool) {
      const clear = room(candidate, taken, most);
      if (clear > most) {
        best = candidate;
        most = clear;
      }
    }
    return best;
  };
  /** The accent, or where it cannot be read the readable shade nearest to it. */
  const first = readable(accent)
    ? accent
    : [...own, ...other, ...extremes].reduce((best, c) =>
        gap(c.full, accent.full) < gap(best.full, accent.full) ? c : best,
      );

  // Other shades to start the second place from, when the greedy start dead-ends.
  const starts = [undefined, ...own.filter((_, i) => i % 24 === 12)];

  const attempt = (kept: number, pools: readonly (readonly Seen[])[], start?: Seen) => {
    const places: (Seen | undefined)[] = Array(SERIES_COUNT).fill(undefined);
    places[0] = first;
    OWN_PLACES.forEach(({ at, role }, bit) => {
      const colour = seen(roles[role]);
      if (kept & (1 << bit) && readable(colour) && room(colour, places) >= 1) places[at] = colour;
    });
    if (start !== undefined && places[1] === undefined && room(start, places) >= 1) {
      places[1] = start;
    }
    let complete = true;
    for (let at = 1; at < SERIES_COUNT; at += 1) {
      if (places[at] !== undefined) continue;
      const passing = pools
        .map((pool) => widest(pool, places))
        .find((c) => c !== undefined && room(c, places) >= 1);
      if (passing === undefined) complete = false;
      // What cannot pass still stays readable and as far from the rest as it can.
      places[at] = passing ?? (widest(pools.flat(), places) as Seen);
    }
    return { places: places as Seen[], complete };
  };

  const plans = [
    [own, other],
    [[...own, ...other]],
    [own, other, strong],
    [[...own, ...other, ...strong]],
    [own, other, strong, last],
    [[...own, ...other, ...strong, ...last]],
  ];
  let found: { places: Seen[]; complete: boolean } | undefined;
  search: for (const pools of plans) {
    for (const start of starts) {
      for (const kept of KEPT) {
        const tried = attempt(kept, pools, start);
        if (tried.complete) {
          found = tried;
          break search;
        }
      }
    }
  }
  // Nothing passes: keep the set whose closest pair is farthest apart.
  if (found === undefined) {
    const closest = (places: readonly Seen[]) =>
      Math.min(...places.map((c, i) => room(c, places.slice(i + 1))));
    found = [0, 1, 7]
      .flatMap((kept) => plans.map((pools) => attempt(kept, pools)))
      .reduce((best, t) => (closest(t.places) > closest(best.places) ? t : best));
  }
  const set = { colors: found.places.map((c) => c.color), complete: found.complete };
  known.set(key, set);
  return set;
}

/**
 * The colour a chart is drawn on, and the theme's roles as they read there: on
 * an accent, muted or text slide the foreground roles flip, and status slides
 * are a light tint.
 */
export function rolesOn(colors: Record<ColorRole, string>, slide: ColorRole): SeriesRoles {
  const tinted = ['info', 'success', 'warning', 'danger'].includes(slide);
  const background = tinted ? mixHex(colors[slide], colors.background, 14) : colors[slide];
  const filled = slide === 'accent' || slide === 'muted';
  return {
    accent: filled ? colors['accent-contrast'] : colors.accent,
    success: colors.success,
    danger: colors.danger,
    warning: colors.warning,
    info: colors.info,
    muted: filled
      ? mixHex(colors['accent-contrast'], colors[slide], 82)
      : slide === 'text'
        ? mixHex(colors.background, colors.text, 72)
        : colors.muted,
    text: colors.text,
    background,
  };
}

/** Which colour a series or slice takes; past the table the colours come round. */
export function seriesSlot(index: number, total: number): number {
  // The last slice of a pie never repeats the first one it touches.
  if (index === total - 1 && index > 0 && index % SERIES_COUNT === 0) return 3;
  return index % SERIES_COUNT;
}

/** The class that gives a mark its series colour. */
export const SERIES_CSS = Array.from(
  { length: SERIES_COUNT },
  (_, i) => `.ak-chart-s${i}{--s:var(--ak-series-${i})}`,
).join('\n');

const hexColor = (value: string): string => {
  const digits = value.replace('#', '');
  const full = digits.length <= 4 ? [...digits].map((d) => d + d).join('') : digits;
  return `#${full.slice(0, 6).toLowerCase().padEnd(6, '0')}`;
};

/** Theme tokens as the colour roles of a deck. */
function fromTokens(tokens: Record<string, string>): Record<ColorRole, string> {
  return Object.fromEntries(
    COLOR_ROLES.map((role) => [
      role,
      hexColor(tokens[role === 'muted' ? 'color-text-muted' : `color-${role}`] ?? '#000000'),
    ]),
  ) as Record<ColorRole, string>;
}

/** The series variables for both schemes and every slide background in use. */
export function seriesCss(
  theme: { light: Record<string, string>; dark: Record<string, string> },
  slides: readonly ColorRole[],
): string {
  const used = [...new Set<ColorRole>(slides)].filter((slide) => slide !== 'background').sort();
  const rules = (tokens: Record<string, string>, root: string): string => {
    const colors = fromTokens(tokens);
    const vars = (slide: ColorRole): string =>
      seriesColors(rolesOn(colors, slide))
        .colors.map((color, i) => `--ak-series-${i}:${color}`)
        .join(';');
    return [
      `${root}{${vars('background')}}`,
      ...used.map((slide) => `${root} .ak-bg-${slide}{${vars(slide)}}`),
    ].join('');
  };
  return [
    rules(theme.light, ':root'),
    `@media (prefers-color-scheme:dark){${rules(theme.dark, ':root:not([data-theme="light"])')}}`,
    rules(theme.dark, ':root[data-theme="dark"]'),
  ].join('');
}
