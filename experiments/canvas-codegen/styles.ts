import type { PreparedFrame } from '../../src/canvas/io/export-frame.js';
import { type CssDeclarations, layerCss } from '../../src/canvas/layout/css.js';
import type { SceneItem } from '../../src/canvas/render/resolved.js';
import {
  type DesignDocument,
  isTokenRef,
  type LayoutContainer,
  resolveToken,
  type TextNode,
} from '../../src/design/index.js';

// Only these compiler-owned classes reach Tailwind. Never ask it to scan design text.
const utilities = new Map(
  Object.entries({
    'box-sizing:border-box': 'box-border',
    'position:relative': 'relative',
    'position:absolute': 'absolute',
    'display:flex': 'flex',
    'display:block': 'block',
    'flex-direction:row': 'flex-row',
    'flex-direction:column': 'flex-col',
    'align-items:center': 'items-center',
    'align-items:flex-start': 'items-start',
    'align-items:flex-end': 'items-end',
    'justify-content:space-between': 'justify-between',
    'justify-content:center': 'justify-center',
    'justify-content:flex-start': 'justify-start',
    'justify-content:flex-end': 'justify-end',
    'align-self:stretch': 'self-stretch',
    'align-content:flex-start': 'content-start',
    'flex-wrap:nowrap': 'flex-nowrap',
    'flex-wrap:wrap': 'flex-wrap',
    'flex:0 0 auto': 'flex-none',
    'overflow:hidden': 'overflow-hidden',
    'width:100%': 'w-full',
    'height:auto': 'h-auto',
    'min-width:0': 'min-w-0',
    'min-height:0': 'min-h-0',
    'margin:0': 'm-0',
    'white-space:pre-wrap': 'whitespace-pre-wrap',
  }),
);

const string = (s: string) =>
  `"${s.replace(/[^a-zA-Z0-9 -]/gu, (c) => `\\${c.codePointAt(0)?.toString(16)} `)}"`;
// A leading paragraph break can leave one or more lines without fragments.
// Styled runs are rejected by the caller, so one populated style is sufficient.
export function visibleStyle(item: SceneItem) {
  for (const line of item.text?.lines ?? []) {
    const fragment = line.fragments.find((part) => part.shaped.trim().length > 0);
    if (fragment) return fragment.style;
  }
  return undefined;
}

export class Styles {
  readonly variables = new Map<string, { name: string; value: string }>();
  readonly classes = new Set<string>();
  readonly rules: string[] = [];
  constructor(private readonly doc: DesignDocument) {}

