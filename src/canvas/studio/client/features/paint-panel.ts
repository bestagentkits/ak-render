/**
 * Fills, strokes, shadows and corner radius of one layer. Every control edits
 * the one field it names and keeps the rest of the entry, tokens included.
 */

import { resolveTokens } from '../../../../design/resolve.js';
import type { DesignNode, Paint, Shadow, Stroke } from '../../../../design/types.js';
import { type StyleChange, setStyleCommands } from '../../../vector/edit.js';
import type { App } from '../app.js';
import { button, h } from '../dom.js';
import { type MessageKey, t } from '../i18n.js';
import { field, section } from '../inspector.js';
import { runEngine } from './engine.js';

const BLACK = '#000000';
const START: Paint = { kind: 'solid', color: '#d9d9d9' };

const percent = (value: number) => String(Math.round(value * 100));
const tidy = (value: number) => String(Math.round(value * 100) / 100);
const bounded = (value: string, low: number, high: number) =>
  Math.min(high, Math.max(low, Number(value)));

/** A label starts with a capital, whichever word of the sentence comes first. */
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const label = (name: string, index: number) => (index ? `${name} ${index + 1}` : name);

/** `#rrggbb` of a hex colour, and the alpha digits it carries. */
function split(color: unknown): { rgb: string; alpha: string } {
  const text = typeof color === 'string' ? color : '';
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])?$/iu.exec(text);
  const long = short
    ? `#${short
        .slice(1, 4)
        .map((c) => `${c}${c}`)
        .join('')}${short[4] ? short[4] + short[4] : ''}`
    : text;
  return /^#[0-9a-f]{6}([0-9a-f]{2})?$/iu.test(long)
    ? { rgb: long.slice(0, 7), alpha: long.slice(7) }
    : { rgb: BLACK, alpha: '' };
}

function swatch(
  name: string,
  shown: unknown,
  commit: (color: string) => void,
  short = name,
  /** The accessible name, when `name` does not hold the visible words. */
  spoken = name,
): HTMLElement {
  const { rgb, alpha } = split(shown);
  return h(
    'label',
    { class: 'field' },
    h('span', {}, short),
    h('input', {
      type: 'color',
      'data-field': name,
      'aria-label': spoken,
      value: rgb,
      onchange: (event: Event) => commit(`${(event.target as HTMLInputElement).value}${alpha}`),
    }),
  );
}

function choose<T extends string>(
  name: string,
  value: T,
  options: ReadonlyArray<readonly [T, MessageKey]>,
  commit: (value: T) => void,
  short = name,
): HTMLElement {
  const select = h(
    'select',
    {
      'data-field': name,
      'aria-label': name,
      onchange: (event: Event) => commit((event.target as HTMLSelectElement).value as T),
    },
    ...options.map(([key, text]) => h('option', { value: key }, t(text))),
  );
  select.value = value;
  return h('label', { class: 'field' }, h('span', {}, short), select);
}

const number = (
  name: string,
  value: string,
  commit: (value: number) => void,
  low = -100000,
  short = name,
) => field(name, value, (next) => commit(Math.max(low, Number(next))), { min: String(low) }, short);

