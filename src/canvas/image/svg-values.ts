/** The values SVG attributes hold: colours, lengths and transform lists. */
import { IDENTITY, type Matrix, multiply } from '../geometry/index.js';
import { type Color, parseColor } from '../vector/paint.js';

// The CSS named colours, as name and six hex digits.
const NAMED = new Map(
  (
    'aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc ' +
    'bisque:ffe4c4 black:000000 blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a ' +
    'burlywood:deb887 cadetblue:5f9ea0 chartreuse:7fff00 chocolate:d2691e coral:ff7f50 ' +
    'cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff darkblue:00008b ' +
    'darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9 ' +
    'darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc ' +
    'darkred:8b0000 darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f ' +
    'darkslategrey:2f4f4f darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff ' +
    'dimgray:696969 dimgrey:696969 dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 ' +
    'forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc ghostwhite:f8f8ff gold:ffd700 ' +
    'goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080 honeydew:f0fff0 ' +
    'hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa ' +
    'lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 ' +
    'lightcyan:e0ffff lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 ' +
    'lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a lightseagreen:20b2aa lightskyblue:87cefa ' +
    'lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de lightyellow:ffffe0 ' +
    'lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa ' +
    'mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371 ' +
    'mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 ' +
    'midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead ' +
    'navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 ' +
    'orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093 ' +
    'papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 ' +
    'purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 ' +
    'saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee ' +
    'sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd slategray:708090 slategrey:708090 ' +
    'snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 thistle:d8bfd8 ' +
    'tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5 ' +
    'yellow:ffff00 yellowgreen:9acd32'
  )
    .split(' ')
    .map((entry) => entry.split(':') as [string, string]),
);

const byte = (v: number) =>
  Math.round(Math.min(255, Math.max(0, v)))
    .toString(16)
    .padStart(2, '0');
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** A CSS colour, or `undefined` for anything else. */
export function cssColor(value: string): Color | undefined {
  if (value.length > 200) return undefined;
  const text = value.trim().toLowerCase();
  if (text === 'transparent') return { color: '#000000', alpha: 0 };
  const named = NAMED.get(text);
  if (named) return { color: `#${named}`, alpha: 1 };
  if (text.startsWith('#')) return parseColor(text);
  const call = /^(rgba?|hsla?)\(([^()]{1,100})\)$/.exec(text);
  if (!call) return undefined;
  const parts = (call[2] as string).split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return undefined;
  const hsl = (call[1] as string).startsWith('hsl');
  const numbers = parts.map((p, i) => (hsl && i === 0 ? degrees(p) : Number.parseFloat(p)));
  if (numbers.some((v) => !Number.isFinite(v))) return undefined;
  const percent = (i: number) => (parts[i] as string).endsWith('%');
  const alpha = parts.length === 4 ? clamp01((numbers[3] as number) / (percent(3) ? 100 : 1)) : 1;
  let channels: number[];
  if (!hsl) channels = numbers.slice(0, 3).map((v, i) => (percent(i) ? v * 2.55 : v));
  else {
    const h = (((numbers[0] as number) % 360) + 360) % 360;
    const s = clamp01((numbers[1] as number) / 100);
    const l = clamp01((numbers[2] as number) / 100);
    const a = s * Math.min(l, 1 - l);
    channels = [0, 8, 4].map((offset) => {
      const k = (offset + h / 30) % 12;
      return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
    });
  }
  return { color: `#${channels.map(byte).join('')}`, alpha };
}

const HUE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)?$/i;
const DEGREES = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

/** A hue in degrees; `NaN` when it is not an angle. */
function degrees(hue: string): number {
  const found = hue.length > 64 ? null : HUE.exec(hue);
  if (!found) return Number.NaN;
  return Number(found[1]) * DEGREES[(found[2]?.toLowerCase() ?? 'deg') as keyof typeof DEGREES];
}

export const hexWithAlpha = ({ color }: Color, alpha: number): string =>
  alpha >= 1 ? color : `${color}${byte(alpha * 255)}`;

