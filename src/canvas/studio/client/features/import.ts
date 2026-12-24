/**
 * Placing a picture or an SVG file in the design, saying what an SVG import left
 * out or changed, and listing what the file holds that nothing draws.
 */
import type { Command } from '../../../../design/commands/types.js';
import { nodeOf } from '../../../../design/tree.js';
import { insertImageCommands } from '../../../image/edit.js';
import { probeImage } from '../../../image/probe.js';
import { importSvgCommands, type SvgReportEntry } from '../../../image/svg-import.js';
import { toLocalPoint } from '../../../layout/edit.js';
import { unsupportedFeatures } from '../../../vector/report.js';
import { IMPORT_WORDS, keptWords, noteKey, refusalKey } from '../../model/import-words.js';
import { type Point, toWorld } from '../../model/view.js';
import { chosenHolder } from '../actions.js';
import type { App, Gone, Watch } from '../app.js';
import { button, h, inField } from '../dom.js';
import { type MessageKey, t } from '../i18n.js';
import { section } from '../inspector.js';
import type { Feature } from '../registry.js';
import type { Stage } from '../stage.js';

const TYPES = [
  '.svg',
  'image/svg+xml',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  'image/png',
  'image/jpeg',
  'image/webp',
];
const LISTED = 30;
/** Layer names said beside one sentence of the report. */
const NAMED = 5;
let canvas: Stage | undefined;

/** The middle of what is on screen, in the parent's own coordinates. */
function middle(app: App, parent: string | null, spot?: Point) {
  const { width, height } = canvas?.size ?? { width: 800, height: 600 };
  const world = spot ?? toWorld(app.view, { x: width / 2, y: height / 2 });
  return (parent === null ? world : toLocalPoint(app.layout, parent, world)) ?? { x: 0, y: 0 };
}

const inside = (app: App, parent: string | null) => {
  const { width, height } = canvas?.size ?? { width: 800, height: 600 };
  const box = parent === null ? undefined : app.layout.nodes.get(parent);
  return {
    width: Math.min(box?.width ?? Infinity, (width / app.view.zoom) * 0.8),
    height: Math.min(box?.height ?? Infinity, (height / app.view.zoom) * 0.8),
  };
};

const round = (value: number) => Math.round(value * 100) / 100;

const words = (key: string) => t(`import.${key}`);

/** Why a file chosen for an earlier state of the page is left out. */
export const goneKey = (gone: Gone) =>
  ({ reloaded: 'importReloaded', elsewhere: 'importElsewhere', stopped: 'importStopped' })[
    gone
  ] as MessageKey;

/** A reason the engine gave for refusing a file, in the page's words. */
export const refusal = (message: string): string => words(refusalKey(message));

/** What the descriptions of the imported pictures say, so they can be checked. */
function described(commands: readonly Command[]): Array<{ name: string; alt: string }> {
  return commands.flatMap((command) =>
    command.type === 'insert'
      ? command.nodes.flatMap((node) =>
          node.type === 'image' && typeof node.alt === 'string'
            ? [{ name: node.name ?? node.id, alt: node.alt }]
            : [],
        )
      : [],
  );
}

/** The report by what happened: one plain sentence a kind, with how often and where. */
function happened(app: App, entries: readonly SvgReportEntry[]): HTMLElement[] {
  const kinds = new Map<string, SvgReportEntry[]>();
  for (const entry of entries) {
    const kind = noteKey(entry.reason).slice('note.'.length);
    kinds.set(kind, [...(kinds.get(kind) ?? []), entry]);
  }
  return [...kinds].map(([kind, own]) => {
    const names = new Set(
      own.flatMap((entry) => (entry.nodeId ? [app.node(entry.nodeId)?.name ?? entry.nodeId] : [])),
    );
    const said = t(`import.${own.length === 1 ? 'one' : 'note'}.${kind}`, { count: own.length });
    const where = [...names].slice(0, NAMED).join(', ');
    return h(
      'li',
      {},
      said,
      where ? h('span', { class: 'note' }, ` ${t('importLayers', { where })}`) : null,
    );
  });
}