/** A gradient's line as the angle it runs at, in degrees. */
function angleOf(paint: Extract<Paint, { stops: unknown }>): number {
  const from = paint.from ?? { x: 0, y: 0.5 };
  const to = paint.to ?? { x: 1, y: 0.5 };
  return (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
}

function paintControls(
  /** What is painted, as a word inside a sentence. */
  name: string,
  /** The accessible name of its one colour. */
  painted: 'fillColour' | 'strokeColour',
  index: number,
  paint: Paint,
  shown: Paint,
  commit: (next: Paint) => void,
): HTMLElement[] {
  const kind = choose(
    sentence(label(t('paintKind', { name }), index)),
    paint.kind,
    [
      ['solid', 'paintSolid'],
      ['linear', 'paintLinear'],
      ['radial', 'paintRadial'],
    ],
    (next) => {
      const first = paint.kind === 'solid' ? paint.color : (paint.stops[0]?.color ?? BLACK);
      const opacity = paint.opacity === undefined ? {} : { opacity: paint.opacity };
      commit(
        next === 'solid'
          ? { kind: 'solid', color: first, ...opacity }
          : {
              kind: next,
              stops:
                paint.kind === 'solid'
                  ? [
                      { at: 0, color: paint.color },
                      { at: 1, color: '#ffffff' },
                    ]
                  : paint.stops,
              ...opacity,
            },
      );
    },
    t('paintType'),
  );
  const opacity = number(
    sentence(label(t('paintOpacity', { name }), index)),
    percent(paint.opacity ?? 1),
    (value) => commit({ ...paint, opacity: Math.min(100, value) / 100 }),
    0,
    t('opacity'),
  );
  if (paint.kind === 'solid')
    return [
      kind,
      swatch(
        sentence(label(name, index)),
        (shown as typeof paint).color,
        (color) => commit({ ...paint, color }),
        t('colour'),
        label(t(painted), index),
      ),
      opacity,
    ];
  const stops = paint.stops.flatMap((stop, at) => {
    const stopName = t('stop', { n: at + 1 });
    const own = `${label(name, index)}, ${stopName}`;
    const set = (next: Partial<typeof stop>) =>
      commit({ ...paint, stops: paint.stops.map((s, i) => (i === at ? { ...s, ...next } : s)) });
    return [
      swatch(
        sentence(own),
        (shown as typeof paint).stops[at]?.color,
        (color) => set({ color }),
        sentence(stopName),
      ),
      field(
        sentence(`${own} %`),
        percent(stop.at),
        (value) => set({ at: bounded(value, 0, 100) / 100 }),
        { min: '0', max: '100' },
        `${sentence(stopName)} %`,
      ),
      button(
        t('removeNamed', { name: stopName }),
        () => commit({ ...paint, stops: paint.stops.filter((_, i) => i !== at) }),
        {
          'aria-label': `${t('removeNamed', { name: stopName })} (${label(name, index)})`,
          disabled: paint.stops.length <= 2 || undefined,
        },
      ),
    ];
  });
  const from = paint.from ?? { x: 0.5, y: 0.5 };
  const to = paint.to ?? { x: 1, y: 0.5 };
  const shape =
    paint.kind === 'linear'
      ? [
          number(
            sentence(label(t('gradientAngle', { name }), index)),
            tidy(angleOf(paint)),
            (degrees) => {
              const turn = (degrees * Math.PI) / 180;
              const [x, y] = [Math.cos(turn) / 2, Math.sin(turn) / 2];
              commit({
                ...paint,
                from: { x: 0.5 - x, y: 0.5 - y },
                to: { x: 0.5 + x, y: 0.5 + y },
              });
            },
            -100000,
            t('angle'),
          ),
        ]
      : (
          [
            ['gradientX', from.x],
            ['gradientY', from.y],
            ['gradientRadius', Math.hypot(to.x - from.x, to.y - from.y)],
          ] as const
        ).map(([key, value]) =>
          number(
            sentence(label(t(key, { name }), index)),
            percent(value),
            (next) => {
              const radius = Math.hypot(to.x - from.x, to.y - from.y);
              const centre = {
                x: key === 'gradientX' ? next / 100 : from.x,
                y: key === 'gradientY' ? next / 100 : from.y,
              };
              const reach = key === 'gradientRadius' ? Math.max(0, next) / 100 : radius;
              commit({ ...paint, from: centre, to: { x: centre.x + reach, y: centre.y } });
            },
            -100000,
            t(`${key}Short`),
          ),
        );
  return [
    kind,
    ...shape,
    ...stops,
    button(
      t('addStopShort'),
      () => commit({ ...paint, stops: [...paint.stops, { at: 1, color: BLACK }] }),
      { 'aria-label': t('addStop', { name: label(name, index) }) },
    ),
    opacity,
  ];
}

const dashes = (text: string): number[] =>
  text
    .split(/[\s,]+/u)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n >= 0)
    .slice(0, 32);