const UNITS: Record<string, number> = {
  '': 1,
  px: 1,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  em: 16,
  ex: 8,
};
// Unambiguous, so that a long hostile value cannot make it backtrack.
const LENGTH =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)[ \t\r\n]*(px|pt|pc|in|cm|mm|em|ex|%)?$/;

/** Pixels; a percentage is of `whole`. `undefined` when the value is not a length. */
export function length(value: string | undefined, whole?: number): number | undefined {
  const text = value?.trim();
  const found = text === undefined || text.length > 64 ? null : LENGTH.exec(text);
  if (!found) return undefined;
  const unit = found[2] ?? '';
  const number = Number(found[1]);
  const result =
    unit === '%'
      ? whole === undefined
        ? undefined
        : (number * whole) / 100
      : number * (UNITS[unit] as number);
  return result !== undefined && Number.isFinite(result) ? result : undefined;
}

/** A number or percentage as a fraction from 0 to 1, as every opacity and stop offset is read. */
export function fraction(value: string | undefined, fallback: number): number {
  const found = length(value, 1);
  return found === undefined ? fallback : Math.min(1, Math.max(0, found));
}

/** A name cut between characters, without what UTF-8 or XML cannot carry. */
export function cleanName(text: string, limit: number): string {
  let cut = text.slice(0, limit);
  // A character the cut splits is dropped whole.
  if ((text.codePointAt(cut.length - 1) ?? 0) > 0xffff) cut = cut.slice(0, -1);
  return cut.replace(/\p{Cs}|[^\P{Cc}\t\n\r]/gu, '\ufffd');
}

const NUMBER = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const BETWEEN = /[\s,]*/y;

/**
 * Numbers as SVG writes them: a sign or a second decimal point starts the next
 * one. Anything else ends the list with `NaN`.
 */
export function numberList(value: string): number[] {
  const out: number[] = [];
  for (let at = 0; ; at = NUMBER.lastIndex) {
    BETWEEN.lastIndex = at;
    BETWEEN.exec(value);
    if (BETWEEN.lastIndex >= value.length) return out;
    NUMBER.lastIndex = BETWEEN.lastIndex;
    const found = NUMBER.exec(value);
    if (!found) return [...out, Number.NaN];
    out.push(Number(found[0]));
  }
}

/** A `transform` list; `undefined` when any of it cannot be read. */
export function parseTransform(value: string): Matrix | undefined {
  let result: Matrix = IDENTITY;
  const item = /[\s,]*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]{0,200})\)[\s,]*/y;
  let at = 0;
  while (at < value.length) {
    item.lastIndex = at;
    const found = item.exec(value);
    if (!found) return value.slice(at).trim() ? undefined : result;
    at = item.lastIndex;
    const name = found[1] as string;
    const n = numberList(found[2] as string);
    if (n.some((v) => !Number.isFinite(v))) return undefined;
    const [a = 0, b = 0, c = 0] = n;
    let next: Matrix;
    if (name === 'matrix' && n.length === 6) next = n as unknown as Matrix;
    else if (name === 'translate' && n.length >= 1 && n.length <= 2) next = [1, 0, 0, 1, a, b];
    else if (name === 'scale' && n.length >= 1 && n.length <= 2)
      next = [a, 0, 0, n.length === 2 ? b : a, 0, 0];
    else if (name === 'rotate' && (n.length === 1 || n.length === 3)) {
      const r = (a * Math.PI) / 180;
      const turn: Matrix = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
      next = multiply(multiply([1, 0, 0, 1, b, c], turn), [1, 0, 0, 1, -b, -c]);
    } else if (name === 'skewX' && n.length === 1)
      next = [1, 0, Math.tan((a * Math.PI) / 180), 1, 0, 0];
    else if (name === 'skewY' && n.length === 1)
      next = [1, Math.tan((a * Math.PI) / 180), 0, 1, 0, 0];
    else return undefined;
    result = multiply(result, next);
  }
  return result;
}