interface Report {
  entries: readonly SvgReportEntry[];
  unlisted: number;
  pictures: ReadonlyArray<{ name: string; alt: string }>;
}

function showReport(app: App, report: Report, refused: readonly string[]): void {
  const { entries, unlisted, pictures } = report;
  const dialog = h('dialog', { class: 'ask report', 'aria-labelledby': 'report-title' });
  dialog.append(
    h('h2', { id: 'report-title' }, t('importReport')),
    ...refused.map((line) => h('p', { class: 'refused' }, line)),
    ...(entries.length
      ? [
          h('p', {}, t('importReportText')),
          h(
            'ul',
            { class: 'happened', tabindex: '0', 'aria-label': t('importReport') },
            ...happened(app, entries),
          ),
          h(
            'details',
            {},
            h('summary', {}, t('importDetails')),
            h(
              'ul',
              {},
              ...entries.map((entry) =>
                h('li', {}, h('code', {}, `${entry.what} (${entry.id ?? entry.path})`)),
              ),
            ),
          ),
        ]
      : []),
    ...(unlisted ? [h('p', {}, t('importMore', { count: unlisted }))] : []),
    ...(pictures.length
      ? [
          h('h3', {}, t('importDescribed')),
          h(
            'ul',
            { class: 'described' },
            ...pictures
              .slice(0, LISTED)
              .map((picture) => h('li', {}, h('strong', {}, picture.name), `: ${picture.alt}`)),
          ),
        ]
      : []),
    h(
      'div',
      { class: 'buttons' },
      button(t('close'), () => dialog.close(), { class: 'primary' }),
    ),
  );
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

/** A file that changed, went away or may not be read has no bytes. */
const bytesOf = (file: File) =>
  file.arrayBuffer().then(
    (read) => new Uint8Array(read),
    () => undefined,
  );

/**
 * Add the files one after another, all into the container chosen before the
 * first. One that cannot be read or added does not stop the rest; every one left
 * out is named at the end, with why, beside what an import changed or in a list
 * that stays until it is closed.
 */
async function placeAll(
  app: App,
  files: Iterable<File>,
  spot?: Point,
  // Watches the design the files were meant for, from when that was settled.
  since = app.keepWatch(),
): Promise<void> {
  const into = {
    since,
    parent: chosenHolder(app) ?? app.scope,
    // Where it was dropped in the design, however the view moves while it waits.
    spot: spot && toWorld(app.view, spot),
    reports: [] as Report[],
  };
  const left = new Map<string, string[]>();
  for (const file of files) {
    const bytes = await bytesOf(file);
    // Reading takes a while, and the design may be another by now.
    const gone = bytes ? await since() : undefined;
    const why = !bytes
      ? t('importUnread')
      : gone
        ? t(goneKey(gone))
        : place(app, into, file.name, file.type, bytes);
    if (why !== undefined) left.set(why, [...(left.get(why) ?? []), file.name]);
  }
  const refused = [...left].map(([message, names]) =>
    t('importFailed', { name: names.join(', '), message }),
  );
  const last = into.reports.pop();
  for (const report of into.reports) showReport(app, report, []);
  if (last) showReport(app, last, refused);
  else if (refused.length) {
    app.refused = [app.refused, ...refused].filter(Boolean).join('\n');
    app.emit('ui');
  }
}

/** Where the files of one action go, and what their imports have to report. */
interface Into {
  since: Watch;
  parent: string | null;
  spot: Point | undefined;
  reports: Report[];
}

/**
 * Add one file, or give back why it was left out. `spot` is where on the canvas
 * it should land; without one, the middle of the screen.
 */
function place(
  app: App,
  { since, parent, spot, reports }: Into,
  fileName: string,
  type: string,
  bytes: Uint8Array,
): string | undefined {
  const isSvg = type === 'image/svg+xml' || /\.svg$/iu.test(fileName);
  const at = middle(app, parent, spot);
  const late = since.late();
  const name = fileName.replace(/\.[^.]+$/u, '');
  if (isSvg) {
    const result = importSvgCommands(app.document, bytes, { parent, name, x: 0, y: 0 });
    if (!result.ok) return refusal(result.message);
    const move = {
      type: 'set' as const,
      id: result.id,
      props: { x: round(at.x - result.width / 2), y: round(at.y - result.height / 2) },
    };
    if (!app.run([...result.commands, move], { label: 'import', late })) return app.said;
    if (app.takeUp(result.id, late)) app.added = result.id;
    const pictures = described(result.commands);
    if (result.report.length || result.unlisted || pictures.length)
      reports.push({ entries: result.report, unlisted: result.unlisted, pictures });
    return undefined;
  }
  const probed = probeImage(bytes);
  if (!probed.ok) return refusal(probed.message);
  const room = inside(app, parent);
  const scale = Math.min(1, room.width / probed.width, room.height / probed.height);
  const width = round(probed.width * scale);
  const height = round(probed.height * scale);
  const id = app.freshId('image');
  const result = insertImageCommands(app.document, bytes, {
    parent,
    id,
    name,
    width,
    height,
    x: round(at.x - width / 2),
    y: round(at.y - height / 2),
  });
  if (!result.ok) return refusal(result.message);
  if (!app.run(result.commands, { label: 'import', late })) return app.said;
  app.takeUp(id, late);
  return undefined;
}

function pick(app: App): void {
  const input = h('input', {
    type: 'file',
    accept: TYPES.join(','),
  });
  // A design can be read while the file is being chosen.
  const since = app.keepWatch();
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void placeAll(app, [file], undefined, since);
  });
  input.click();
}

