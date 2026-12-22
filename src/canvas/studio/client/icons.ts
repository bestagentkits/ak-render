/** The Studio's icons, drawn as the Docs Studio draws its own: one path on a 24 grid. */
const PATHS = {
  layers: 'm12 3 9 5-9 5-9-5Z M3 13l9 5 9-5',
  properties: 'M4 6h9 M17 6h3 M4 12h3 M11 12h9 M4 18h11 M19 18h1 M15 4v4 M9 10v4 M17 16v4',
  close: 'm6 6 12 12 M18 6 6 18',
  file: 'M14 3H6v18h12V7Z M14 3v4h4',
  newFile: 'M14 3H6v18h12V7Z M14 3v4h4 M12 11v6 M9 14h6',
  save: 'M5 3h11l3 3v15H5Z M8 3v5h7V3 M8 21v-7h8v7',
  select: 'M5 3l14 8-6 1.5-3 6.5Z',
  hand: 'M12 2v20 M2 12h20 m-13-7 3-3 3 3 M9 19l3 3 3-3 M5 9l-3 3 3 3 M19 9l3 3-3 3',
  add: 'M12 5v14 M5 12h14',
  undo: 'M3 7v6h6 M21 17a9 9 0 0 0-15-6.7L3 13',
  redo: 'M21 7v6h-6 M3 17a9 9 0 0 1 15-6.7L21 13',
  snap: 'M6 3v8a6 6 0 0 0 12 0V3h-4v8a2 2 0 0 1-4 0V3Z M6 7h4 M14 7h4',
  zoomIn: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z m9 17-4-4 M11 8v6 M8 11h6',
  zoomOut: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z m9 17-4-4 M8 11h6',
  zoomFit: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
  zoomSelection: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5 M9 9h6v6H9Z',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  eyeOff: 'M3 3l18 18 M10 5c7-1 12 7 12 7l-3 4 M6 6c-3 2-4 6-4 6s4 7 10 7l4-1',
  lock: 'M5 11h14v10H5Z M8 11V7a4 4 0 0 1 8 0v4',
  unlock: 'M5 11h14v10H5Z M8 11V7a4 4 0 0 1 8 0',
  workspace: 'M3 4h8v7H3Z M13 4h8v4h-8Z M13 11h8v9h-8Z M3 14h8v6H3Z',
  language:
    'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18',
  artboard: 'M7 2v20 M17 2v20 M2 7h20 M2 17h20',
  rectangle: 'M4 6h16v12H4Z',
  ellipse: 'M12 5c5 0 9 3 9 7s-4 7-9 7-9-3-9-7 4-7 9-7Z',
  text: 'M5 6V4h14v2 M12 4v16 M9 20h6',
  alignLeft: 'M4 3v18 M8 7h12v3H8Z M8 14h7v3H8Z',
  alignCentre: 'M12 3v4 M12 10v4 M12 17v4 M5 7h14v3H5Z M7 14h10v3H7Z',
  alignRight: 'M20 3v18 M4 7h12v3H4Z M9 14h7v3H9Z',
  alignTop: 'M3 4h18 M7 8h3v12H7Z M14 8h3v7h-3Z',
  alignMiddle: 'M3 12h4 M10 12h4 M17 12h4 M7 5h3v14H7Z M14 7h3v10h-3Z',
  alignBottom: 'M3 20h18 M7 4h3v12H7Z M14 9h3v7h-3Z',
  distributeH: 'M4 3v18 M20 3v18 M10 7h4v10h-4Z',
  distributeV: 'M3 4h18 M3 20h18 M7 10h10v4H7Z',
  toFront: 'M5 4h14 M12 8v12 m-5-7 5-5 5 5',
  forward: 'M12 6v14 m-6-8 6-6 6 6',
  backward: 'M12 4v14 m-6-6 6 6 6-6',
  toBack: 'M5 20h14 M12 4v12 m-5-5 5 5 5-5',
  line: 'M5 19 19 5',
  polygon: 'M12 3l9 7-3.5 10h-11L3 10Z',
  star: 'M12 3l2.7 5.8 6.3.8-4.6 4.3 1.2 6.3-5.6-3.1-5.6 3.1 1.2-6.3L3 9.6l6.3-.8Z',
  path: 'M4 19c2-10 6-14 16-15 M3 18h3v3H3Z M19 3h3v3h-3Z',
  frame: 'M4 4h16v16H4Z',
  component: 'm12 3 4 4-4 4-4-4Z m-5 5 4 4-4 4-4-4Z m10 0 4 4-4 4-4-4Z m-5 5 4 4-4 4-4-4Z',
  instance: 'm12 3 9 9-9 9-9-9Z',
  group: 'M3 7V3h4 M17 3h4v4 M21 17v4h-4 M7 21H3v-4 M8 8h8v8H8Z',
  image: 'M3 5h18v14H3Z m0 11 5-5 4 4 3-3 6 6 M15 9h.01',
  widget: 'M4 4h7v7H4Z M13 4h7v7h-7Z M4 13h7v7H4Z M13 13h7v7h-7Z',
} as const;

export type IconName = keyof typeof PATHS;

const SVG = 'http://www.w3.org/2000/svg';

/** An icon by name, or by the path data a feature brings. */
export function icon(name: IconName | (string & {})): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'glyph');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', PATHS[name as IconName] ?? name);
  svg.append(path);
  return svg;
}
