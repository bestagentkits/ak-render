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
import { HOLDERS } from '../../model/arrange.js';
import { IMPORT_WORDS, keptWords, noteKey, refusalKey } from '../../model/import-words.js';
import { toWorld } from '../../model/view.js';
import type { App } from '../app.js';
import { button, h } from '../dom.js';
import { t } from '../i18n.js';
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
let canvas: Stage | undefined;

/** The container a new layer goes into: the selected one, or the one entered. */
function parentFor(app: App): string | null {
  const [only, ...more] = app.selection;
  if (only && !more.length && HOLDERS.has(app.node(only)?.type ?? '')) return only;
  return app.scope;
}

/** The middle of what is on screen, in the parent's own coordinates. */
function middle(app: App, parent: string | null) {
  const { width, height } = canvas?.size ?? { width: 800, height: 600 };
  const world = toWorld(app.view, { x: width / 2, y: height / 2 });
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

function showReport(
  entries: readonly SvgReportEntry[],
  unlisted: number,
  pictures: ReadonlyArray<{ name: string; alt: string }>,
): void {
  const dialog = h('dialog', { class: 'ask report', 'aria-labelledby': 'report-title' });
  dialog.append(
    h('h2', { id: 'report-title' }, t('importReport')),
    ...(entries.length
      ? [
          h('p', {}, t('importReportText')),
          h(
            'ul',
            {},
            ...entries.map((entry) =>
              h(
                'li',
                {},
                h('code', {}, `${entry.what} (${entry.id ?? entry.path})`),
                `: ${words(noteKey(entry.reason))}`,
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

async function place(app: App, file: File): Promise<void> {
  const fail = (message: string) => app.message(t('importFailed', { name: file.name, message }));
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/iu.test(file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parent = parentFor(app);
  const at = middle(app, parent);
  const name = file.name.replace(/\.[^.]+$/u, '');
  if (isSvg) {
    const result = importSvgCommands(app.document, bytes, { parent, name, x: 0, y: 0 });
    if (!result.ok) return fail(refusal(result.message));
    const move = {
      type: 'set' as const,
      id: result.id,
      props: { x: round(at.x - result.width / 2), y: round(at.y - result.height / 2) },
    };
    if (!app.run([...result.commands, move], { label: 'import' })) return;
    app.reveal(result.id);
    const pictures = described(result.commands);
    if (result.report.length || result.unlisted || pictures.length)
      showReport(result.report, result.unlisted, pictures);
    return;
  }
  const probed = probeImage(bytes);
  if (!probed.ok) return fail(refusal(probed.message));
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
  if (!result.ok) return fail(refusal(result.message));
  if (app.run(result.commands, { label: 'import' })) app.reveal(id);
}

function pick(app: App): void {
  const input = h('input', {
    type: 'file',
    accept: TYPES.join(','),
  });
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void place(app, file);
  });
  input.click();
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
  mount(_app, stage) {
    canvas = stage;
  },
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