  /** Only the tokens actually used by visible layers are published. Numeric
   * variables are unitless so one token can serve scale and length values. */
  private value(
    raw: unknown,
    value: number | string,
    unit: '' | 'px' | 'font' | 'color' = '',
  ): string {
    if (
      typeof value === 'number'
        ? !Number.isFinite(value)
        : unit !== 'font' && !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)
    )
      throw new Error('Invalid style literal');
    const literal = unit === 'font' ? string(String(value)) : String(value);
    if (!isTokenRef(raw)) return literal + (unit === 'px' ? 'px' : '');
    if (resolveToken(this.doc, raw.token) !== value)
      throw new Error(`Token ${raw.token} cannot be represented without clamping`);
    const name = `--ak-${raw.token.replace(/[^A-Za-z0-9-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`)}`;
    this.variables.set(raw.token, { name, value: literal });
    return unit === 'px' ? `calc(var(${name}) * 1px)` : `var(${name})`;
  }

  layer(frame: PreparedFrame, item: SceneItem, id: string, fluid: boolean): string {
    const { node, shown, key } = item;
    const source = shown.node;
    const definition =
      source.type === 'instance' ? this.doc.nodes[source.component as string] : source;
    const rule = layerCss(frame.scene.layout, key);
    if (!rule || rule.wrapper) throw new Error('No single CSS box for the layer');
    const css: CssDeclarations = { ...rule.style, margin: '0' };
    if (key === frame.frameId) {
      // A nested frame becomes the root of its own coordinate system.
      delete css.left;
      delete css.top;
      delete css.flex;
      delete css['align-self'];
      css.position = 'relative';
      // Match the outer viewport in frameHtml even when the chosen frame itself
      // has clip disabled in the editable document.
      css.overflow = 'hidden';
      css.width = fluid ? '100%' : `${shown.width}px`;
      if (fluid) css['max-width'] = `${shown.width}px`;
      css.height = shown.sizing.height === 'hug' ? 'auto' : `${shown.height}px`;
    }
    const layout =
      definition && 'layout' in definition
        ? (definition.layout as LayoutContainer | undefined)
        : undefined;
    if (shown.layout && layout) {
      css.gap = this.value(layout.gap, shown.layout.gap, 'px');
      const p = shown.layout.padding;
      const raw = layout.padding;
      css.padding = [p.top, p.right, p.bottom, p.left]
        .map((n, i) => this.value(Array.isArray(raw) ? raw[i] : raw, n, 'px'))
        .join(' ');
    }
    if (node.opacity !== undefined) css.opacity = String(node.opacity);
    const fill = node.fills?.[0];
    if (fill?.kind === 'solid') {
      const raw = (source.fills ?? definition?.fills)?.[0];
      css['background-color'] = this.value(
        raw?.kind === 'solid' ? raw.color : undefined,
        fill.color as string,
        'color',
      );
    }
    if (node.type === 'shape' && node.shape === 'ellipse') css['border-radius'] = '50%';
    else if (node.radius !== undefined)
      css['border-radius'] = this.value(
        source.radius ?? definition?.radius,
        node.radius as number,
        'px',
      );
    if (node.type === 'text') {
      const text = node as TextNode;
      const raw = (source as TextNode).textStyle;
      const font = visibleStyle(item);
      if (!font) throw new Error('No visible text fragment to style');
      // A terminal break ends the preceding line in CSS. A generated zero-width
      // space gives the last empty line its height without changing textContent.
      if (/[\r\n]$/u.test(text.text)) this.rules.push(`.${id}::after{content:"\\200b"}`);
      Object.assign(css, {
        display: 'block',
        'white-space': 'pre-wrap',
        'overflow-wrap': 'anywhere',
        'font-family': this.value(raw?.fontFamily, font.family, 'font'),
        'font-size': this.value(raw?.fontSize, font.fontSize, 'px'),
        'font-weight': this.value(raw?.fontWeight, font.fontWeight),
        'line-height': this.value(raw?.lineHeight, font.lineHeight),
        'letter-spacing': this.value(raw?.letterSpacing, font.letterSpacing, 'px'),
        'font-style': font.italic ? 'italic' : 'normal',
        'font-kerning': 'none',
        'font-variant-ligatures': 'none',
        'font-synthesis': 'none',
        'text-rendering': 'geometricPrecision',
        'text-align': text.align ?? 'left',
        'text-decoration':
          font.decoration === 'strikethrough' ? 'line-through' : (font.decoration ?? 'none'),
        color: this.value(raw?.color, font.color ?? '#000000', 'color'),
      });
    }
    const classes = [id];
    const declarations: string[] = [];
    for (const [name, value] of Object.entries(css)) {
      const utility = utilities.get(`${name}:${value}`);
      if (utility) {
        this.classes.add(`tw-${utility}`);
        classes.push(`tw-${utility}`);
      } else declarations.push(`${name}:${value}`);
    }
    if (declarations.length) this.rules.push(`.${id}{${declarations.join(';')}}`);
    return classes.join(' ');
  }

  css(root: string): string {
    const vars = [...this.variables.values()]
      .map(({ name, value }) => `${name}:${value}`)
      .join(';');
    return [`.${root}{${vars}}`, ...this.rules, ''].join('\n');
  }
}
