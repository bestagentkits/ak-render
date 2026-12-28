import postcss from 'postcss';
import { check, span, validKey } from './markup.mjs';

// Equal-specificity class rules in source order. Never pass imported CSS to a browser.
export function stylesheet(css, width) {
  let sheet;
  try {
    sheet = postcss.parse(css, { from: undefined });
  } catch {
    throw new Error('Malformed stylesheet');
  }
  let declarations = 0;
  const rules = [];
  const breakpoints = [];
  function gather(nodes, media) {
    for (const n of nodes) {
      if (n.type === 'comment') continue;
      if (n.type === 'atrule' && !media && n.name === 'media') {
        const m = /^\((min|max)-width:\s*(\d{1,4})px\)$/u.exec(n.params);
        check(m && n.nodes, 'Expected a width breakpoint');
        const active = m[1] === 'min' ? width >= Number(m[2]) : width <= Number(m[2]);
        breakpoints.push({ condition: n.params, active });
        gather(n.nodes, { active });
        continue;
      }
      check(
        n.type === 'rule' && n.selector.startsWith('.') && validKey(n.selector.slice(1)),
        'Only simple class selectors are supported',
      );
      const list = [];
      for (const d of n.nodes) {
        if (d.type === 'comment') continue;
        check(
          ++declarations <= 1024 && d.type === 'decl' && !d.important && !d.raws.value,
          'Only plain declarations are supported',
        );
        const start = d.source.start.offset + d.prop.length + d.raws.between.length;
        const end = start + d.value.length;
        check(css.slice(start, end) === d.value, 'Ambiguous CSS range');
        list.push({ prop: d.prop, value: d.value, range: span(css, start, end, 'css') });
      }
      if (!media || media.active) rules.push({ name: n.selector.slice(1), list });
    }
  }
  gather(sheet.nodes);
  function resolve(node) {
    const names = new Set((node.attrs.get('class')?.value ?? '').split(/\s+/u).filter(Boolean));
    if (!names.size || !Array.from(names).every(validKey))
      return { reason: 'Missing or unsupported class' };
    const values = new Map();
    const styles = new Map();
    for (const rule of rules)
      if (names.has(rule.name)) {
        for (const { prop, value, range } of rule.list) {
          values.set(prop, value);
          styles.set(prop, range);
        }
      }
    if (!values.size) return { reason: 'No active style for this class' };
    return { css: Object.fromEntries(values), styles: Object.fromEntries(styles) };
  }
  return { resolve, breakpoints };
}

const common = ['width', 'height', 'flex', 'min-width', 'box-sizing', 'margin'];
const allowed = {
  text: new Set([
    ...common,
    'font-size',
    'font-weight',
    'font-family',
    'line-height',
    'letter-spacing',
    'color',
    'text-align',
  ]),
  image: new Set([...common, 'object-fit']),
  frame: new Set([
    ...common,
    'display',
    'flex-direction',
    'align-items',
    'justify-content',
    'padding',
    'gap',
    'border-radius',
    'background-color',
    'overflow',
  ]),
};
function number(raw, min = 0, max = 4096) {
  check(
    /^-?\d+(?:\.\d+)?$/u.test(raw) && Number(raw) >= min && Number(raw) <= max,
    'Unrepresentable numeric style',
  );
  return Number(raw);
}
function px(raw, min = 0, max) {
  if (raw === '0') return number(raw, min, max);
  check(raw.endsWith('px'), 'Lengths must be in pixels');
  return number(raw.slice(0, -2), min, max);
}
function pick(value, options) {
  check(options.includes(value), 'Unsupported style value');
  return value;
}
function color(value) {
  check(/^#[\da-f]{6}$/iu.test(value), 'Expected a six-digit color');
  return value;
}
function align(value, extra) {
  return pick(value, ['flex-start', 'flex-end', 'center', extra]).replace('flex-', '');
}

export function box(kind, css, parent, width) {
  check(
    Object.keys(css).every((k) => allowed[kind].has(k)),
    'Unsupported CSS property',
  );
  check(
    (css['min-width'] ?? '0') === '0' &&
      (css.margin ?? '0') === '0' &&
      (css['box-sizing'] ?? 'border-box') === 'border-box',
    'Unsupported sizing',
  );
  const root = parent === undefined;
  const row = parent === 'row';
  if (css.flex) check(css.flex === '1' && row && !css.width, 'Only equal row shares are supported');
  const fixed = css.width && css.width !== '100%';
  if (root) check(!fixed, 'Root must use viewport width');
  if (row) check(fixed || css.flex === '1', 'Specify fixed width or an equal row share');
  if (!row && kind === 'image') check(css.width, 'Set image width explicitly');
  const out = {
    x: 0,
    y: 0,
    width: fixed ? px(css.width, 1) : width,
    height: css.height ? px(css.height, 1) : 40,
    layoutItem: { width: root || fixed ? 'fixed' : 'fill', height: css.height ? 'fixed' : 'hug' },
  };
  if (kind === 'frame') {
    check(css.display === 'flex', 'Expected a flex container');
    out.layout = {
      mode: pick(css['flex-direction'] ?? 'row', ['row', 'column']),
      padding: px(css.padding ?? '0'),
      gap: px(css.gap ?? '0'),
      align: align(css['align-items'] ?? 'stretch', 'stretch'),
      justify: align(css['justify-content'] ?? 'flex-start', 'space-between'),
    };
    if (css['border-radius']) out.radius = px(css['border-radius']);
    if (css['background-color'])
      out.fills = [{ kind: 'solid', color: color(css['background-color']) }];
    if (css.overflow) out.clip = pick(css.overflow, ['hidden', 'visible']) === 'hidden';
  } else if (kind === 'image') {
    check(css.height, 'Specify the image height');
    out.fit = pick(css['object-fit'] ?? 'fill', ['fill', 'contain', 'cover']);
  } else {
    check(
      !css['font-family'] || ['"AK Geist"', "'AK Geist'", 'AK Geist'].includes(css['font-family']),
      'Unsupported font',
    );
    out.textStyle = {
      fontFamily: 'AK Geist',
      fontWeight: number(css['font-weight'] ?? '400', 100, 900),
      fontSize: px(css['font-size'] ?? '16px', 1, 512),
      lineHeight: number(css['line-height'] ?? '1.4', 0.5, 4),
      letterSpacing: px(css['letter-spacing'] ?? '0', -50, 50),
      color: color(css.color ?? '#000000'),
    };
    out.align = pick(css['text-align'] ?? 'left', ['left', 'center', 'right']);
  }
  return out;
}
