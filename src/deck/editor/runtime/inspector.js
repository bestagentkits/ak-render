/**
 * The inspector: the settings of the current slide, or of the selected objects.
 * Every control runs one deck operation, so locks and validation decide; a
 * refused change is said and the control shows the value the deck holds.
 */

import { CHART_KINDS, COLOR_ROLES, LOCK_KINDS, SHAPE_KINDS, TEXT_ALIGNS } from '../../types.ts';
import { el, field, heading, input, redraw, select, textButton } from './dom.js';

const ALIGN_EDGES = ['left', 'center', 'right', 'top', 'middle', 'bottom'];

export function createInspector(app) {
  const t = app.strings;
  const root = el('aside', 'ak-de-inspector');
  root.setAttribute('aria-label', t.inspector);

  const roles = (first) => [
    ['', first],
    ...COLOR_ROLES.map((role) => [role, role.replace('-', ' ')]),
  ];
  const actionRow = (...nodes) => {
    const row = el('div', 'ak-de-row');
    row.append(...nodes);
    return row;
  };
  const action = (name, label, onClick) => {
    const control = textButton(label, onClick, 'ak-de-outline');
    control.dataset.action = name;
    control.dataset.key = name;
    return control;
  };
  const number = (value, onChange, attributes = {}) => {
    const control = input(
      'number',
      value,
      (text) => onChange(text.trim() === '' ? null : Number(text)),
      app.badNumber,
    );
    Object.assign(control, attributes);
    return control;
  };

  function slidePanel(slide) {
    const update = (changes) => app.apply((ops, deck) => ops.updateSlide(deck, slide.id, changes));
    const duration = number(slide.duration, (value) => update({ duration: value }), { min: '0' });
    return [
      heading(t.slideSettings),
      field(
        t.layout,
        select(
          app.layouts.map((entry) => [entry.name, entry.name]),
          slide.layout,
          (name) => app.apply((ops, deck) => ops.setSlideLayout(deck, slide.id, name)),
        ),
        'layout',
      ),
      field(
        t.background,
        select(roles(t.automatic), slide.background, (role) =>
          update({ background: role === '' ? null : role }),
        ),
        'background',
      ),
      field(
        t.section,
        input('text', slide.section, (value) => update({ section: value === '' ? null : value })),
        'section',
      ),
      field(t.duration, duration, 'duration'),
      actionRow(
        action('reset-slide', t.resetLayout, () =>
          app.apply((ops, deck) => ops.resetSlide(deck, slide.id)),
        ),
      ),
    ];
  }

  /** A grid of inputs for a chart's data or a table's cells. */
  function grid(label, head, rows) {
    const wrap = el('div', 'ak-de-grid-wrap');
    const table = el('table', 'ak-de-grid');
    table.setAttribute('aria-label', label);
    const top = el('tr');
    for (const cell of head) {
      const th = el('th');
      th.append(cell);
      top.append(th);
    }
    table.append(top);
    for (const cells of rows) {
      const tr = el('tr');
      for (const cell of cells) {
        const td = el('td');
        td.append(cell);
        tr.append(td);
      }
      table.append(tr);
    }
    wrap.append(table);
    return wrap;
  }

  function cellInput(type, value, label, key, onChange) {
    const control = input(type, value, onChange, app.badNumber);
    control.setAttribute('aria-label', label);
    control.dataset.key = key;
    return control;
  }

  const removeButton = (name, key, onClick) => {
    const control = textButton('×', onClick, 'ak-de-mini');
    control.setAttribute('aria-label', t.removeNamed(name));
    control.title = t.removeNamed(name);
    control.dataset.key = key;
    return control;
  };

  const without = (list, i) => list.filter((_, k) => k !== i);

  function chartData(object, update) {
    const { categories, series } = object;
    const head = [
      el('span', '', t.category),
      ...series.map((entry, s) => {
        const box = el('div', 'ak-de-row');
        box.append(
          cellInput('text', entry.name, `${t.series} ${s + 1}`, `series-${s}`, (name) =>
            update((now) => ({
              series: now.series.map((o, k) => (k === s ? { ...o, name } : o)),
            })),
          ),
        );
        if (series.length > 1) {
          box.append(
            removeButton(`${t.series} ${s + 1}`, `series-x-${s}`, () =>
              update((now) => ({ series: without(now.series, s) })),
            ),
          );
        }
        return box;
      }),
      el('span'),
    ];
    const rows = categories.map((category, c) => [
      cellInput('text', category, `${t.category} ${c + 1}`, `category-${c}`, (name) =>
        update((now) => ({
          categories: now.categories.map((o, k) => (k === c ? name : o)),
        })),
      ),
      ...series.map((entry, s) =>
        cellInput(
          'number',
          entry.values[c],
          `${entry.name}, ${category}`,
          `value-${s}-${c}`,
          (text) => {
            // An emptied cell keeps its figure: a chart has no missing values.
            const kept = text.trim() === '';
            update((now) => ({
              series: now.series.map((o, k) =>
                k === s
                  ? { ...o, values: o.values.map((v, i) => (i === c && !kept ? Number(text) : v)) }
                  : o,
              ),
            }));
          },
        ),
      ),
      categories.length > 1
        ? removeButton(`${t.category} ${c + 1}`, `category-x-${c}`, () =>
            update((now) => ({
              categories: without(now.categories, c),
              series: now.series.map((o) => ({ ...o, values: without(o.values, c) })),
            })),
          )
        : el('span'),
    ]);
    return [
      heading(t.data),
      grid(t.data, head, rows),
      actionRow(
        action('add-category', t.addCategory, () =>
          update((now) => ({
            categories: [...now.categories, `${t.category} ${now.categories.length + 1}`],
            series: now.series.map((o) => ({ ...o, values: [...o.values, 0] })),
          })),
        ),
        action('add-series', t.addSeries, () =>
          update((now) => ({
            series: [
              ...now.series,
              { name: `${t.series} ${now.series.length + 1}`, values: now.categories.map(() => 0) },
            ],
          })),
        ),
      ),
    ];
  }

  function tableData(object, update) {
    const { columns, rows } = object;
    const head = [
      ...columns.map((name, c) => {
        const box = el('div', 'ak-de-row');
        box.append(
          cellInput('text', name, `${t.column} ${c + 1}`, `column-${c}`, (value) =>
            update((now) => ({ columns: now.columns.map((o, k) => (k === c ? value : o)) })),
          ),
        );
        if (columns.length > 1) {
          box.append(
            removeButton(`${t.column} ${c + 1}`, `column-x-${c}`, () =>
              update((now) => ({
                columns: without(now.columns, c),
                rows: now.rows.map((row) => without(row, c)),
              })),
            ),
          );
        }
        return box;
      }),
      el('span'),
    ];
    const body = rows.map((row, r) => [
      ...row.map((value, c) =>
        cellInput('text', value, `${t.row} ${r + 1}, ${columns[c]}`, `cell-${r}-${c}`, (text) => {
          const figure = text.trim() !== '' && !Number.isNaN(+text);
          update((now) => ({
            rows: now.rows.map((o, k) =>
              k === r
                ? o.map((v, i) => {
                    if (i !== c) return v;
                    // A figure stays a number, so its column stays aligned as figures.
                    return typeof v === 'number' && figure ? Number(text) : text;
                  })
                : o,
            ),
          }));
        }),
      ),
      removeButton(`${t.row} ${r + 1}`, `row-x-${r}`, () =>
        update((now) => ({ rows: without(now.rows, r) })),
      ),
    ]);
    return [
      heading(t.data),
      grid(t.data, head, body),
      actionRow(
        action('add-row', t.addRow, () =>
          update((now) => ({ rows: [...now.rows, now.columns.map(() => '')] })),
        ),
        action('add-column', t.addColumn, () =>
          update((now) => ({
            columns: [...now.columns, `${t.column} ${now.columns.length + 1}`],
            rows: now.rows.map((row) => [...row, '']),
          })),
        ),
      ),
    ];
  }

  function contentOf(object, update, placed) {
    // With no size of its own the field shows the one the slide draws.
    const drawn = placed.text?.fontSize;
    const textStyle = () => [
      field(
        t.fontSize,
        number(object.fontSize, (value) => update({ fontSize: value }), {
          min: String(app.limits.minFontSize),
          max: String(app.limits.maxFontSize),
          placeholder: drawn === undefined ? '' : String(Math.round(drawn)),
        }),
        'font-size',
      ),
      field(
        t.textAlign,
        select([['', t.automatic], ...TEXT_ALIGNS.map((v) => [v, v])], object.align, (value) =>
          update({ align: value === '' ? null : value }),
        ),
        'align',
      ),
      field(
        t.color,
        select(roles(t.automatic), object.color, (value) =>
          update({ color: value === '' ? null : value }),
        ),
        'color',
      ),
    ];
    const alt = () =>
      field(
        t.alt,
        input('text', object.alt, (value) => update({ alt: value === '' ? null : value })),
        'alt',
      );
    const editWords = () =>
      actionRow(action('edit-text', t.editText, () => app.editText(object.id)));
    switch (object.type) {
      case 'text':
        return [editWords(), ...textStyle()];
      case 'shape':
        return [
          editWords(),
          field(
            t.shapeKind,
            select(
              SHAPE_KINDS.map((v) => [v, v]),
              object.shape,
              (shape) => update({ shape }),
            ),
            'shape',
          ),
          field(
            t.fill,
            select([['', t.automatic], ['none', t.none], ...roles('').slice(1)], object.fill, (v) =>
              update({ fill: v === '' ? null : v }),
            ),
            'fill',
          ),
          field(
            t.stroke,
            select(
              [['', t.automatic], ['none', t.none], ...roles('').slice(1)],
              object.stroke,
              (v) => update({ stroke: v === '' ? null : v }),
            ),
            'stroke',
          ),
          ...textStyle(),
          alt(),
        ];
      case 'image':
        return [
          actionRow(action('replace-image', t.replaceImage, () => app.replaceImage(object.id))),
          alt(),
          field(
            t.fit,
            select(
              [
                ['', t.automatic],
                ['cover', 'cover'],
                ['contain', 'contain'],
              ],
              object.fit,
              (value) => update({ fit: value === '' ? null : value }),
            ),
            'fit',
          ),
        ];
      case 'chart':
        return [
          field(
            t.chartKind,
            select(
              CHART_KINDS.map((v) => [v, v]),
              object.chart,
              (chart) => update({ chart }),
            ),
            'chart',
          ),
          field(
            t.chartTitle,
            input('text', object.title, (value) => update({ title: value === '' ? null : value })),
            'chart-title',
          ),
          alt(),
          ...chartData(object, update),
        ];
      case 'table':
        return [alt(), ...tableData(object, update)];
      default:
        return [el('p', 'ak-ed-panel-help', t.widget), alt()];
    }
  }

  function objectPanel(slide, object, placed) {
    const { id } = object;
    const objectsIn = (deck) => deck.slides.find((s) => s.id === slide.id).objects;
    /** `changes` may be worked out from the object as it is when the edit runs. */
    const update = (changes) =>
      app.apply((ops, deck) => {
        const now = objectsIn(deck).find((entry) => entry.id === id);
        return ops.updateObject(deck, id, typeof changes === 'function' ? changes(now) : changes);
      });
    const reorder = (by) =>
      app.apply((ops, deck) => {
        const at = objectsIn(deck).findIndex((entry) => entry.id === id);
        return ops.reorderObject(deck, id, at + by);
      });
    const frame = placed.frame;
    const position = el('div', 'ak-de-position');
    for (const key of ['x', 'y', 'w', 'h']) {
      position.append(
        field(
          key.toUpperCase(),
          number(Math.round(frame[key]), (value) => {
            // An object is always somewhere: an emptied figure shows it again.
            if (value === null) app.redraw();
            else app.apply((ops, deck) => ops.moveObject(deck, id, { frame: { [key]: value } }));
          }),
          `frame-${key}`,
        ),
      );
    }
    const locks = el('fieldset', 'ak-de-locks');
    locks.append(el('legend', 'ak-de-label', t.locks));
    for (const kind of LOCK_KINDS) {
      const label = el('label', 'ak-de-option');
      const box = input('checkbox', object.locks?.includes(kind) === true, (on) => {
        update((now) => {
          const next = LOCK_KINDS.filter((k) =>
            k === kind ? on : now.locks?.includes(k) === true,
          );
          return { locks: next.length > 0 ? next : null };
        });
      });
      box.dataset.key = `lock-${kind}`;
      box.dataset.lock = kind;
      label.append(box, el('span', '', t.lockName[kind]));
      locks.append(label);
    }
    const hidden = el('label', 'ak-de-option');
    const hiddenBox = input('checkbox', object.hidden === true, (on) =>
      update({ hidden: on ? true : null }),
    );
    hiddenBox.dataset.key = 'hidden';
    // Taking content out of the audience's view is a change to it.
    hiddenBox.disabled = object.locks?.includes('content') === true;
    hidden.append(hiddenBox, el('span', '', t.hidden));
    return [
      heading(t.types[object.type]),
      ...contentOf(object, update, placed),
      heading(t.position),
      position,
      actionRow(
        action('reset-object', t.resetLayout, () =>
          app.apply((ops, deck) => ops.resetObject(deck, id)),
        ),
        action('forward', t.forward, () => reorder(1)),
        action('backward', t.backward, () => reorder(-1)),
      ),
      field(
        t.step,
        number(object.step ?? 0, (value) => update({ step: value === 0 ? null : value }), {
          min: '0',
        }),
        'step',
      ),
      hidden,
      locks,
    ];
  }

  function manyPanel(chosen) {
    const row = el('div', 'ak-de-row');
    for (const edge of ALIGN_EDGES) {
      row.append(
        action(`align-${edge}`, t.align(edge), () =>
          app.apply((ops, deck) => ops.alignObjects(deck, chosen, edge)),
        ),
      );
    }
    return [heading(t.selection(chosen.length)), row];
  }

  function render({ slide, objects, selection }) {
    const chosen = selection
      .map((id) => slide.objects?.find((object) => object.id === id))
      .filter(Boolean);
    let nodes;
    if (chosen.length === 0) nodes = slidePanel(slide);
    else if (chosen.length === 1) {
      const placed = objects.find((object) => object.id === chosen[0].id);
      nodes = objectPanel(slide, chosen[0], placed);
    } else nodes = manyPanel(selection);
    // Another slide or selection gets controls of its own.
    redraw(root, nodes, JSON.stringify([slide.id, chosen.map((o) => [o.id, o.type])]));
  }

  return { root, render };
}
