/**
 * Design findings a script can measure: text that does not fit, text that is
 * hard to read, colours and fonts that drifted from the tokens, and fonts the
 * design cannot draw with. It reads the design as it is drawn and changes
 * nothing. What it cannot measure it counts instead of guessing.
 */
import { contrastRatio, hexChannels } from '../../audit/color-contrast.js';
import { resolveToken } from '../../design/resolve.js';
import type { DesignDocument, DesignNode, TextNode } from '../../design/types.js';
import type { ResolvedScene, SceneItem } from '../render/resolved.js';
import { brief, clip } from './answers.js';
import { sceneOf } from './grants.js';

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

const round = (value: number) => Math.round(value * 100) / 100;

/** Scene items in paint order, back to front. */
function paintOrder(scene: ResolvedScene): SceneItem[] {
  const out: SceneItem[] = [];
  const stack = [...scene.roots].reverse();
  while (stack.length > 0) {
    const item = scene.items.get(stack.pop() as string);
    if (!item || item.shown.hidden) continue;
    out.push(item);
    for (let at = item.shown.children.length - 1; at >= 0; at -= 1)
      stack.push(item.shown.children[at] as string);
  }
  return out;
}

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
  const parent = shown.parent === null ? undefined : scene.items.get(shown.parent);
  if (parent?.shown.clip) {
    const spare = 0.5;
    const cut =
      shown.x < -spare ||
      shown.y < -spare ||
      shown.x + shown.width > parent.shown.width + spare ||
      shown.y + shown.height > parent.shown.height + spare;
    if (cut)
      out.push({
        rule: 'overflow',
        severity: 'warning',
        objectId: clip(key, 200),
        measured: {
          x: round(shown.x),
          y: round(shown.y),
          width: round(shown.width),
          height: round(shown.height),
        },
        expected: {
          inside: { width: round(parent.shown.width), height: round(parent.shown.height) },
        },
      });
  }
  return out;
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

interface Painted {
  item: SceneItem;
  opacity: number;
}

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

/** The colour behind a text layer, white where nothing is painted; undefined when mixed. */
function backgroundOf(below: Painted[], text: SceneItem): Rgb | undefined {
  let color: Rgb | undefined = [255, 255, 255];
  for (const { item, opacity } of below) {
    const { node } = item;
    if (node.type === 'text' || !touches(item, text)) continue;
    const paints = node.fills ?? [];
    if (node.type === 'image') color = undefined;
    for (const paint of paints) {
      // A round or slanted layer, or one that covers only part, mixes colours.
      const whole =
        contains(item, text) &&
        (node.type !== 'shape' || node.shape === 'rectangle') &&
        node.type !== 'path' &&
        !node.rotation;
      if (!whole || paint.kind !== 'solid' || typeof paint.color !== 'string') {
        color = undefined;
        continue;
      }
      const alpha = alphaOf(paint.color) * (paint.opacity ?? 1) * opacity;
      const solid = hexChannels(paint.color) as Rgb;
      if (alpha >= 1) color = solid;
      else if (color) color = over(solid, alpha, color);
    }
  }
  return color;
}

function contrast(item: SceneItem, background: Rgb, opacity: number): Finding | undefined {
  let worst: { ratio: number; needed: number; color: string } | undefined;
  for (const line of item.text?.lines ?? [])
    for (const fragment of line.fragments) {
      if (fragment.tab || fragment.gap || fragment.shaped.trim() === '') continue;
      const { fontSize, fontWeight, color = '#000000' } = fragment.style;
      const needed = fontSize >= LARGE || (fontSize >= LARGE_BOLD && fontWeight >= 700) ? 3 : 4.5;
      const ink = over(hexChannels(color) as Rgb, alphaOf(color) * opacity, background);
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

function distance(a: string, b: string): number {
  const one = hexChannels(a);
  const two = hexChannels(b);
  return Math.max(
    ...one.map((channel, at) => Math.abs(channel - (two[at] as number))),
    Math.abs(alphaOf(a) - alphaOf(b)) * 255,
  );
}

function drift(document: DesignDocument, id: string): Finding[] {
  const node = document.nodes[id] as DesignNode;
  const tokens = Object.entries(document.tokens ?? {}).flatMap(([name, token]) => {
    const value = resolveToken(document, name);
    return typeof value === 'string' ? [{ name, type: token.type, value }] : [];
  });
  if (tokens.length === 0) return [];
  const { found, copy } = literals(node);
  return found.flatMap(({ field, type, value, holder, key }): Finding[] => {
    const near = tokens
      .filter((token) => token.type === type)
      .map((token) => ({
        token,
        far:
          type === 'color'
            ? distance(value, token.value)
            : token.value.toLowerCase() === value.toLowerCase()
              ? 0
              : Number.POSITIVE_INFINITY,
      }))
      .sort((a, b) => a.far - b.far)[0];
    if (!near || near.far > DRIFT) return [];
    // The fix replaces this one literal; earlier ones of the field are already replaced.
    (holder as Record<string, unknown>)[key] = { token: near.token.name };
    return [
      {
        rule: 'token-drift',
        severity: near.far === 0 ? 'info' : 'warning',
        objectId: clip(id, 200),
        measured: { field, value },
        expected: { token: clip(near.token.name), value: near.token.value },
        fix: { type: 'set', id, props: { [field]: structuredClone(copy[field]) } },
      },
    ];
  });
}

/** Audit the whole design, or only the layers `only` accepts. */
export function auditDesign(
  document: DesignDocument,
  only: (id: string) => boolean = () => true,
  scene: ResolvedScene = sceneOf(document),
): AuditResult {
  const findings: Finding[] = [];
  let unmeasured = 0;
  const below: Painted[] = [];
  const opacities = new Map<string, number>();
  for (const item of paintOrder(scene)) {
    const parent = item.shown.parent;
    const opacity = (item.node.opacity ?? 1) * (parent === null ? 1 : (opacities.get(parent) ?? 1));
    opacities.set(item.key, opacity);
    const owner = item.key.split('/')[0] as string;
    if (only(owner)) {
      findings.push(...overflow(scene, item), ...fonts(item));
      if (item.node.type === 'text' && (item.node as TextNode).text.trim() !== '') {
        const background = backgroundOf(below, item);
        if (!background) unmeasured += 1;
        else {
          const found = contrast(item, background, opacity);
          if (found) findings.push(found);
        }
      }
      if (!item.key.includes('/')) findings.push(...drift(document, item.key));
    }
    below.push({ item, opacity });
  }
  return { findings, unmeasured };
}

/** The findings of `after` that `before` did not have. */
export function introduced(before: AuditResult, after: AuditResult): Finding[] {
  const known = new Set(
    before.findings.map((f) => JSON.stringify([f.rule, f.objectId, brief(f.measured)])),
  );
  return after.findings.filter(
    (f) => !known.has(JSON.stringify([f.rule, f.objectId, brief(f.measured)])),
  );
}
