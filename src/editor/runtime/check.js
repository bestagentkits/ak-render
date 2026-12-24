/**
 * Quick checks the page can run without the compiler: required text that an
 * edit left empty. They catch the common mistakes while typing; the full
 * validation runs when the updated spec is compiled or saved.
 */

/** Plain text of a prose value. */
function plain(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((span) => span?.text ?? '').join('');
  return '';
}

const SPAN_KEYS = new Set(['text', 'marks', 'href']);

function isSpans(value) {
  return value.every(
    (part) =>
      part !== null &&
      typeof part === 'object' &&
      typeof part.text === 'string' &&
      Object.keys(part).every((key) => SPAN_KEYS.has(key)),
  );
}

function emptyValue(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value))
    return value.length === 0 || (isSpans(value) && plain(value).trim() === '');
  return false;
}

/**
 * Required controls of an inspector block that an edit left empty, and the
 * text alternative a newly inserted video or audio file needs.
 */
function checkWidget(block, context, problems) {
  const entry = context.manifest?.byType.get(block.type);
  if (entry === undefined) return;
  const label = context.label(block.type);
  const fieldLabel = (name) => context.strings.fields[name] ?? name;
  const visit = (controls, record) => {
    for (const control of controls ?? []) {
      const value = record?.[control.name];
      if (control.required && emptyValue(value)) {
        problems.push(context.strings.required(`${label}: ${fieldLabel(control.name)}`));
      } else if (control.control === 'rows' && Array.isArray(value)) {
        for (const item of value) visit(control.fields, item);
      } else if (control.control === 'group' && value !== undefined) {
        visit(control.fields, value);
      } else if (
        control.control === 'url' &&
        typeof value === 'string' &&
        value.startsWith('asset:')
      ) {
        if (!Object.hasOwn(context.assets() ?? {}, value.slice('asset:'.length))) {
          problems.push(context.strings.missingAsset(label));
        }
      }
    }
  };
  visit(entry.controls, block.fields);
  const src = block.fields.src;
  if (
    typeof src === 'string' &&
    src.startsWith('asset:') &&
    !Object.hasOwn(context.assets() ?? {}, src.slice(6))
  ) {
    problems.push(context.strings.missingAsset(label));
  }
  if ((block.type === 'video' || block.type === 'audio') && context.isNew(block.id)) {
    if (emptyValue(block.fields.fallback?.description)) {
      problems.push(context.strings.required(`${label}: ${fieldLabel('description')}`));
    }
  }
}

export function checkBlocks(blocks, strings, context = undefined) {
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
        case 'widget':
          if (context !== undefined) checkWidget(block, { ...context, strings }, problems);
          break;
        default:
          break;
      }
    }
  };
  walk(blocks);
  return problems;
}
