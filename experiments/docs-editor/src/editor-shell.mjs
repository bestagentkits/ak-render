// Library-neutral editor shell. An editor binding (BlockNote or Tiptap)
// implements `mount(element, projected)` and returns `{ readBack, onChange }`.
// The shell owns the spec, the write-back and both exports, so the library
// stays behind this one seam.

// The compiler is bundled from source: the package exports only its Node
// entry, and the browser copy must not pull the CLI, audit or MCP modules.
import { compile } from '../../../src/render/render.ts';
import { applyEdits, parseInline, projectSpec, serializeInline } from './adapter.ts';
import { buildEditable, RUNTIME_ID, readSource, STYLE_ID } from './editable-export.ts';

/**
 * The runs an editor shows for an entry. A field that renders inline markup
 * shows code spans and `**strong**` as marks (the only markup a Page Spec
 * stores); a plain field shows its text as is.
 */
export function runsOf(entry) {
  if (entry.inline) return parseInline(entry.text);
  return entry.text === '' ? [] : [{ text: entry.text, code: false, strong: false }];
}

/**
 * The spec text for the runs an editor holds, and the marks it cannot store.
 * An unmapped block (no entry) is refused anyway, so it is read as inline.
 */
export function textOf(entry, runs) {
  if (entry?.inline !== false) return serializeInline(runs);
  const marks = [...new Set(runs.flatMap((run) => [run.code ? 'code' : '', run.strong ? 'bold' : '']).filter(Boolean))];
  return { text: runs.map((run) => run.text).join(''), unsupported: marks };
}

export function startShell(binding) {
  const t0 = performance.now();
  const spec = readSource(document);
  const projected = projectSpec(spec);
  const host = document.createElement('div');
  host.className = 'ak-edit-host';
  host.setAttribute('data-ak-editor', binding.name);
  // The reading view steps aside while editing (CSSOM, so the CSP allows it).
  for (const child of document.body.children) {
    if (!['SCRIPT', 'STYLE'].includes(child.nodeName)) child.style.display = 'none';
  }
  document.body.append(host);
  const editor = binding.mount(host, projected);
  const mountMs = performance.now() - t0;

  function serialize() {
    return applyEdits(spec, editor.readBack());
  }
  function payload() {
    return {
      css: document.getElementById(STYLE_ID).textContent,
      js: document.getElementById(RUNTIME_ID).textContent,
    };
  }
  function exportPublished() {
    const result = serialize();
    if (result.refusals.length > 0) return { refusals: result.refusals };
    return { html: compile(result.spec).html, spec: result.spec, changes: result.changes };
  }
  function exportEditable() {
    const result = serialize();
    if (result.refusals.length > 0) return { refusals: result.refusals };
    const published = compile(result.spec).html;
    return { html: buildEditable(published, result.spec, payload()), spec: result.spec };
  }
  window.akEdit = { name: binding.name, mountMs, readyAt: performance.now(), projected, serialize, exportPublished, exportEditable, onChange: editor.onChange, root: host };
  document.documentElement.setAttribute('data-ak-edit-ready', '');
}