const carriesFiles = (event: DragEvent): boolean =>
  event.dataTransfer?.types.includes('Files') ?? false;

/** Files dropped or pasted onto the canvas arrive the way chosen ones do. */
function accept(app: App, stage: Stage): void {
  window.addEventListener('dragover', (event) => {
    // Without this the browser would leave the page to show the file.
    if (carriesFiles(event)) event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    const over = event.target instanceof Element && event.target.closest('main.canvas');
    if (over && app.file && !document.querySelector('dialog[open]'))
      void placeAll(app, [...(event.dataTransfer?.files ?? [])], stage.point(event));
  });
  window.addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (!files.length || inField(event.target) || !app.file) return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    void placeAll(app, files);
  });
}

const keptText = (what: string): string => {
  const { key, name } = keptWords(what);
  return t(`import.${key}`, { name });
};

/** Parts of the file that are kept but not drawn, for the selection or the whole design. */
function notDrawn(app: App): HTMLElement | null {
  const all = unsupportedFeatures(app.document);
  const shown = app.selection.length
    ? all.filter((entry) => app.selection.includes(entry.nodeId))
    : all;
  if (!shown.length) return null;
  return section(
    t('notDrawn'),
    h(
      'ul',
      { class: 'not-drawn' },
      ...shown
        .slice(0, LISTED)
        .map((entry) =>
          h(
            'li',
            {},
            h('strong', {}, nodeOf(app.document, entry.nodeId)?.name ?? entry.nodeId),
            `: ${keptText(entry.what)}`,
          ),
        ),
    ),
    shown.length > LISTED ? h('p', {}, t('importMore', { count: shown.length - LISTED })) : null,
  );
}

export const importFeature: Feature = {
  id: 'import',
  messages: Object.fromEntries(
    Object.entries(IMPORT_WORDS).map(([key, value]) => [`import.${key}`, value]),
  ),
  mount(app, stage) {
    canvas = stage;
    accept(app, stage);
  },
  adds: [{ id: 'picture', label: 'placeFile', icon: 'file', run: pick }],
  inspector(app) {
    if (!app.file) return null;
    const wrap = h(
      'div',
      {},
      section(
        t('place'),
        button(t('placeFile'), () => pick(app), {
          'data-action': 'place',
        }),
      ),
    );
    const missing = notDrawn(app);
    if (missing) wrap.append(missing);
    return wrap;
  },
};
