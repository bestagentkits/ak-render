/**
 * Design findings a script can measure: text that does not fit, text that is
 * hard to read, colours and fonts that drifted from the tokens, and fonts the
 * design cannot draw with. It reads the design as it is drawn and changes
 * nothing. What it cannot measure it counts instead of guessing.
 */
import { contrastRatio, hexChannels } from '../../audit/color-contrast.js';
import { resolveToken } from '../../design/resolve.js';
import type { DesignDocument, DesignNode, TextNode } from '../../design/types.js';
import { apply, invert, multiply } from '../geometry/affine.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { layerPaint } from '../vector/paint.js';
import { clip } from './answers.js';
import { sceneOf } from './net-effect.js';
import { paintOrder } from './paint-order.js';

export type AuditRule = 'overflow' | 'contrast' | 'token-drift' | 'missing-font';

export interface Finding {
  rule: AuditRule;
  severity: 'error' | 'warning' | 'info';
  /** The layer, as `<instance>/<definition layer>` inside an instance. */
  objectId: string;
  measured: unknown;
  expected: unknown;
  /** A command that would settle it, to send through preview. */
  fix?: { type: 'set'; id: string; props: Record<string, unknown> };
}

export interface AuditResult {
  findings: Finding[];
  /** Text layers whose background is a picture or a gradient. */
  unmeasured: number;
}

/** Channel distance up to which a literal colour reads as a token that drifted. */
const DRIFT = 16;
/** Size from which text counts as large for contrast, in pixels, and when bold. */
const LARGE = 24;
const LARGE_BOLD = 18.66;
/** The longest fix that is put in a finding. */
const FIX_CHARS = 2000;

const round = (value: number) => Math.round(value * 100) / 100;

function overflow(scene: ResolvedScene, item: SceneItem): Finding[] {
  const out: Finding[] = [];
  const { shown, text, key } = item;
  if (text && (text.overflow.x || text.overflow.y)) {
    const height = Math.ceil(text.height);
    out.push({
      rule: 'overflow',
      severity: 'error',
      objectId: clip(key, 200),
      measured: { width: round(text.width), height: round(text.height) },
      expected: { width: round(shown.width), height: round(shown.height) },
      // Growing the box settles only a height, and only of a layer a command can name.
      ...(!text.overflow.x && !key.includes('/')
        ? { fix: { type: 'set', id: key, props: { height } } as const }
        : {}),
    });
  }
  const cut = item.node.type === 'group' ? undefined : cutBy(scene, item);
  if (cut)
    out.push({
      rule: 'overflow',
      severity: 'warning',
      objectId: clip(key, 200),
      measured: {
        x: round(cut.box.x),
        y: round(cut.box.y),
        width: round(cut.box.width),
        height: round(cut.box.height),
      },
      expected: {
        inside: { width: round(cut.holder.shown.width), height: round(cut.holder.shown.height) },
      },
    });
  return out;
}

/**
 * The nearest box above a layer that cuts it, with the layer's upright box in
 * that box's space. A clipping box cuts, and so does the edge of a top artboard
 * or frame, which is all that export draws of it. Turns and places along the way
 * are counted.
 */
function cutBy(scene: ResolvedScene, item: SceneItem) {
  const spare = 0.5;
  const { width, height, matrix } = item.shown;
  for (let at = item.shown.parent; at !== null; ) {
    const holder = scene.items.get(at);
    if (!holder) break;
    at = holder.shown.parent;
    const exported =
      at === null && (holder.node.type === 'artboard' || holder.node.type === 'frame');
    const inverse = holder.shown.clip || exported ? invert(holder.shown.matrix) : undefined;
    if (!inverse) continue;
    const into = multiply(inverse, matrix);
    const corners = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height },
    ].map((corner) => apply(into, corner));
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    const box = {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
    };
    if (
      box.x < -spare ||
      box.y < -spare ||
      box.x + box.width > holder.shown.width + spare ||
      box.y + box.height > holder.shown.height + spare
    )
      return { holder, box };
  }
  return undefined;
}

type Rgb = [number, number, number];

const alphaOf = (hex: string): number => {
  const digits = hex.slice(1);
  if (digits.length === 4) return Number.parseInt(`${digits[3]}${digits[3]}`, 16) / 255;
  return digits.length === 8 ? Number.parseInt(digits.slice(6), 16) / 255 : 1;
};
const over = (top: Rgb, alpha: number, under: Rgb): Rgb =>
  top.map((channel, at) => channel * alpha + (under[at] as number) * (1 - alpha)) as Rgb;
