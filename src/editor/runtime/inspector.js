/**
 * The inspector: property controls for one inspector block, generated from
 * the manifest's controls (themselves generated from the block's prop
 * schema). Every change writes the block's `fields` through one editor
 * transaction, so undo and redo cover it, and the spec is merged and checked
 * like any other edit. A prop with no control, or a value in a form the
 * control does not edit (a chart series bound to a dataset field), is kept
 * exactly as written.
 *
 * The panel is built once. Each open replaces its form, so the listeners of
 * a closed form go with its elements; the panel's own listeners are removed
 * by `destroy()`.
 */

import { selectBlock } from './block-target.js';
import { markLanguage } from './host.js';
import { humanize } from './manifest.js';
import { plainText } from './widget.js';

let controlCount = 0;

function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function nextId() {
  controlCount += 1;
  return `ak-ed-f-${controlCount}`;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/** Find the widget node with this block id: its node and position. */
export function findBlock(doc, blockId) {
  let found = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.attrs?.blockId === blockId) {
      found = { node, pos };
      return false;
    }
    return node.type.name === 'section' || node.type.name === 'doc';
  });
  return found;
}

export class Inspector {
  constructor({ editor, strings, manifest, label, replaceFile, onOpen, onInput }) {
    this.editor = editor;
    this.strings = strings;
    this.manifest = manifest;
    this.label = label;
    this.replaceFile = replaceFile;
    this.onOpen = onOpen;
    this.onInput = onInput;
    this.committing = false;
    this.blockId = null;
    this.draft = null;
    this.abort = new AbortController();
    const { signal } = this.abort;

    this.element = el('aside', 'ak-ed-inspector');
    this.element.id = 'ak-ed-inspector';
    this.element.hidden = true;
    this.element.setAttribute('aria-labelledby', 'ak-ed-inspector-title');
    const head = el('div', 'ak-ed-inspector-head');
    this.title = el('h2', 'ak-ed-inspector-title');
    this.title.id = 'ak-ed-inspector-title';
    this.kicker = el('p', 'ak-ed-inspector-kicker', strings.inspectorKicker);
    const titles = el('div', 'ak-ed-inspector-titles');
    titles.append(this.kicker, this.title);
    this.replace = el(
      'button',
      'ak-ed-btn ak-ed-btn--text ak-ed-inspector-replace',
      strings.replaceFile,
    );
    this.replace.type = 'button';
    this.replace.hidden = true;
    const close = el('button', 'ak-ed-btn ak-ed-inspector-close');
    close.type = 'button';
    close.setAttribute('aria-label', strings.closeInspector);
    close.textContent = '×';
    head.append(titles, this.replace, close);
    this.form = el('form', 'ak-ed-inspector-form');
    this.form.noValidate = true;
    this.element.append(head, this.form);
    markLanguage(this.element);
    document.body.append(this.element);

    close.addEventListener('click', () => this.close(true), { signal });
    this.replace.addEventListener('click', () => this.replaceFile(this.blockId), { signal });
    this.form.addEventListener('submit', (event) => event.preventDefault(), { signal });
    this.form.addEventListener('input', () => this.onInput?.(), { signal });
    this.element.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          this.close(true);
        }
      },
      { signal },
    );
  }

  get open() {
    return this.blockId !== null;
  }

  /** Open the inspector on the widget with this block id. */
  show(blockId) {
    const found = findBlock(this.editor.state.doc, blockId);
    if (found === null || found.node.type.name !== 'widget') return false;
    const entry = this.manifest.byType.get(found.node.attrs.specType);
    if (entry === undefined) return false;
    this.onOpen?.();
    this.blockId = blockId;
    this.entry = entry;
    this.draft = clone(found.node.attrs.fields ?? {});
    this.title.textContent = this.label(entry.type);
    this.replace.hidden = !['image', 'video', 'audio', 'attachment'].includes(entry.type);
    this.build();
    this.element.hidden = false;
    document.documentElement.classList.add('ak-ed-inspecting');
    // Toolbar commands now act on the block whose settings are open.
    selectBlock(this.editor.view, blockId);
    const first = this.form.querySelector('input,textarea,select');
    first?.focus();
    return true;
  }

  /**
   * A text or number field stores its value on `change`, which the browser
   * fires when the field is left, not when it is removed or the page is saved.
   * Leave it and come back, so whatever was typed is in the document.
   */
  commitPending() {
    const field = document.activeElement;
    if (this.committing || !this.form.contains(field) || !field.matches('input,textarea')) return;
    this.committing = true;
    field.blur();
    if (field.isConnected) field.focus({ preventScroll: true });
    this.committing = false;
  }

  close(returnFocus = false) {
    if (this.blockId === null) return;
    this.commitPending();
    // The commit can close the panel itself (read mode, a removed block).
    if (this.blockId === null) return;
    const closed = this.blockId;
    this.blockId = null;
    this.draft = null;
    this.form.replaceChildren();
    this.element.hidden = true;
    document.documentElement.classList.remove('ak-ed-inspecting');
    if (!returnFocus) return;
    // Back to the block just configured, not to where the text cursor was.
    selectBlock(this.editor.view, closed);
    this.editor.view.focus();
  }

  /** After any document change: close if the block is gone, refresh if it changed elsewhere. */
  sync() {
    if (this.blockId === null) return;
    const found = findBlock(this.editor.state.doc, this.blockId);
    if (found === null || !this.editor.isEditable) {
      this.close();
      return;
    }
    const fields = found.node.attrs.fields ?? {};
    if (JSON.stringify(fields) !== JSON.stringify(this.draft)) {
      this.draft = clone(fields);
      this.build();
    }
  }

  destroy() {
    this.close();
    this.abort.abort();
    this.element.remove();
  }

  commit() {
    const found = findBlock(this.editor.state.doc, this.blockId);
    if (found === null) return;
    const fields = clone(this.draft);
    this.editor.view.dispatch(this.editor.state.tr.setNodeAttribute(found.pos, 'fields', fields));
  }

  build() {
    const controls = this.entry.controls ?? [];
    this.form.replaceChildren(
      ...controls.map((spec) =>
        this.control(spec, this.draft[spec.name], (value) => {
          if (value === undefined) delete this.draft[spec.name];
          else this.draft[spec.name] = value;
          this.commit();
        }),
      ),
    );
    if (controls.length === 0)
      this.form.append(el('p', 'ak-ed-inspector-note', this.strings.noControls));
  }

  fieldLabel(name) {
    return this.strings.fields[name] ?? humanize(name);
  }

  /** One control for `spec`, showing `value`; `set(next)` stores a change (undefined removes it). */
  control(spec, value, set) {
    const strings = this.strings;
    const wrap = el('div', `ak-ed-field ak-ed-field--${spec.control}`);
    const id = nextId();
    const label = el('label', 'ak-ed-field-label', this.fieldLabel(spec.name));
    label.htmlFor = id;
    if (spec.required) label.append(el('span', 'ak-ed-field-required', ' *'));
    const kept = () => {
      wrap.append(label, el('p', 'ak-ed-field-kept', strings.keptAsWritten));
      label.removeAttribute('for');
      return wrap;
    };
    const invalid = (input, message) => {
      input.setAttribute('aria-invalid', String(message !== ''));
      hint.textContent = message;
      hint.hidden = message === '';
    };
    const hint = el('p', 'ak-ed-field-hint');
    hint.id = `${id}-hint`;
    hint.hidden = true;
    const requiredEmpty = (input, empty) => {
      invalid(input, spec.required && empty ? strings.fieldRequired : '');
    };

    switch (spec.control) {
      case 'string':
      case 'url':
      case 'text': {
        if (value !== undefined && typeof value !== 'string' && !Array.isArray(value))
          return kept();
        if (
          spec.control === 'url' &&
          spec.asset !== undefined &&
          String(value ?? '').startsWith('asset:')
        ) {
          wrap.append(label, el('p', 'ak-ed-field-kept', strings.embeddedFile));
          label.removeAttribute('for');
          return wrap;
        }
        const input = el(spec.control === 'text' ? 'textarea' : 'input', 'ak-ed-input');
        if (spec.control !== 'text') input.type = spec.control === 'url' ? 'url' : 'text';
        else input.rows = 3;
        input.id = id;
        if (spec.max !== undefined) input.maxLength = spec.max;
        input.setAttribute('aria-describedby', hint.id);
        const original = value;
        input.value = plainText(value);
        input.addEventListener('change', () => {
          const text = spec.control === 'text' ? input.value : input.value.trim();
          requiredEmpty(input, text === '');
          if (text === plainText(original)) set(clone(original));
          else set(text === '' && !spec.required ? undefined : text);
        });
        wrap.append(label, input, hint);
        return wrap;
      }
      case 'enum': {
        if (value !== undefined && typeof value !== 'string') return kept();
        const select = el('select', 'ak-ed-input');
        select.id = id;
        if (!spec.required) {
          select.append(
            new Option(
              spec.default === undefined ? '—' : `${strings.defaultOption} (${spec.default})`,
              '',
            ),
          );
        }
        for (const option of spec.options ?? []) select.append(new Option(option, option));
        select.value = value ?? '';
        select.addEventListener('change', () =>
          set(select.value === '' ? undefined : select.value),
        );
        wrap.append(label, select);
        return wrap;
      }
      case 'number': {
        if (value !== undefined && typeof value !== 'number') return kept();
        const input = el('input', 'ak-ed-input');
        input.type = 'number';
        input.id = id;
        input.inputMode = 'decimal';
        if (spec.low !== undefined) input.min = String(spec.low);
        if (spec.high !== undefined) input.max = String(spec.high);
        input.step = spec.integer ? '1' : 'any';
        input.setAttribute('aria-describedby', hint.id);
        input.value = value === undefined ? '' : String(value);
        if (spec.default !== undefined) input.placeholder = String(spec.default);
        input.addEventListener('change', () => {
          if (input.value.trim() === '') {
            requiredEmpty(input, true);
            set(spec.required ? value : undefined);
            return;
          }
          const number = Number(input.value);
          const outside =
            !Number.isFinite(number) ||
            (spec.integer && !Number.isInteger(number)) ||
            (spec.low !== undefined && number < spec.low) ||
            (spec.high !== undefined && number > spec.high);
          if (outside) {
            invalid(input, strings.numberRange(spec.low, spec.high));
            return;
          }
          invalid(input, '');
          set(number);
        });
        wrap.append(label, input, hint);
        return wrap;
      }
      case 'boolean': {
        if (value !== undefined && typeof value !== 'boolean') return kept();
        const input = el('input', 'ak-ed-check-input');
        input.type = 'checkbox';
        input.id = id;
        input.checked = value === undefined ? spec.default === true : value;
        input.addEventListener('change', () => set(input.checked));
        wrap.classList.add('ak-ed-field--inline');
        wrap.append(input, label);
        return wrap;
      }
      case 'strings':
      case 'numbers': {
        if (value !== undefined && !Array.isArray(value)) return kept();
        const numbers = spec.control === 'numbers';
        const input = el(numbers ? 'input' : 'textarea', 'ak-ed-input');
        input.id = id;
        if (numbers) {
          input.type = 'text';
          input.inputMode = 'decimal';
        } else input.rows = Math.min(6, Math.max(2, (value ?? []).length));
        input.setAttribute('aria-describedby', hint.id);
        input.value = (value ?? []).join(numbers ? ', ' : '\n');
        const help = el('p', 'ak-ed-field-help', numbers ? strings.numbersHelp : strings.linesHelp);
        input.addEventListener('change', () => {
          const parts = input.value
            .split(numbers ? /[,;\s]+/u : /\n/u)
            .map((part) => part.trim())
            .filter((part) => part !== '');
          const list = numbers ? parts.map(Number) : parts;
          if (numbers && list.some((item) => !Number.isFinite(item))) {
            invalid(input, strings.numbersInvalid);
            return;
          }
          if (spec.max !== undefined && list.length > spec.max) {
            invalid(input, strings.tooMany(spec.max));
            return;
          }
          requiredEmpty(input, list.length === 0);
          set(list.length === 0 && !spec.required ? undefined : list);
        });
        wrap.append(label, help, input, hint);
        return wrap;
      }
      case 'group': {
        if (
          value !== undefined &&
          (value === null || typeof value !== 'object' || Array.isArray(value))
        ) {
          return kept();
        }
        const box = el('fieldset', 'ak-ed-group-fields');
        box.append(el('legend', 'ak-ed-field-label', this.fieldLabel(spec.name)));
        const record = clone(value) ?? {};
        for (const field of spec.fields ?? []) {
          box.append(
            this.control(field, record[field.name], (next) => {
              if (next === undefined) delete record[field.name];
              else record[field.name] = next;
              set(Object.keys(record).length === 0 && !spec.required ? undefined : clone(record));
            }),
          );
        }
        return box;
      }
      case 'rows': {
        if (value !== undefined && !Array.isArray(value)) return kept();
        const box = el('fieldset', 'ak-ed-rows');
        box.append(el('legend', 'ak-ed-field-label', this.fieldLabel(spec.name)));
        const items = clone(value) ?? [];
        const list = el('ol', 'ak-ed-row-list');
        const add = el('button', 'ak-ed-btn ak-ed-btn--text ak-ed-row-add', strings.addRow);
        add.type = 'button';
        const store = () => set(items.length === 0 && !spec.required ? undefined : clone(items));
        const draw = () => {
          list.replaceChildren(
            ...items.map((item, index) => {
              const row = el('li', 'ak-ed-row');
              const head = el('div', 'ak-ed-row-head');
              head.append(el('span', 'ak-ed-row-index', `${index + 1}`));
              const remove = el('button', 'ak-ed-btn ak-ed-row-remove', '×');
              remove.type = 'button';
              remove.setAttribute('aria-label', strings.removeRow(index + 1));
              remove.disabled = spec.min !== undefined && items.length <= spec.min;
              remove.addEventListener('click', () => {
                items.splice(index, 1);
                store();
                draw();
              });
              head.append(remove);
              row.append(head);
              if (item === null || typeof item !== 'object' || Array.isArray(item)) {
                row.append(el('p', 'ak-ed-field-kept', strings.keptAsWritten));
                return row;
              }
              for (const field of spec.fields ?? []) {
                row.append(
                  this.control(field, item[field.name], (next) => {
                    if (next === undefined) delete item[field.name];
                    else item[field.name] = next;
                    store();
                  }),
                );
              }
              return row;
            }),
          );
          add.disabled = spec.max !== undefined && items.length >= spec.max;
        };
        add.addEventListener('click', () => {
          const item = {};
          for (const field of spec.fields ?? []) {
            if (field.required && (field.control === 'string' || field.control === 'text')) {
              item[field.name] = '';
            }
          }
          items.push(item);
          store();
          draw();
          list.lastElementChild?.querySelector('input,textarea,select')?.focus();
        });
        draw();
        box.append(list, add);
        return box;
      }
      default:
        return kept();
    }
  }
}
