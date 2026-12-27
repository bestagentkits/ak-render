// The only front ends. Neither opens a project, resolves an import or runs a visitor from input.
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import ts from 'typescript';

export const sha = (data) => createHash('sha256').update(data).digest('hex');
export function check(ok, message) {
  if (!ok) throw new Error(message);
}
export const validKey = (key) =>
  typeof key === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(key);
export function span(source, start, end, syntax) {
  check(start >= 0 && start < end && end <= source.length, 'Missing source range');
  return { start, end, syntax, sha256: sha(source.slice(start, end)) };
}
const attribute = (value, source, start, end, syntax) => ({
  value,
  ...(end > start && value === source.slice(start, end)
    ? { range: span(source, start, end, syntax) }
    : {}),
});
const skipped = (where, reason) => ({ ...where, reason });
function element(tag, attrs, start, end) {
  const result = { tag, attrs, start, end, children: [], warnings: [] };
  for (const [name] of attrs) {
    if (/^on/i.test(name)) result.warnings.push('Event handler omitted');
    else if (!['id', 'class', 'data-slot', 'data-component', 'lang', 'src', 'alt'].includes(name))
      result.reason = 'Unsupported attribute or visibility state';
  }
  if (
    ![
      'main',
      'article',
      'section',
      'header',
      'aside',
      'div',
      'footer',
      'h1',
      'h2',
      'h3',
      'p',
      'span',
      'img',
    ].includes(tag)
  )
    result.reason = 'Unsupported element or active region';
  return result;
}
function content(node, children) {
  for (const child of children) {
    if (child.literal) {
      if (!child.literal.value.trim()) continue;
      if (node.text) node.reason = 'Mixed text fragments';
      const value = child.literal.value.replace(/[\t\n\r\f ]+/gu, ' ').trim();
      node.text = value === child.literal.value ? child.literal : { value };
      // Keep surrounding indentation out of a literal's replacement range. Inner
      // whitespace normalization and entity decoding remain read-only.
      const original = child.literal;
      if (
        !node.text.range &&
        original.range?.syntax.endsWith('-text') &&
        original.value.trim() === value
      ) {
        const start = original.range.start + original.value.indexOf(value);
        node.text.range = {
          start,
          end: start + value.length,
          sha256: sha(value),
          syntax: original.range.syntax,
        };
      }
      if (!node.text.range) node.warnings.push('Normalized text is read-only in the source map');
    } else node.children.push(child);
  }
  if (node.text && node.children.length) node.reason = 'Mixed markup is not plain text';
  if (
    ['h1', 'h2', 'h3', 'p', 'span'].includes(node.tag) &&
    node.children.length === 1 &&
    node.children[0].reason &&
    !node.text
  )
    node.reason = node.children[0].reason;
  return node;
}

