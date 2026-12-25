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

  function slidePanel(slide, previous) {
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
      ...app.motionUi.slideSection(slide, previous),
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
    const how =
      placed.slot === undefined ? t.free : object.frame === undefined ? t.fromLayout : t.byHand;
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
    position.append(
      field(
        t.rotation,
        number(
          frame.rotation,
          (value) => {
            if (value === null) app.redraw();
            else app.rotate([id], value - frame.rotation);
          },
          { step: '15' },
        ),
        'frame-rotation',
      ),
    );
    const end = (to) =>
      app.apply((ops, deck) =>
        ops.reorderObject(deck, id, to === 'front' ? objectsIn(deck).length - 1 : 0),
      );
    // PowerPoint draws these upright, so the export says it dropped the turn.
    const upright =
      frame.rotation !== 0 && (object.type === 'table' || object.type === 'chart')
        ? [el('p', 'ak-ed-panel-help', t.noTurnInPowerPoint)]
        : [];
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
      el('p', 'ak-ed-panel-help ak-de-how', how),
      position,
      ...upright,
      actionRow(
        action('reset-object', t.resetLayout, () =>
          app.apply((ops, deck) => ops.resetObject(deck, id)),
        ),
        action('forward', t.forward, () => reorder(1)),
        action('backward', t.backward, () => reorder(-1)),
        action('to-front', t.toFront, () => end('front')),
        action('to-back', t.toBack, () => end('back')),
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
      ...app.motionUi.objectSection(slide, object, frame),
    ];
  }

  function manyPanel(slide, chosen) {
    const row = el('div', 'ak-de-row');
    for (const edge of ALIGN_EDGES) {
      row.append(
        action(`align-${edge}`, t.align(edge), () =>
          app.apply((ops, deck) => ops.alignObjects(deck, chosen, edge)),
        ),
      );
    }
    // A group moves as one, so it counts once.
    const units = new Set(
      chosen.map((id) => slide.groups?.find((g) => g.members.includes(id))?.id ?? id),
    ).size;
    const spread = el('div', 'ak-de-row');
    for (const axis of ['horizontal', 'vertical']) {
      const control = action(`distribute-${axis}`, t.distribute(axis), () =>
        app.apply((ops, deck) => ops.distributeObjects(deck, chosen, axis)),
      );
      control.disabled = units < 3;
      spread.append(control);
    }
    const turn = actionRow(
      ...[-15, 15, 90].map((by) => action(`turn${by}`, t.turnBy(by), () => app.rotate(chosen, by))),
    );
    return [heading(t.selection(chosen.length)), row, spread, turn];
  }

  function conflictList(conflicts) {
    if (conflicts.length === 0) return [];
    const list = el('ul', 'ak-de-conflicts');
    for (const [i, { text, reset }] of conflicts.entries()) {
      const item = el('li', '', text);
      if (reset !== null) {
        const control = action(`reset-conflict-${i}`, t.resetLayout, () =>
          app.apply((ops, deck) => ops.resetObject(deck, reset)),
        );
        control.dataset.action = 'reset-conflict';
        control.dataset.key = `reset-conflict-${reset}`;
        item.append(control);
      }
      list.append(item);
    }
    return [heading(t.conflicts), list];
  }

  /** Every object of the slide, the front one first. */
  function layers(slide, objects, selection) {
    const all = slide.objects ?? [];
    if (all.length === 0) return [];
    const list = el('ol', 'ak-de-layers');
    list.setAttribute('aria-label', t.layers);
    for (const object of [...all].reverse()) {
      const { id } = object;
      const name = app.objectName(object);
      const item = el('li', 'ak-de-layer');
      item.dataset.layer = id;
      const several = input('checkbox', selection.includes(id), () => app.select([id], 'toggle'));
      several.setAttribute('aria-label', t.selectNamed(name));
      several.dataset.key = `layer-check-${id}`;
      const pick = textButton('', () => app.select([id]), 'ak-de-layer-name');
      pick.append(el('span', 'ak-de-layer-words', name));
      pick.dataset.key = `layer-${id}`;
      pick.setAttribute('aria-pressed', String(selection.includes(id)));
      const notes = [
        ...(slide.groups?.some((g) => g.members.includes(id)) ? [t.grouped] : []),
        ...(object.hidden ? [t.hiddenBadge] : []),
        ...(object.locks?.length ? [t.lockedBadge] : []),
        ...(object.frame !== undefined && objects.find((o) => o.id === id)?.slot !== undefined
          ? [t.movedBadge]
          : []),
      ];
      if (notes.length > 0) pick.append(el('span', 'ak-de-layer-note', notes.join(' · ')));
      const move = (by, label, text) => {
        const control = textButton(
          text,
          () =>
            app.apply((ops, deck) => {
              const now = deck.slides.find((s) => s.id === slide.id).objects;
              return ops.reorderObject(deck, id, now.findIndex((o) => o.id === id) + by);
            }),
          'ak-de-mini',
        );
        control.setAttribute('aria-label', `${label}: ${name}`);
        control.title = label;
        control.dataset.key = `layer-${by > 0 ? 'up' : 'down'}-${id}`;
        return control;
      };
      item.append(several, pick, move(1, t.forward, '↑'), move(-1, t.backward, '↓'));
      list.append(item);
    }
    return [heading(t.layers), list];
  }

  function render({ slide, previous, objects, selection, conflicts }) {
    const chosen = selection
      .map((id) => slide.objects?.find((object) => object.id === id))
      .filter(Boolean);
    let nodes;
    if (chosen.length === 0) nodes = slidePanel(slide, previous);
    else if (chosen.length === 1) {
      const placed = objects.find((object) => object.id === chosen[0].id);
      nodes = objectPanel(slide, chosen[0], placed);
    } else nodes = manyPanel(slide, selection);
    const tail = el('div', 'ak-de-tail');
    tail.append(...conflictList(conflicts), ...layers(slide, objects, selection));
    nodes.push(tail);
    // Another slide or selection gets controls of its own.
    const scope = JSON.stringify([slide.id, chosen.map((o) => [o.id, o.type])]);
    // While the panel shows the same thing its end never shrinks: a collision
    // that is gone would otherwise pull the page from under a press.
    const held = root.dataset.scope === scope ? root.querySelector('.ak-de-tail')?.offsetHeight : 0;
    redraw(root, nodes, scope);
    const end = root.querySelector('.ak-de-tail');
    end.style.minHeight = held ? `${held}px` : '';
  }

  return { root, render };
}
