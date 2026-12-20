/**
 * The Save button and the Save-and-export popover of an editable page.
 * `save.js` does the work; this module only asks and reports.
 */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function textButton(label, className, onClick) {
  const control = el('button', `ak-ed-btn ak-ed-btn--text ${className}`.trim(), label);
  control.type = 'button';
  control.addEventListener('mousedown', (event) => event.preventDefault());
  control.addEventListener('click', onClick);
  return control;
}

/**
 * @param {ReturnType<import('./save.js').createSave>} save
 * @param {{ notify: (text: string) => void, history: { snapshotCount: () => Promise<number> } }} host
 */
export function createSaveMenu(save, host) {
  const t = save.strings;
  const report = (text) => {
    if (text !== null && text !== undefined) host.notify(text);
  };

  const saveButton = textButton(t.save, 'ak-ed-btn--primary ak-ed-save', () => void runSave());
  saveButton.dataset.action = 'save';
  saveButton.title = t.saveTip;
  const more = textButton(t.more, 'ak-ed-more', () => toggle(menu.hidden));
  more.dataset.action = 'more';
  more.title = t.moreTip;
  more.setAttribute('aria-haspopup', 'dialog');
  more.setAttribute('aria-expanded', 'false');

  const menu = el('div', 'ak-ed-save-menu');
  menu.id = 'ak-ed-save-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', t.menu);
  more.setAttribute('aria-controls', menu.id);

  const confirmBox = el('div', 'ak-ed-confirm ak-ed-save-confirm');
  confirmBox.hidden = true;

  function item(label, help, action, extra) {
    const row = el('div', 'ak-ed-save-item');
    const text = el('div', 'ak-ed-save-text');
    text.append(el('span', 'ak-ed-save-label', label), el('span', 'ak-ed-save-help', help));
    row.append(text);
    if (extra !== undefined) row.append(extra);
    row.append(action);
    return row;
  }

  const saveAsButton = textButton(t.saveAsButton, '', async () => {
    report(await save.saveAs());
  });
  saveAsButton.setAttribute('aria-label', t.saveAs);
  const historyField = el('label', 'ak-ed-save-option');
  const historyBox = el('input');
  historyBox.type = 'checkbox';
  historyBox.className = 'ak-ed-save-check';
  const historyLabel = el('span', '', t.includeHistory(0));
  historyField.append(historyBox, historyLabel);
  const warning = el('p', 'ak-ed-save-warning', t.historyWarning);
  warning.hidden = true;
  warning.id = 'ak-ed-history-warning';
  historyBox.setAttribute('aria-describedby', warning.id);
  historyBox.addEventListener('change', () => {
    warning.hidden = !historyBox.checked;
  });
  const options = el('div', 'ak-ed-save-options');
  options.append(historyField, warning);
  const editableButton = textButton(t.exportButton, '', async () => {
    report(await save.exportEditable({ includeHistory: historyBox.checked }));
  });
  editableButton.setAttribute('aria-label', `${t.exportButton}: ${t.exportEditable}`);
  const publishedButton = textButton(t.exportButton, '', async () => {
    report(await save.exportPublished());
  });
  publishedButton.setAttribute('aria-label', `${t.exportButton}: ${t.exportPublished}`);

  const head = el('div', 'ak-ed-save-head');
  head.append(
    el('span', 'ak-ed-save-title', t.menu),
    textButton(t.close, 'ak-ed-save-close', () => toggle(false)),
  );
  menu.append(
    head,
    confirmBox,
    item(t.saveAs, t.saveAsHelp, saveAsButton),
    item(t.exportEditable, t.exportEditableHelp, editableButton, options),
    item(t.exportPublished, t.exportPublishedHelp, publishedButton),
  );
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      toggle(false);
    }
  });

  async function toggle(open) {
    menu.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    if (open) {
      const count = await host.history.snapshotCount();
      historyLabel.textContent = t.includeHistory(count);
      historyBox.disabled = count === 0;
      if (count === 0) historyBox.checked = false;
      warning.hidden = !historyBox.checked;
      menu.querySelector('button')?.focus();
    } else {
      confirmBox.hidden = true;
      more.focus();
    }
  }

  function confirm(message) {
    return new Promise((resolve) => {
      if (menu.hidden) void toggle(true);
      confirmBox.replaceChildren();
      const done = (choice) => {
        confirmBox.hidden = true;
        resolve(choice);
      };
      confirmBox.append(
        el('p', 'ak-ed-confirm-text', message),
        textButton(t.overwrite, 'ak-ed-btn--danger', () => done('overwrite')),
        textButton(t.saveAsInstead, '', () => done('save-as')),
        textButton(t.cancel, '', () => done('cancel')),
      );
      confirmBox.hidden = false;
      confirmBox.querySelector('button')?.focus();
    });
  }

  async function runSave() {
    host.notify(t.saving);
    report(await save.save({ confirm }));
  }

  const wrap = el('span', 'ak-ed-save-group');
  wrap.append(saveButton, more);
  return {
    wrap,
    menu,
    saveButton,
    save: runSave,
    setEnabled(enabled) {
      saveButton.disabled = !enabled;
    },
  };
}
