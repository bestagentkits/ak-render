/**
 * The toolbar button of both editors: an icon or a label, with a tooltip that
 * shows on hover and keyboard focus and describes the button to a screen reader.
 */

const SVG = 'http://www.w3.org/2000/svg';

export const ICONS = {
  read: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  edit: 'M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  review: 'M9 11l3 3L22 4 M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
  bold: 'M6 4h8a4 4 0 0 1 0 8H6Z M6 12h9a4 4 0 0 1 0 8H6Z',
  italic: 'M19 4h-9 M14 20H5 M15 4 9 20',
  code: 'm16 18 6-6-6-6 M8 6l-6 6 6 6',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7 M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  undo: 'M3 7v6h6 M21 17a9 9 0 0 0-15-6.7L3 13',
  redo: 'M21 7v6h-6 M3 17a9 9 0 0 1 15-6.7L21 13',
  insert: 'M12 5v14 M5 12h14',
  up: 'm18 15-6-6-6 6',
  down: 'm6 9 6 6 6-6',
  duplicate: 'M8 8h12v12H8Z M4 16V4h12',
  remove: 'M3 6h18 M8 6V4h8v2 M19 6l-1 14H6L5 6',
  download: 'M12 3v12 m-5-5 5 5 5-5 M5 21h14',
};

export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ak-ed-icon');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

let tipCount = 0;

/** A button with a tooltip that shows on hover and on keyboard focus. */
export function button({ name, label, tip, shortcut, text = false, onClick }) {
  const wrap = document.createElement('span');
  wrap.className = 'ak-ed-tool';
  const control = document.createElement('button');
  control.type = 'button';
  control.className = `ak-ed-btn${text ? ' ak-ed-btn--text' : ''}`;
  control.dataset.action = name;
  if (ICONS[name] !== undefined) control.append(icon(name));
  const caption = document.createElement('span');
  caption.className = text ? 'ak-ed-btn-label' : 'ak-sr';
  caption.textContent = label;
  control.append(caption);
  const tooltip = document.createElement('span');
  tooltip.className = 'ak-ed-tip';
  tooltip.setAttribute('role', 'tooltip');
  tipCount += 1;
  tooltip.id = `ak-ed-tip-${tipCount}`;
  tooltip.textContent = shortcut === undefined ? (tip ?? label) : `${tip ?? label} · ${shortcut}`;
  control.setAttribute('aria-describedby', tooltip.id);
  control.addEventListener('mousedown', (event) => event.preventDefault());
  control.addEventListener('click', onClick);
  wrap.append(control, tooltip);
  return { wrap, control };
}