function html(source, enter, omit) {
  const errors = [];
  const dom = parse(source, {
    sourceCodeLocationInfo: true,
    scriptingEnabled: false,
    onParseError: (e) => {
      if (e.code !== 'missing-doctype') errors.push(e.code);
    },
  });
  check(!errors.length, 'Malformed or ambiguous HTML');
  const range = (n) => ({
    start: n.sourceCodeLocation?.startOffset,
    end: n.sourceCodeLocation?.endOffset,
  });
  const page = dom.childNodes.find((n) => n.tagName === 'html');
  const body = page.childNodes.find((n) => n.tagName === 'body');
  const head = page.childNodes.find((n) => n.tagName === 'head');
  check(
    !body.attrs.length && page.attrs.every((a) => a.name === 'lang'),
    'Unsupported page wrapper',
  );
  for (const n of head.childNodes)
    if (n.tagName) omit(skipped(range(n), 'Head metadata, styles or behavior omitted'));
  function visit(n, depth) {
    enter(depth);
    const { start, end } = range(n);
    if (n.nodeName === '#text')
      return { start, end, literal: attribute(n.value, source, start, end, 'html-text') };
    if (n.nodeName === '#comment') return { literal: { value: '' } };
    check(
      Number.isInteger(start) && Number.isInteger(end),
      'Implicit HTML nodes require an explicit snapshot',
    );
    const attrs = new Map();
    for (const { name, value } of n.attrs) {
      const loc = n.sourceCodeLocation.attrs[name];
      const raw = source.slice(loc.startOffset, loc.endOffset);
      const quote = raw.match(/^[^=]+=\s*(['"])/u);
      attrs.set(
        name,
        quote
          ? attribute(
              value,
              source,
              loc.startOffset + quote[0].length,
              loc.endOffset - 1,
              'html-attribute',
            )
          : { value },
      );
    }
    const result = element(n.tagName, attrs, start, end);
    if (result.reason) return result;
    return content(
      result,
      n.childNodes.map((child) => visit(child, depth + 1)),
    );
  }
  return body.childNodes
    .map((n) => visit(n, 1))
    .filter((n) => !n.literal || n.literal.value.trim());
}

function jsx(source, enter, omit) {
  const tree = ts.createSourceFile(
    'input.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  check(!tree.parseDiagnostics.length, 'Invalid TSX');
  const range = (n) => ({ start: n.getStart(tree), end: n.end });
  const definitions = new Map();
  let root;
  for (const s of tree.statements) {
    if (!ts.isFunctionDeclaration(s) || !s.body || !s.name) {
      omit(skipped(range(s), 'Module statement or state omitted'));
      continue;
    }
    check(!definitions.has(s.name.text), 'Duplicate named component');
    definitions.set(s.name.text, s);
    if (s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) {
      check(!root, 'Ambiguous default export');
      root = s;
    }
  }
  check(root && !root.parameters.length, 'Expected a named default function with no parameters');
  function returned(s) {
    const list = s.body.statements;
    check(list.length && ts.isReturnStatement(list.at(-1)), 'Expected a final JSX return');
    for (const step of list.slice(0, -1))
      omit(skipped(range(step), 'Function state or behavior omitted'));
    let node = list.at(-1).expression;
    while (node && ts.isParenthesizedExpression(node)) node = node.expression;
    return node;
  }
  function visit(n, depth, props) {
    enter(depth);
    const where = range(n);
    if (ts.isJsxText(n)) {
      return { literal: attribute(n.text, source, n.pos, n.end, 'jsx-text') };
    }
    if (ts.isJsxExpression(n)) {
      const e = n.expression;
      if (e && ts.isIdentifier(e) && props?.has(e.text)) return { literal: props.get(e.text) };
      return skipped(where, 'Dynamic expression or state omitted');
    }
    if (!ts.isJsxElement(n) && !ts.isJsxSelfClosingElement(n))
      return skipped(where, 'Only literal JSX is supported');
    const open = ts.isJsxElement(n) ? n.openingElement : n;
    const tag = open.tagName.getText(tree);
    const attrs = new Map();
    for (const attr of open.attributes.properties) {
      if (!ts.isJsxAttribute(attr)) return skipped(where, 'Spread properties are dynamic');
      const name = attr.name.getText(tree);
      const k = name === 'className' ? 'class' : name;
      check(!attrs.has(k), 'Duplicate JSX property');
      const v = attr.initializer;
      if (/^on[A-Z]/u.test(name)) attrs.set(k, { value: '' });
      else if (v && ts.isStringLiteral(v) && !v.text.includes('&'))
        attrs.set(k, attribute(v.text, source, v.getStart(tree) + 1, v.end - 1, 'jsx-attribute'));
      else if (
        v &&
        ts.isJsxExpression(v) &&
        v.expression &&
        ts.isIdentifier(v.expression) &&
        props?.has(v.expression.text)
      )
        attrs.set(k, props.get(v.expression.text));
      else return skipped(where, 'Dynamic or encoded property omitted');
    }
    if (/^[A-Z]/u.test(tag)) {
      const fn = definitions.get(tag);
      const p = fn?.parameters[0]?.name;
      if (
        props ||
        !fn ||
        !ts.isJsxSelfClosingElement(n) ||
        fn.parameters.length !== 1 ||
        fn.body.statements.length !== 1 ||
        !p ||
        !ts.isObjectBindingPattern(p) ||
        p.elements.length !== attrs.size ||
        !p.elements.every(
          (k) =>
            ts.isIdentifier(k.name) &&
            !k.dotDotDotToken &&
            !k.initializer &&
            !k.propertyName &&
            attrs.has(k.name.text),
        )
      )
        return skipped(where, 'Unsupported or stateful component');
      const template = returned(fn);
      if (!template) return skipped(where, 'Missing static component template');
      const expanded = visit(template, depth + 1, attrs);
      if (!expanded.attrs || !attrs.has('id') || expanded.attrs.get('id') !== attrs.get('id'))
        return skipped(where, 'Component must forward its literal id');
      expanded.attrs.set('data-component', { value: tag });
      return { ...expanded, ...where };
    }
    const result = element(tag, attrs, where.start, where.end);
    if (!result.reason && ts.isJsxElement(n)) {
      // The TS parser keeps entity spellings. Inspect raw JSX text before
      // collapsing whitespace can remove its exact source range.
      if (n.children.some((child) => ts.isJsxText(child) && child.text.includes('&')))
        result.reason = 'Encoded JSX text needs review';
      else
        content(
          result,
          n.children.map((child) => visit(child, depth + 1, props)),
        );
    }
    return result;
  }
  const main = returned(root);
  check(main, 'Missing JSX return');
  return [visit(main, 1)];
}

export function readMarkup(source, format, omit) {
  check(['html', 'tsx'].includes(format), 'Choose html or tsx');
  let nodes = 0;
  function enter(depth) {
    check(++nodes <= 3000 && depth <= 24, 'Snapshot exceeds the node or depth budget');
  }
  return (format === 'html' ? html : jsx)(source, enter, omit);
}