const hexOf = (rgb: Rgb) =>
  `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;

const bounds = (item: SceneItem) => item.shown.bounds;

function contains(outer: SceneItem, inner: SceneItem): boolean {
  const a = bounds(outer);
  const b = bounds(inner);
  return (
    a.x <= b.x + 0.5 &&
    a.y <= b.y + 0.5 &&
    a.x + a.width >= b.x + b.width - 0.5 &&
    a.y + a.height >= b.y + b.height - 0.5
  );
}

function touches(a: SceneItem, b: SceneItem): boolean {
  const one = bounds(a);
  const two = bounds(b);
  return (
    one.x < two.x + two.width &&
    two.x < one.x + one.width &&
    one.y < two.y + two.height &&
    two.y < one.y + one.height
  );
}

/** A colour behind the text; undefined where colours mix and none can be told. */
type Behind = Rgb | undefined;

/** `top` shown at `opacity` over `under`, as a group is composited. */
const blend = (top: Behind, opacity: number, under: Behind): Behind => {
  if (opacity >= 1) return top;
  if (opacity <= 0) return under;
  return top && under ? over(top, opacity, under) : undefined;
};

/** `color` with the fills of one layer painted on it, where they reach the text. */
function filled(scene: ResolvedScene, color: Behind, item: SceneItem, text: SceneItem): Behind {
  const { node } = item;
  // Glyphs of another text layer are not a background.
  if ((node.type === 'text' && item !== text) || !touches(item, text)) return color;
  let out = node.type === 'image' ? undefined : color;
  for (const paint of layerPaint(scene.document, node).fills) {
    // A round or slanted layer, or one that covers only part, mixes colours.
    const whole =
      item === text ||
      (contains(item, text) &&
        (node.type !== 'shape' || node.shape === 'rectangle') &&
        node.type !== 'path' &&
        !node.rotation);
    if (!whole || paint.kind !== 'solid') {
      out = undefined;
      continue;
    }
    const solid = hexChannels(paint.color) as Rgb;
    if (paint.alpha >= 1) out = solid;
    else if (out) out = over(solid, paint.alpha, out);
  }
  return out;
}

/** `color` with a whole layer painted on it: its fills, what it holds, its opacity. */
function painted(scene: ResolvedScene, color: Behind, key: string, text: SceneItem): Behind {
  const item = scene.items.get(key);
  if (!item || item.shown.hidden || (item.shown.clip && !touches(item, text))) return color;
  let out = filled(scene, color, item, text);
  for (const child of item.shown.children) out = painted(scene, out, child, text);
  return blend(out, item.node.opacity ?? 1, color);
}

/**
 * The colour behind a text layer, white where nothing is painted, and how a
 * colour of its glyphs ends up on the canvas. Each translucent layer around the
 * text is composited once, with all it holds.
 */
function behind(scene: ResolvedScene, text: SceneItem) {
  const chain = [text];
  for (let at = text.shown.parent; at !== null; ) {
    const item = scene.items.get(at);
    if (!item) break;
    chain.unshift(item);
    at = item.shown.parent;
  }
  const levels: Array<{ opacity: number; under: Behind }> = [];
  let color: Behind = [255, 255, 255];
  let siblings = scene.roots;
  for (const item of chain) {
    for (const key of siblings) {
      if (key === item.key) break;
      color = painted(scene, color, key, text);
    }
    levels.push({ opacity: item.node.opacity ?? 1, under: color });
    color = filled(scene, color, item, text);
    siblings = item.shown.children;
  }
  const shown = (top: Behind) =>
    levels.reduceRight((out, level) => blend(out, level.opacity, level.under), top);
  return { inner: color, shown };
}

function contrast(scene: ResolvedScene, item: SceneItem): Finding | 'unmeasured' | undefined {
  const { inner, shown } = behind(scene, item);
  const background = shown(inner);
  if (!inner || !background) return 'unmeasured';
  let worst: { ratio: number; needed: number; color: string } | undefined;
  for (const line of item.text?.lines ?? [])
    for (const fragment of line.fragments) {
      if (fragment.tab || fragment.gap || fragment.shaped.trim() === '') continue;
      const { fontSize, fontWeight, color = '#000000' } = fragment.style;
      const needed = fontSize >= LARGE || (fontSize >= LARGE_BOLD && fontWeight >= 700) ? 3 : 4.5;
      const ink = shown(over(hexChannels(color) as Rgb, alphaOf(color), inner)) as Rgb;
      const ratio = contrastRatio(hexOf(ink), hexOf(background));
      if (ratio < needed && (!worst || ratio < worst.ratio)) worst = { ratio, needed, color };
    }
  if (!worst) return undefined;
  return {
    rule: 'contrast',
    severity: 'error',
    objectId: clip(item.key, 200),
    measured: { ratio: round(worst.ratio), color: worst.color, background: hexOf(background) },
    expected: { ratio: worst.needed },
  };
}

function fonts(item: SceneItem): Finding[] {
  const out: Finding[] = [];
  const text = item.text;
  if (!text) return out;
  for (const substitution of text.substitutions)
    if (substitution.reason === 'missing-family')
      out.push({
        rule: 'missing-font',
        severity: 'error',
        objectId: clip(item.key, 200),
        measured: { used: clip(substitution.used) },
        expected: { family: clip(substitution.requested) },
      });
  if (text.missing.length > 0)
    out.push({
      rule: 'missing-font',
      severity: 'error',
      objectId: clip(item.key, 200),
      measured: { missingGlyphs: clip(text.missing.map((range) => range.text).join(''), 24) },
      expected: { glyphs: 'a font that has them' },
    });
  return out;
}

/** The places of a layer that hold a literal colour or font, with a way to set each. */
function literals(node: DesignNode) {
  const found: Array<{
    field: string;
    type: 'color' | 'font';
    value: string;
    holder: object;
    key: string;
  }> = [];
  const copy = JSON.parse(JSON.stringify(node)) as Record<string, unknown>;
  const walk = (field: string, value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) walk(field, entry);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    for (const [key, held] of Object.entries(value)) {
      if ((key === 'color' || key === 'fontFamily') && typeof held === 'string')
        found.push({
          field,
          type: key === 'color' ? 'color' : 'font',
          value: held,
          holder: value,
          key,
        });
      else walk(field, held);
    }
  };
  for (const field of ['fills', 'strokes', 'shadows', 'textStyle', 'runs'])
    walk(field, copy[field]);
  return { found, copy };
}

type Channels = readonly number[];

const channelsOf = (value: string): Channels => [...hexChannels(value), alphaOf(value) * 255];

const distance = (one: Channels, two: Channels): number =>
  Math.max(...one.map((channel, at) => Math.abs(channel - (two[at] as number))));

interface Token {
  name: string;
  value: string;
}

interface Near {
  token: Token;
  far: number;
}

/**
 * How to find the token nearest to a literal value. The tokens are listed and
 * parsed once for an audit, and each value is looked up once; of tokens equally
 * near, the first listed wins.
 */
function tokenIndex(document: DesignDocument) {
  const colors: Array<Token & { channels: Channels }> = [];
  const others = new Map<string, Token>();
  const keyOf = (type: string, value: string) => `${type}\n${value.toLowerCase()}`;
  for (const [name, { type }] of Object.entries(document.tokens ?? {})) {
    const value = resolveToken(document, name);
    if (typeof value !== 'string') continue;
    if (type === 'color') colors.push({ name, value, channels: channelsOf(value) });
    else if (!others.has(keyOf(type, value))) others.set(keyOf(type, value), { name, value });
  }
  const found = new Map<string, Near | undefined>();
  const look = (type: string, value: string): Near | undefined => {
    if (type !== 'color') {
      const token = others.get(keyOf(type, value));
      return token && { token, far: 0 };
    }
    const channels = channelsOf(value);
    let near: Near | undefined;
    for (const token of colors) {
      const far = distance(channels, token.channels);
      if (!near || far < near.far) near = { token, far };
    }
    return near;
  };
  return (type: string, value: string): Near | undefined => {
    const key = `${type}\n${value}`;
    if (!found.has(key)) found.set(key, look(type, value));
    return found.get(key);
  };
}

function drift(
  document: DesignDocument,
  id: string,
  nearest: ReturnType<typeof tokenIndex>,
): Finding[] {
  const node = document.nodes[id] as DesignNode;
  const { found, copy } = literals(node);
  const fields = new Map<string, Finding>();
  const findings = found.flatMap(({ field, type, value, holder, key }): Finding[] => {
    const near = nearest(type, value);
    if (!near || near.far > DRIFT) return [];
    (holder as Record<string, unknown>)[key] = { token: near.token.name };
    const finding: Finding = {
      rule: 'token-drift',
      severity: near.far === 0 ? 'info' : 'warning',
      objectId: clip(id, 200),
      measured: { field, value },
      expected: { token: clip(near.token.name), value: near.token.value },
    };
    if (!fields.has(field)) fields.set(field, finding);
    return [finding];
  });
  // One command for each field replaces all its literals. One too long to
  // send back in a reply is left out; the findings still name each value.
  for (const [field, finding] of fields) {
    const fix = { type: 'set' as const, id, props: { [field]: copy[field] } };
    if (JSON.stringify(fix).length <= FIX_CHARS) finding.fix = fix;
  }
  return findings;
}

/** Audit the whole design, or only the layers `only` accepts. */
export function auditDesign(
  document: DesignDocument,
  only: (id: string) => boolean = () => true,
  scene: ResolvedScene = sceneOf(document),
): AuditResult {
  const findings: Finding[] = [];
  let unmeasured = 0;
  const nearest = tokenIndex(document);
  for (const item of paintOrder(scene)) {
    const owner = item.key.split('/')[0] as string;
    if (!only(owner)) continue;
    findings.push(...overflow(scene, item), ...fonts(item));
    if (item.node.type === 'text' && (item.node as TextNode).text.trim() !== '') {
      const found = contrast(scene, item);
      if (found === 'unmeasured') unmeasured += 1;
      else if (found) findings.push(found);
    }
    if (!item.key.includes('/')) findings.push(...drift(document, item.key, nearest));
  }
  return { findings, unmeasured };
}

/** What tells apart two findings of one rule on one layer. */
function kindOf(finding: Finding): string {
  const measured = finding.measured as { field?: string; missingGlyphs?: string };
  const expected = finding.expected as { family?: string; inside?: object };
  const what =
    finding.rule === 'overflow'
      ? expected.inside
        ? 'cut'
        : 'text'
      : finding.rule === 'token-drift'
        ? measured.field
        : finding.rule === 'missing-font'
          ? (expected.family ?? 'glyphs')
          : '';
  return JSON.stringify([finding.rule, finding.objectId, what]);
}

/** How far the paint or text of a finding passes its box, on each side that has a limit. */
function excess(finding: Finding): number[] {
  const measured = finding.measured as { x?: number; y?: number; width: number; height: number };
  const expected = finding.expected as { width?: number; height?: number; inside?: Finding };
  const room = (expected.inside ?? expected) as { width: number; height: number };
  const { x = 0, y = 0, width, height } = measured;
  return [-x, -y, x + width - room.width, y + height - room.height].map((v) => Math.max(0, v));
}

/** Whether `now` is measurably worse than `was`, a finding of the same kind. */
function worse(was: Finding, now: Finding): boolean {
  if (now.rule === 'overflow') {
    const before = excess(was);
    return excess(now).some((value, side) => value > (before[side] as number) + 0.5);
  }
  if (now.rule === 'contrast') {
    const ratio = (f: Finding) => (f.measured as { ratio: number }).ratio;
    return ratio(now) < ratio(was) - 0.01;
  }
  if (now.rule === 'token-drift') return was.severity === 'info' && now.severity === 'warning';
  const glyphs = (f: Finding) => (f.measured as { missingGlyphs?: string }).missingGlyphs ?? '';
  return [...glyphs(now)].some((char) => !glyphs(was).includes(char));
}

/**
 * The findings of `after` that are new: `before` had none of the same rule, layer
 * and kind, or it has got measurably worse since.
 */
export function introduced(before: AuditResult, after: AuditResult): Finding[] {
  const known = new Map<string, Finding[]>();
  for (const finding of before.findings) {
    const held = known.get(kindOf(finding));
    if (held) held.push(finding);
    else known.set(kindOf(finding), [finding]);
  }
  return after.findings.filter((finding) => {
    const held = known.get(kindOf(finding));
    // Each earlier finding answers for one later one.
    const was = held?.shift();
    return was === undefined || worse(was, finding);
  });
}
