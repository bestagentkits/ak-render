/**
 * Quick checks the page can run without the compiler: required text that an
 * edit left empty. They catch the common mistakes while typing; the full
 * validation runs when the updated spec is compiled or saved.
 */

export function checkBlocks(blocks, strings) {
  const problems = [];
  const need = (value, kind) => {
    const empty = Array.isArray(value)
      ? value.length === 0
      : typeof value !== 'string' || value.trim() === '';
    if (empty) problems.push(strings.required(strings.kinds[kind] ?? kind));
  };
  const walk = (list) => {
    for (const block of list) {
      const f = block.fields;
      switch (block.kind) {
        case 'hero':
          need(f.title, 'hero');
          break;
        case 'quote':
          need(f.text, 'quote');
          break;
        case 'callout':
          need(f.title, 'callout');
          need(f.text, 'callout');
          break;
        case 'code':
          need(f.text, 'code');
          break;
        case 'table':
          if ((f.columns ?? []).every((column) => column.trim() === '')) need('', 'table');
          break;
        case 'section':
          if ((block.children ?? []).length === 0) need([], 'section');
          walk(block.children ?? []);
          break;
        default:
          break;
      }
    }
  };
  walk(blocks);
  return problems;
}
