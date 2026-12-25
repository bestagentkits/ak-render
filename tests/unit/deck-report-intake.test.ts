/** What is read as Markdown and what as a Page Spec, and quoted tags in HTML. */

import { describe, expect, it } from 'vitest';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import { readReport } from '../../src/deck/agent/report-tree.js';

// biome-ignore lint/suspicious/noExplicitAny: results are read loosely.
const compose = (report: string) => composeDeckOutline({ report }) as any;

describe('a closing struck tag written in backticks in HTML', () => {
  it.each(['del', 's', 'strike'])('stays as written: %s', (name) => {
    const said = `Close it with \`</${name}>\` now.`;
    for (const report of [
      `# T\n\n<div>\n${said}\n</div>\n`,
      `# T\n\nBefore.\n\n<div>\nWrap it in \`<${name}>\` and \`</${name}>\` tags.\n</div>\n`,
    ]) {
      const text = JSON.stringify(readReport(report).blocks);
      expect(text).toContain(`\`</${name}>\``);
    }
    const cell = readReport(`# T\n\n<table><tr><td>${said}</td></tr></table>\n`);
    expect(JSON.stringify(cell.blocks)).toContain(said);
  });

  it('is still dropped when it is not quoted', () => {
    const read = readReport('# T\n\n<div>\nOld </del> text.\n</div>\n');
    expect(JSON.stringify(read.blocks)).not.toContain('</del>');
  });
});

describe('a report that only starts like a Page Spec', () => {
  it.each([
    ['a JSON-lines log', '{"ts":1,"msg":"start"}\n{"ts":2,"msg":"done"}\n'],
    ['a log with a meta field', '{"meta":1}\n{"meta":2}\n'],
    ['a shortcode', '{{< note >}}\nHello\n{{< /note >}}\n\n# T\n\ntext\n'],
    ['a braced word', '{name} is replaced at build time.\n'],
    ['a release note', 'version: 2.1.0 is out\n\n# Release\n\n- a: b\n'],
    ['a release number', 'version: 2.1.0\n\n# Release\n\nWe shipped.\n'],
  ])('is read as Markdown: %s', (_, report) => {
    expect(compose(report).ok).toBe(true);
  });

  it.each([
    ['YAML with blocks', 'version: 1\nmeta: { title: T }\nblocks:\n  - { type: text\n'],
    ['YAML with a broken blocks line', 'version: 1\nmeta: { title: T\nblocks []\n'],
    ['YAML with blocks only', 'version: 1\nblocks:\n  - a: [\n'],
    ['JSON', '{"version": 1, "meta": {"title": "T"}, "blocks": [ }'],
    ['JSON over lines', '{\n  "version": 1,\n  "blocks": [\n    {"type": "text",}\n'],
    ['flow YAML', '{version: 1, blocks: [ {type: text }'],
  ])('keeps the parse error of a broken Page Spec: %s', (_, report) => {
    const result = compose(report);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result.diagnostics)).toMatch(/invalid (JSON|YAML)/u);
  });
});
