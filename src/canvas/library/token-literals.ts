/**
 * The written forms of a token value. A design holds colours as hex and lengths
 * as plain pixels, so the other common CSS forms are converted on the way in.
 */
import type { TokenType } from '../../design/types.js';
import { isTokenValue } from './token-values.js';

export type Literal = { type: TokenType; value: string | number; note?: string } | string;

const COLOR = /^#[0-9a-f]{3,8}$/i;
const PIXELS = /^-?\d{1,9}(\.\d{1,6})?(px)?$/;
const REM = /^(-?\d{1,7}(?:\.\d{1,6})?|-?\.\d{1,6})rem$/i;
const REM_PIXELS = 16;
const FUNCTION = /^(rgba?|hsla?|oklch)\(([^()]{1,100})\)$/i;
/** `H S% L%`, as design systems write a colour to be put inside `hsl()`. */
const TRIPLET = /^-?[\d.]{1,9}(?:deg)?\s+[\d.]{1,9}%\s+[\d.]{1,9}%(?:\s*\/\s*[\d.]{1,9}%?)?$/;
/** Names whose three numbers are lengths, not a colour. */
const LENGTHS = /spac|size|position|padding|margin|inset|radius|gap|origin|shadow/i;
const NUMBER = /^-?(\d{1,9}(\.\d{1,9})?|\.\d{1,9})(%|deg)?$/i;

/** A number of a colour function; `whole` is what 100% stands for. */
function part(text: string | undefined, whole: number): number | undefined {
  if (text === undefined) return undefined;
  if (text.toLowerCase() === 'none') return 0;
  if (!NUMBER.test(text)) return undefined;
  const value = Number.parseFloat(text);
  return text.endsWith('%') ? (value / 100) * whole : value;
}

const unit = (value: number) => Math.min(1, Math.max(0, value));

function hex(channels: readonly number[], alpha: number): string {
  const two = (value: number) =>
    Math.round(unit(value) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${channels.map(two).join('')}${alpha < 1 ? two(alpha) : ''}`;
}

function fromHsl(hue: number, saturation: number, light: number): number[] {
  const a = saturation * Math.min(light, 1 - light);
  return [0, 8, 4].map((n) => {
    const k = (n + (((hue % 360) + 360) % 360) / 30) % 12;
    return light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
}

/** OKLCH to sRGB; `clipped` when the colour lies outside what sRGB can show. */
function fromOklch(light: number, chroma: number, hue: number) {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return {
    clipped: linear.some((v) => v < -0.0005 || v > 1.0005),
    channels: linear.map((v) => {
      const x = unit(v);
      return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
    }),
  };
}

/** `rgb()`, `hsl()` or `oklch()` as hex, or undefined when it is not one. */
function colour(text: string): { value: string; note: string } | undefined {
  const call = FUNCTION.exec(text);
  if (!call) return undefined;
  const kind = (call[1] as string).toLowerCase().slice(0, 3);
  const words = (call[2] as string).split(/[\s,/]+/).filter(Boolean);
  if (words.length < 3 || words.length > 4) return undefined;
  const alpha = words.length === 4 ? part(words[3], 1) : 1;
  const [one, two, three] = words;
  const note = (from: string) => `${from} read as sRGB hex`;
  if (kind === 'rgb') {
    const channels = [one, two, three].map((w) => part(w, 255));
    if (alpha === undefined || channels.some((c) => c === undefined)) return undefined;
    return {
      value: hex(
        (channels as number[]).map((c) => c / 255),
        alpha,
      ),
      note: note('rgb()'),
    };
  }
  if (kind === 'hsl') {
    const [h, s, l] = [part(one, 360), part(two, 100), part(three, 100)];
    if (h === undefined || s === undefined || l === undefined || alpha === undefined)
      return undefined;
    return { value: hex(fromHsl(h, unit(s / 100), unit(l / 100)), alpha), note: note('HSL') };
  }
  const [l, c, h] = [part(one, 1), part(two, 0.4), part(three, 360)];
  if (l === undefined || c === undefined || h === undefined || alpha === undefined)
    return undefined;
  const { channels, clipped } = fromOklch(l, c, h);
  return {
    value: hex(channels, alpha),
    note: clipped ? `${note('oklch()')}; clipped to the sRGB range` : note('oklch()'),
  };
}

/** The first family of a font stack, without quotes. */
function family(stack: string): string {
  const first = (stack.split(',')[0] ?? '').trim();
  const quote = first[0];
  return (quote === '"' || quote === "'") && first.endsWith(quote) ? first.slice(1, -1) : first;
}

/** The type and value a written string stands for, or why it is left out. */
export function literal(name: string, raw: string | number, hint?: TokenType): Literal {
  let text = String(raw).trim();
  let note: string | undefined;
  if (hint !== 'number' && hint !== 'font') {
    const triplet = TRIPLET.test(text) && !LENGTHS.test(name);
    const converted = colour(triplet ? `hsl(${text})` : text);
    if (converted) {
      text = converted.value;
      note = triplet ? 'a bare HSL triplet read as an HSL colour, in sRGB hex' : converted.note;
    }
  }
  if (hint !== 'color' && hint !== 'font') {
    const rem = REM.exec(text);
    if (rem) {
      text = String(Math.round(Number(rem[1]) * REM_PIXELS * 1e6) / 1e6);
      note = `rem read at ${REM_PIXELS} pixels to the rem`;
    }
  }
  let type = hint;
  if (!type) {
    if (COLOR.test(text)) type = 'color';
    else if (PIXELS.test(text)) type = 'number';
    else if (/font/i.test(name) && !/size|weight|line|spacing/i.test(name)) type = 'font';
    else return 'not a colour, a number in pixels or rem, or a font';
  }
  let value: string | number = text;
  if (type === 'number') {
    if (!PIXELS.test(text)) return 'only plain numbers and pixel or rem lengths are read';
    value = Number.parseFloat(text);
  }
  if (type === 'font') value = family(text);
  return isTokenValue(type, value)
    ? { type, value, ...(note ? { note } : {}) }
    : `not a value a ${type} token of a design can hold`;
}