export function paintSections(app: App, id: string, node: DesignNode): HTMLElement[] {
  const shown = resolveTokens(app.document, node) as DesignNode;
  const set = (change: StyleChange) =>
    runEngine(app, setStyleCommands(app.document, id, change), 'style');

  /** The controls of one of the layer's lists, with adding and removing. */
  function list<T>(
    key: 'fills' | 'strokes' | 'shadows',
    title: string,
    /** One entry as a word inside a sentence. */
    name: string,
    fresh: T,
    controls: (entry: T, shown: T, index: number, commit: (next: T) => void) => HTMLElement[],
  ): HTMLElement {
    const entries = (node[key] ?? []) as T[];
    const store = (next: T[]) => set({ [key]: next.length ? next : null });
    return section(
      title,
      ...entries.map((entry, index) =>
        h(
          'div',
          { class: 'paint-entry', role: 'group', 'aria-label': sentence(`${name} ${index + 1}`) },
          ...controls(entry, ((shown[key] ?? []) as T[])[index] ?? entry, index, (next) =>
            store(entries.map((old, i) => (i === index ? next : old))),
          ),
          button(t('removeNamed', { name: label(name, index) }), () =>
            store(entries.filter((_, i) => i !== index)),
          ),
        ),
      ),
      button(t('addNamed', { name }), () => store([...entries, fresh])),
    );
  }

  const fills = list<Paint>('fills', t('fills'), t('fillWord'), START, (paint, seen, i, commit) =>
    paintControls(t('fillWord'), 'fillColour', i, paint, seen, commit),
  );
  const strokes = list<Stroke>(
    'strokes',
    t('strokes'),
    t('strokeWord'),
    { paint: { kind: 'solid', color: BLACK }, width: 1 },
    (stroke, seen, i, commit) => {
      const set = (change: Partial<Stroke>) => commit({ ...stroke, ...change });
      return [
        ...paintControls(t('strokeWord'), 'strokeColour', i, stroke.paint, seen.paint, (paint) =>
          set({ paint }),
        ),
        number(
          label(t('strokeWidth'), i),
          tidy(Number(seen.width) || 0),
          (width) => set({ width }),
          0,
        ),
        choose(
          label(t('strokeAlign'), i),
          stroke.align ?? 'center',
          [
            ['center', 'strokeCentre'],
            ['inside', 'strokeInside'],
            ['outside', 'strokeOutside'],
          ],
          (align) => set({ align }),
        ),
        choose(
          label(t('strokeCap'), i),
          stroke.cap ?? 'butt',
          [
            ['butt', 'capButt'],
            ['round', 'capRound'],
            ['square', 'capSquare'],
          ],
          (cap) => set({ cap }),
        ),
        choose(
          label(t('strokeJoin'), i),
          stroke.join ?? 'miter',
          [
            ['miter', 'joinMiter'],
            ['round', 'joinRound'],
            ['bevel', 'joinBevel'],
          ],
          (join) => set({ join }),
        ),
        field(
          label(t('strokeDash'), i),
          (stroke.dash ?? []).join(' '),
          (value) => {
            const dash = dashes(value);
            const next: Stroke = { ...stroke, dash };
            if (!dash.length) delete next.dash;
            commit(next);
          },
          { type: 'text', placeholder: '4 2' },
        ),
      ];
    },
  );
  const shadows = list<Shadow>(
    'shadows',
    t('shadows'),
    t('shadowWord'),
    { x: 0, y: 4, blur: 8, color: '#00000040' },
    (shadow, seen, i, commit) => {
      const set = (change: Partial<Shadow>) => commit({ ...shadow, ...change });
      const opacity = Number.parseInt(split(seen.color).alpha || 'ff', 16) / 255;
      return [
        number(label(t('shadowX'), i), tidy(shadow.x), (x) => set({ x })),
        number(label(t('shadowY'), i), tidy(shadow.y), (y) => set({ y })),
        number(label(t('shadowBlur'), i), tidy(shadow.blur), (blur) => set({ blur }), 0),
        number(label(t('shadowSpread'), i), tidy(shadow.spread ?? 0), (spread) => set({ spread })),
        swatch(label(t('shadowColour'), i), seen.color, (color) => set({ color })),
        number(
          label(t('shadowOpacity'), i),
          percent(opacity),
          (value) => {
            const alpha = Math.round((Math.min(100, value) / 100) * 255);
            set({ color: `${split(seen.color).rgb}${alpha.toString(16).padStart(2, '0')}` });
          },
          0,
        ),
        choose(
          label(t('shadowKind'), i),
          shadow.inset ? 'inner' : 'drop',
          [
            ['drop', 'shadowDrop'],
            ['inner', 'shadowInner'],
          ],
          (kind) => set({ inset: kind === 'inner' }),
        ),
      ];
    },
  );

  const out = [fills, strokes, shadows];
  const rounded = node.type === 'shape' ? node.shape === 'rectangle' : node.type !== 'path';
  if (rounded) {
    const radius = (shown as { radius?: unknown }).radius;
    const value = Array.isArray(radius) ? radius[0] : radius;
    out.unshift(
      section(
        t('corners'),
        number(t('radius'), tidy(Number(value) || 0), (next) => set({ radius: next || null }), 0),
      ),
    );
  }
  return out;
}
