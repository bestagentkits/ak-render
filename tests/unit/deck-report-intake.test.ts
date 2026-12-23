/** Quoted tags in HTML, and what is read as a Page Spec. */

import { describe, expect, it } from 'vitest';
import { readReport } from '../../src/deck/agent/report-tree.js';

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
