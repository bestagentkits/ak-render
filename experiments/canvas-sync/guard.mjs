import ts from 'typescript';
import { check } from '../canvas-import/markup.mjs';

// Source mappings describe the rendered tree, not JSX hidden inside a
// callback or another export. Decline a module with extra JSX consumers.
export function checkModule(source, report) {
  if (report.format !== 'tsx') return;
  const file = ts.createSourceFile(
    'snapshot.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  check(!file.parseDiagnostics.length, 'Invalid module');
  const components = new Set(report.layers.map((l) => l.component).filter(Boolean));
  const starts = new Set(report.layers.map((l) => l.start));
  for (const statement of file.statements) {
    if (!ts.isFunctionDeclaration(statement) || !components.has(statement.name?.text)) continue;
    let element = statement.body.statements[0].expression;
    while (ts.isParenthesizedExpression(element)) element = element.expression;
    starts.add(element.getStart(file));
    // A prop used in a handler or other expression has behavior as well
    // as appearance. Only a single direct value binding is supported.
    const props = new Set(statement.parameters[0].name.elements.map((b) => b.name.text));
    const seen = new Set();
    function uses(node) {
      if (ts.isIdentifier(node) && props.has(node.text) && !ts.isJsxAttribute(node.parent)) {
        check(
          ts.isJsxExpression(node.parent) &&
            node.parent.expression === node &&
            !seen.has(node.text),
          'Ambiguous or behavioral prop',
        );
        seen.add(node.text);
      }
      ts.forEachChild(node, uses);
    }
    uses(element);
    check(seen.size === props.size, 'Unused component prop');
  }
  function visit(n) {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n))
      check(starts.has(n.getStart(file)), 'Unmapped JSX consumer');
    ts.forEachChild(n, visit);
  }
  visit(file);
}

export function supported(report) {
  check(
    report.omitted.every((x) =>
      ['Module statement or state omitted', 'Function state or behavior omitted'].includes(
        x.reason,
      ),
    ),
    'Unmapped or hidden region outside static coverage',
  );
  check(
    !report.warnings.length &&
      report.layers.every((l) =>
        l.warnings.every((x) =>
          ['Event handler omitted', 'Normalized text is read-only in the source map'].includes(x),
        ),
      ),
    'Resolve clipping, font and layout warnings before synchronization',
  );
}

// Min/max width queries have a finite number of distinct truth tables.
// Re-import one representative per interval and the requested viewport.
export function intervals(report) {
  const widths = new Set([240, report.width]);
  for (const { condition } of report.breakpoints) {
    const next = Number(condition.match(/\d+/u)[0]) + (condition.startsWith('(max-') ? 1 : 0);
    if (next > 240 && next <= 4096) widths.add(next);
  }
  check(widths.size <= 12, 'Too many breakpoint intervals');
  return [...widths].sort((a, b) => a - b);
}
