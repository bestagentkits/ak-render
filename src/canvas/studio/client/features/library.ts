/**
 * Shared libraries in the open design: preview another release from a file and
 * take it or roll back to it, and pin. The engine plans each change and nothing
 * moves until it is accepted; every change is one undo step.
 */

import { applyCommands } from '../../../../design/commands/apply.js';
import type { LockViolation } from '../../../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../../../design/limits.js';
import type { DesignDocument, LibraryNotice, LibraryUse } from '../../../../design/types.js';
import { type FreedIds, freeTakenIds } from '../../../library/free-ids.js';
import { parseLibrary } from '../../../library/load.js';
import { dropOrphaned } from '../../../library/reconcile.js';
import type { Library } from '../../../library/types.js';
import {
  type Entry,
  type LibraryPreview,
  type Over,
  type Plan,
  type PlanOptions,
  pinCommand,
  planLibrary,
  type Terms,
} from '../../../library/versions.js';
import type { App, Watch } from '../app.js';
import { button, h, uncommitted } from '../dom.js';
import { t } from '../i18n.js';
import type { Feature } from '../registry.js';
import { goneKey } from './import.js';

/** Items named under one heading; the rest are counted. */
const LISTED = 20;
/** Names written out in a sentence about what is in the way. */
const NAMED = 5;

const say = (key: string, values?: Record<string, string | number>) => t(`library.${key}`, values);

function listed(title: string, items: readonly string[]): HTMLElement | null {
  if (items.length === 0) return null;
  const rest = items.length - LISTED;
  return h(
    'div',
    { class: 'library-group' },
    h('strong', {}, `${title}: ${items.length}`),
    h(
      'ul',
      {},
      ...items.slice(0, LISTED).map((item) => h('li', {}, item)),
      rest > 0 ? h('li', {}, say('more', { count: rest })) : null,
    ),
  );
}

const terms = (value: Terms): string =>
  [
    value.spdx ?? value.name ?? say('licenseMissing'),
    value.holder ? say('heldBy', { holder: value.holder }) : '',
  ]
    .filter(Boolean)
    .join(', ');

const licence = (preview: LibraryPreview): HTMLElement =>
  preview.license.was
    ? h(
        'p',
        { class: 'library-blocked' },
        say('licenceChanged', { was: terms(preview.license.was), now: terms(preview.license) }),
      )
    : h('p', {}, say('licence', { now: terms(preview.license) }));

const notice = (entry: LibraryNotice): string =>
  say('notice', {
    library: entry.library,
    terms: terms(entry.license ?? {}),
    count: entry.components.length,
  });

function details(preview: LibraryPreview): HTMLElement[] {
  /** What a person calls it; the id only where nothing has a name. */
  const called = (id: string) => preview.names[id] ?? id;
  const entry = (e: Entry) => `${say(e.kind)} ${called(e.id)}`;
  const override = ({ instance, at }: { instance: string; at: string }) =>
    `${called(instance)}: ${called(at)}`;
  const { changed, overrides } = preview;
  const ids = Object.entries(preview.names).map(([id, name]) => `${name}: ${id}`);
  return [
    ...preview.inexact.map((why) => h('p', {}, say(why, { to: preview.to }))),
    ...preview.notices.map((carried) => h('p', {}, notice(carried))),
    listed(say('added'), changed.added.map(entry)),
    listed(say('modified'), changed.modified.map(entry)),
    listed(say('removed'), changed.removed.map(entry)),
    listed(say('affected'), preview.affectedInstances.map(called)),
    listed(say('kept'), overrides.kept.map(override)),
    listed(say('orphaned'), overrides.orphaned.map(override)),
    listed(say('restored'), overrides.restored.map(override)),
    listed(
      say('missing'),
      preview.missing.map((m) => `${entry(m)} (${say(m.reason)})`),
    ),
    listed(say('localEdits'), preview.localEdits.map(entry)),
    listed(say('conflicts'), preview.conflicts),
    listed(say('unreturned'), preview.unreturned),
    listed(
      say('inlined'),
      preview.inlined.map(
        (e) =>
          `${e.token === undefined ? `${say('token')} ${e.id}` : `${called(e.id)}: ${e.token}`} (${say(e.reason)})`,
      ),
    ),
    listed(
      say('unlinked'),
      preview.unlinked.map(
        ({ definition, layer, target }) =>
          `${definition === undefined ? '' : `${called(definition)} / `}${called(layer)} → ${called(target)}`,
      ),
    ),
    listed(say('keptFonts'), preview.keptFonts.map(called)),
    preview.droppedMode === undefined || !preview.modeCleared
      ? null
      : h('p', {}, say('droppedMode', { mode: preview.droppedMode })),
    preview.droppedMode === undefined
      ? null
      : listed(say('fallback', { mode: preview.droppedMode }), preview.fallbackTokens ?? []),
    preview.restoredMode === undefined
      ? null
      : h('p', {}, say('restoredMode', { mode: preview.restoredMode })),
    ids.length > 0
      ? h(
          'details',
          {},
          h('summary', {}, t('details')),
          h('ul', {}, ...ids.slice(0, LISTED).map((line) => h('li', {}, h('code', {}, line)))),
        )
      : null,
  ].filter((part): part is HTMLElement => part !== null);
}

/** What the person chose in the preview; empty to leave the design as it is. */
type Choice =
  | ''
  | 'accept'
  | 'rollback'
  | 'unpin'
  | 'drop'
  | 'free'
  | 'discard'
  | 'keepFonts'
  | 'takeTokens';

/** A few names in a sentence; the rest are counted. */
function some(names: readonly string[]): string {
  const rest = names.length - NAMED;
  const shown = names.slice(0, NAMED).join(', ');
  return rest > 0 ? `${shown}, ${say('more', { count: rest })}` : shown;
}

/** Giving what holds a taken id another, and the locks that stand against it. */
interface Freeing extends FreedIds {
  /** The step applies, so it is offered. */
  works: boolean;
  locked?: LockViolation[];
  called(id: string): string;
}

function freeing(doc: DesignDocument, library: Library): Freeing {
  const found = {
    ...freeTakenIds(doc, library),
    called: (id: string) => doc.nodes[id]?.name ?? id,
  };
  const tried = applyCommands(doc, found.commands);
  if (tried.ok) return { ...found, works: found.commands.length > 0 };
  return { ...found, works: false, ...(tried.locked ? { locked: tried.locked } : {}) };
}

/** The layers that are locked, with what is locked about each. */
function lockedLine(locked: readonly LockViolation[], called: (id: string) => string): string {
  const layers = [...new Set(locked.map((v) => v.nodeId))].map((id) => {
    const aspects = locked.filter((v) => v.nodeId === id).map((v) => say(`lock.${v.aspect}`));
    return `“${called(id)}” (${aspects.join(', ')})`;
  });
  // The lock button of a layer lifts its position lock only.
  const others = locked.some((v) => v.aspect !== 'geometry');
  return say(others ? 'blocked.LOCKED.other' : 'blocked.LOCKED', { names: some(layers) });
}

/** How many of something a design holds at most, as each limit is told. */
const MOST: Partial<Record<Over, number>> = {
  modes: DESIGN_LIMITS.modes,
  tokens: DESIGN_LIMITS.tokens,
  assets: DESIGN_LIMITS.assets,
  assetBytes: DESIGN_LIMITS.totalAssetBytes / 1024 / 1024,
};

/** The tokens the design lacks, and those it has under another type. */
function needsLine(needs: NonNullable<NonNullable<Plan['blocked']>['needs']>): string {
  const missing = needs.filter((n) => !n.has).map((n) => `“${n.name}” (${say(`type.${n.type}`)})`);
  const retyped = needs.flatMap((n) =>
    n.has
      ? [say('retyped', { name: n.name, has: say(`type.${n.has}`), type: say(`type.${n.type}`) })]
      : [],
  );
  return [
    missing.length > 0 ? say('blocked.INVALID.needs', { names: some(missing) }) : '',
    retyped.length > 0 ? say('blocked.INVALID.retyped', { names: some(retyped) }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * What is in the way, by name, and what to do about it here. The engine's own
 * message speaks of the command line, so it is not shown.
 */
function why(plan: Plan, free: Freeing | undefined): string {
  const blocked = plan.blocked as NonNullable<Plan['blocked']>;
  const { preview } = plan;
  const called = (id: string) => preview.names[id] ?? id;
  const line = (values: Record<string, string | number> = {}, variant = '') =>
    say(`blocked.${blocked.code}${variant && `.${variant}`}`, values);
  const box = (value: 'discard' | 'keepFonts' | 'takeTokens') => ({ box: say(value) });
  switch (blocked.code) {
    case 'PINNED':
      return line({ button: say('unpin') });
    case 'OLDER_RELEASE':
      return line({ to: preview.to, from: preview.from ?? 0, button: say('rollback') });
    case 'NOT_PREVIOUS':
      return line({ to: preview.to, button: say('back') });
    case 'NOT_OLDER':
      return line({ from: preview.from ?? 0, button: say('check') });
    case 'LOCAL_EDITS':
      return line({ names: some(preview.localEdits.map((e) => called(e.id))), ...box('discard') });
    case 'FONT_CONFLICT':
      return line({ name: blocked.font ?? '', ...box('keepFonts') });
    case 'ORPHANS_FULL':
      return line({ names: some((blocked.instances ?? []).map(called)), button: say('drop') });
    case 'ID_TAKEN': {
      // A layer or file the step would move is named; else the one the plan found.
      const names = free?.names.length ? free.names : [called(blocked.taken?.id ?? '')];
      if (free?.locked) return lockedLine(free.locked, free.called);
      const quoted = some(names.map((name) => `“${name}”`));
      return line({ names: quoted, button: say('free') }, free?.works ? '' : 'other');
    }
    case 'LOCKED':
      return lockedLine(blocked.locked ?? [], called);
    case 'INVALID': {
      if (blocked.step === 'takeTokens')
        return line({ names: some(preview.conflicts), ...box('takeTokens') }, 'takeTokens');
      if (blocked.step === 'keepTokens') return line(box('takeTokens'), 'keepTokens');
      if (blocked.needs) return needsLine(blocked.needs);
      if (blocked.over) return line({ most: MOST[blocked.over] ?? 0 }, `over.${blocked.over}`);
      const { subject } = blocked;
      return subject ? line({ name: called(subject.id) }, subject.kind) : line();
    }
    default:
      return line();
  }
}

function refusal(plan: Plan, free: Freeing | undefined): HTMLElement[] {
  return plan.blocked ? [h('p', { class: 'library-blocked' }, why(plan, free))] : [];
}

/**
 * Show the plan and resolve with what was chosen. `last` is the option just
 * ticked, which keeps the focus in the preview made again with it.
 */
function ask(
  plan: Plan,
  free: Freeing | undefined,
  options: PlanOptions,
  last: Choice,
): Promise<Choice> {
  const { preview, blocked } = plan;
  const nothing = !blocked && preview.action === 'none';
  const dialog = h('dialog', {
    class: 'ask library-preview',
    'aria-labelledby': 'ak-library-title',
  });
  const close = (value: Choice) => () => dialog.close(value);
  const cancel = button(say(blocked || nothing ? 'close' : 'cancel'), close(''));
  /** A choice that changes the plan, so the preview is made again with it. */
  const option = (value: 'discard' | 'keepFonts' | 'takeTokens', checked: boolean): HTMLElement => {
    const box = h('input', { type: 'checkbox', 'data-action': `library-${value}` });
    box.checked = checked;
    box.addEventListener('change', close(value));
    return h('label', { class: 'library-option' }, box, h('span', {}, say(value)));
  };
  const step = (value: 'rollback' | 'unpin' | 'drop' | 'free') =>
    button(say(value), close(value), { 'data-action': `library-${value}` });
  // The title and licence stand above and the answers below; what changes scrolls.
  const body = h(
    'div',
    { class: 'library-body', tabindex: '0', role: 'group', 'aria-label': say('changes') },
    ...refusal(plan, free),
    ...(nothing ? [h('p', {}, say('upToDate'))] : details(preview)),
  );
  dialog.append(
    h(
      'h2',
      { id: 'ak-library-title' },
      say('title', {
        name: preview.name ?? preview.id,
        from: preview.from ?? 0,
        to: preview.to,
      }),
    ),
    ...(nothing ? [] : [licence(preview)]),
    body,
    ...(preview.localEdits.length > 0 || options.discardLocalEdits
      ? [option('discard', options.discardLocalEdits === true)]
      : []),
    ...(blocked?.code === 'FONT_CONFLICT' || options.keepFonts
      ? [option('keepFonts', options.keepFonts === true)]
      : []),
    ...(blocked?.step === 'takeTokens' || options.takeTokens
      ? [option('takeTokens', options.takeTokens === true)]
      : []),
    h(
      'div',
      { class: 'buttons' },
      cancel,
      blocked?.code === 'OLDER_RELEASE' ? step('rollback') : null,
      blocked?.code === 'PINNED' ? step('unpin') : null,
      blocked?.code === 'ORPHANS_FULL' ? step('drop') : null,
      free?.works ? step('free') : null,
      blocked || nothing
        ? null
        : button(say(options.rollback ? 'acceptRollback' : 'accept'), close('accept'), {
            class: 'primary',
            'data-action': 'library-accept',
          }),
    ),
  );
  document.body.append(dialog);
  dialog.showModal();
  const ticked = dialog.querySelector<HTMLElement>(`[data-action="library-${last}"]`);
  (ticked?.matches('input') ? ticked : cancel).focus();
  return new Promise((resolve) =>
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        resolve(dialog.returnValue as Choice);
      },
      { once: true },
    ),
  );
}

async function read(file: File): Promise<Library | string> {
  // Bytes are never fewer than characters, so this bounds the text before it is read.
  if (file.size > DESIGN_LIMITS.sourceLength) return say('tooLarge');
  let source: string;
  try {
    source = await file.text();
  } catch {
    return say('unreadable');
  }
  const found = parseLibrary(source);
  if (found.ok) return found.library;
  const first = found.problems[0];
  return `${say('notLibrary')} ${first ? first.message : ''}`;
}

/** `since` watches the design from when the file was asked for. */
async function preview(
  app: App,
  id: string,
  file: File,
  rollback: boolean,
  since: Watch,
): Promise<void> {
  const library = await read(file);
  // A design on its way is waited for, and the one asked about may be gone.
  const gone = await since();
  if (gone) return app.message(say('notPreviewed', { name: file.name, message: t(goneKey(gone)) }));
  const opened = app.file;
  // What was typed meanwhile is stored first, so the preview is over it.
  if (uncommitted()) (document.activeElement as HTMLElement).blur();
  if (typeof library === 'string') return app.message(library);
  if (library.id !== id) return app.message(say('otherLibrary', { found: library.id, id }));
  const options: PlanOptions = { rollback };
  for (let choice: Choice = ''; ; ) {
    const before = app.document;
    const plan = planLibrary(before, library, options);
    const free = plan.blocked?.code === 'ID_TAKEN' ? freeing(before, library) : undefined;
    choice = await ask(plan, free, options, choice);
    if (choice === '') return;
    if (app.file !== opened || app.document !== before) return app.message(say('changedSince'));
    if (choice === 'accept') return accept(app, plan, options);
    if (choice === 'rollback') options.rollback = true;
    else if (choice === 'discard') options.discardLocalEdits = !options.discardLocalEdits;
    else if (choice === 'keepFonts') options.keepFonts = !options.keepFonts;
    else if (choice === 'takeTokens') options.takeTokens = !options.takeTokens;
    else if (choice === 'unpin') pin(app, id, false);
    else if (choice === 'free') app.runExact(free?.commands ?? [], 'library');
    else {
      const commands = (plan.blocked?.instances ?? []).flatMap(
        (instance) => dropOrphaned(before, instance) ?? [],
      );
      app.runExact(commands, 'library');
    }
  }
}

function accept(app: App, plan: Plan, options: PlanOptions): void {
  if (!app.runExact(plan.commands, 'library')) return;
  const { preview } = plan;
  // The server unpacks compressed fonts when it opens a design.
  const packed = preview.changed.added
    .concat(preview.changed.modified)
    .some((e) => e.kind === 'asset' && /woff/iu.test(app.document.assets?.[e.id]?.mime ?? ''));
  const done = options.rollback ? 'rolledBack' : 'updated';
  const values = { name: preview.name ?? preview.id, to: preview.to };
  app.message(`${say(done, values)}${packed ? ` ${say('reloadFonts')}` : ''}`);
}

function pin(app: App, id: string, pinned: boolean): void {
  const command = pinCommand(app.document, id, pinned);
  if (command) app.runExact([command], 'library');
}

function choose(app: App, id: string, rollback: boolean): void {
  const input = h('input', { type: 'file', accept: '.json,application/json' });
  // A design can be read while the file is being chosen.
  const since = app.keepWatch();
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void preview(app, id, file, rollback, since);
  });
  input.click();
}

function row(app: App, use: LibraryUse): HTMLElement {
  const facts = [
    say('release', { release: use.release }),
    use.pinned ? say('pinned') : '',
    terms(use.license ?? {}),
  ].filter(Boolean);
  const named = use.name || use.id;
  const action = (key: string, run: () => void, what: string) =>
    button(say(key), run, {
      'data-action': what,
      'data-id': use.id,
      'aria-label': `${say(key)}: ${named}`,
    });
  return h(
    'div',
    { class: 'library-row', 'data-id': use.id },
    h('strong', {}, named),
    h('span', {}, facts.join(' · ')),
    ...(use.notices ?? []).map((carried) => h('span', {}, notice(carried))),
    action('check', () => choose(app, use.id, false), 'library-check'),
    action('back', () => choose(app, use.id, true), 'library-back'),
    action(
      use.pinned ? 'unpin' : 'pin',
      () => pin(app, use.id, use.pinned !== true),
      'library-pin',
    ),
  );
}

export const libraryFeature: Feature = {
  id: 'library',
  panel(app) {
    const uses = app.file === '' ? undefined : app.document.libraries;
    if (!uses?.length) return null;
    return {
      side: 'left',
      title: say('panel'),
      body: h('div', { class: 'library-list' }, ...uses.map((use) => row(app, use))),
    };
  },
  messages: {
    'library.panel': ['Shared libraries', 'Thư viện dùng chung'],
    'library.release': ['Version {release}', 'Phiên bản {release}'],
    'library.pinned': ['Pinned', 'Đã ghim'],
    'library.licenseMissing': ['No licence declared', 'Chưa khai báo giấy phép'],
    'library.check': ['Preview an update from a file…', 'Xem trước bản cập nhật từ tệp…'],
    'library.title': ['{name}: version {from} to {to}', '{name}: phiên bản {from} sang {to}'],
    'library.upToDate': [
      'The design already has this release.',
      'Thiết kế đã dùng bản phát hành này.',
    ],
    'library.component': ['Component', 'Thành phần'],
    'library.token': ['Token', 'Token'],
    'library.asset': ['File', 'Tệp'],
    'library.added': ['Added', 'Thêm mới'],
    'library.modified': ['Changed', 'Thay đổi'],
    'library.removed': ['Removed', 'Bị xóa'],
    'library.affected': ['Instances affected', 'Bản sao bị ảnh hưởng'],
    'library.kept': ['Overrides kept', 'Ghi đè được giữ'],
    'library.orphaned': [
      'Overrides with no target now (kept in the design)',
      'Ghi đè không còn đích (vẫn lưu trong thiết kế)',
    ],
    'library.restored': ['Overrides restored', 'Ghi đè được khôi phục'],
    'library.missing': ['Missing from the library', 'Thiếu trong thư viện'],
    'library.removed-from-library': [
      'removed by the library, kept here',
      'thư viện đã xóa, vẫn giữ tại đây',
    ],
    'library.not-in-library': ['not in the library', 'không có trong thư viện'],
    'library.required-token': [
      'the library needs this token from the design',
      'thư viện cần token này từ thiết kế',
    ],
    'library.localEdits': [
      'Edited in this design and changed by the release',
      'Đã sửa trong thiết kế và cũng được bản phát hành thay đổi',
    ],
    'library.conflicts': [
      'Your own tokens of the same name stay',
      'Token cùng tên của bạn được giữ nguyên',
    ],
    'library.licence': ['Licence: {now}', 'Giấy phép: {now}'],
    'library.licenceChanged': [
      'The licence or holder changes from {was} to {now}.',
      'Giấy phép hoặc chủ sở hữu đổi từ {was} sang {now}.',
    ],
    'library.heldBy': ['held by {holder}', 'chủ sở hữu {holder}'],
    'library.notice': [
      'Includes {count} component(s) from "{library}" under their own licence: {terms}',
      'Có {count} thành phần từ "{library}" theo giấy phép riêng: {terms}',
    ],
    'library.font': ['Font', 'Phông chữ'],
    'library.font-not-supplied': [
      'neither the library nor the design has this font',
      'thư viện và thiết kế đều không có phông này',
    ],
    'library.keptFonts': ['Your fonts stay', 'Phông chữ của bạn được giữ'],
    'library.droppedMode': [
      'No colour set called "{mode}" remains, so the design returns to its standard one.',
      'Không còn bộ màu "{mode}", nên thiết kế trở về bộ tiêu chuẩn.',
    ],
    'library.fallback': [
      'These no longer change with the colour set "{mode}" and take their standard values',
      'Các mục này không còn đổi theo bộ màu "{mode}" và dùng giá trị tiêu chuẩn',
    ],
    'library.restoredMode': [
      'The design returns to the colour set "{mode}".',
      'Thiết kế trở lại bộ màu "{mode}".',
    ],
    'library.changes': ['What changes', 'Những gì thay đổi'],
    'library.discard': [
      'Discard my changes to what this release replaces',
      'Bỏ các thay đổi của tôi ở phần bản phát hành này thay thế',
    ],
    'library.keepFonts': ['Keep my fonts', 'Giữ phông chữ của tôi'],
    'library.takeTokens': [
      'Use the library’s values for my tokens of the same name',
      'Dùng giá trị của thư viện cho các token cùng tên của tôi',
    ],
    'library.inlined': [
      'Written as plain values, so your own tokens stay as they are',
      'Được ghi thành giá trị cố định để token của bạn giữ nguyên',
    ],
    'library.alias-cycle': [
      'it would loop through one of your tokens',
      'nếu không sẽ tạo vòng lặp qua một token của bạn',
    ],
    'library.token-type': [
      'your token of that name is of another type',
      'token cùng tên của bạn thuộc loại khác',
    ],
    'library.unreturned': [
      'These tokens keep their new value: the one you had before is not recorded',
      'Các token này giữ giá trị mới: giá trị trước đó của bạn không được ghi lại',
    ],
    'library.unlinked': [
      'Links removed because their target is not in this version',
      'Liên kết bị gỡ vì đích không còn trong phiên bản này',
    ],
    'library.older-than-record': [
      'Only the last update can be undone exactly. Going back to version {to} is an ordinary change; check what changes below.',
      'Chỉ lần cập nhật gần nhất mới hoàn tác được chính xác. Quay về phiên bản {to} là một thay đổi thông thường; hãy xem phần thay đổi bên dưới.',
    ],
    'library.take-tokens': [
      'Your tokens will be replaced, so this is not an exact return.',
      'Token của bạn sẽ bị thay, nên đây không phải là trở về nguyên trạng.',
    ],
    'library.rollback': ['Roll back to this version', 'Quay lại phiên bản này'],
    'library.drop': ['Delete the kept-aside overrides', 'Xóa các ghi đè đang lưu riêng'],
    'library.pin': ['Pin this version', 'Ghim phiên bản này'],
    'library.unpin': ['Unpin', 'Bỏ ghim'],
    'library.back': ['Roll back from a file…', 'Quay lại bản cũ từ tệp…'],
    'library.acceptRollback': ['Accept rollback', 'Chấp nhận quay lại'],
    'library.more': ['and {count} more', 'và {count} mục khác'],
    'library.accept': ['Accept update', 'Chấp nhận cập nhật'],
    'library.cancel': ['Cancel', 'Hủy'],
    'library.close': ['Close', 'Đóng'],
    'library.tooLarge': [
      'The file is larger than a library can be.',
      'Tệp lớn hơn mức một thư viện cho phép.',
    ],
    'library.unreadable': ['The file could not be read.', 'Không đọc được tệp.'],
    'library.notLibrary': [
      'That file is not a usable library.',
      'Tệp này không phải thư viện dùng được.',
    ],
    'library.notPreviewed': [
      '{name} was not previewed: {message}',
      'Chưa xem trước {name}: {message}',
    ],
    'library.otherLibrary': [
      'That file is the library "{found}", not "{id}".',
      'Tệp này là thư viện "{found}", không phải "{id}".',
    ],
    'library.changedSince': [
      'The design changed, so nothing was updated. Preview the file again.',
      'Thiết kế đã thay đổi nên chưa cập nhật gì. Hãy xem trước tệp lần nữa.',
    ],
    'library.updated': [
      '{name} is now at version {to}. Undo takes it back.',
      '{name} đã lên phiên bản {to}. Có thể hoàn tác.',
    ],
    'library.rolledBack': [
      '{name} is back at version {to}. Undo takes it back.',
      '{name} đã quay lại phiên bản {to}. Có thể hoàn tác.',
    ],
    'library.reloadFonts': [
      'Save and reload to see its new fonts.',
      'Hãy lưu và tải lại để thấy phông chữ mới.',
    ],
    'library.change': ['library update', 'cập nhật thư viện'],
    'library.lock.content': ['content', 'nội dung'],
    'library.lock.style': ['style', 'kiểu dáng'],
    'library.lock.geometry': ['position and size', 'vị trí và kích thước'],
    'library.lock.motion': ['motion', 'chuyển động'],
    'library.blocked.PINNED': [
      'This library is pinned, so nothing was changed. Use “{button}” below to go on.',
      'Thư viện này đang được ghim nên chưa thay đổi gì. Hãy dùng “{button}” bên dưới để tiếp tục.',
    ],
    'library.blocked.OLDER_RELEASE': [
      'This file is version {to}, older than version {from} in the design. Use “{button}” below to go back to it.',
      'Tệp này là phiên bản {to}, cũ hơn phiên bản {from} trong thiết kế. Hãy dùng “{button}” bên dưới để quay lại phiên bản đó.',
    ],
    'library.blocked.REPUBLISHED': [
      'This file has the same version number and different content. Ask its author for a new version number.',
      'Tệp này cùng số phiên bản nhưng nội dung khác. Hãy đề nghị tác giả phát hành số phiên bản mới.',
    ],
    'library.blocked.NOT_PREVIOUS': [
      'This is not the version {to} the design used before. Close this, then use “{button}” with the file of that version or an older one.',
      'Đây không phải phiên bản {to} mà thiết kế đã dùng trước đó. Hãy đóng hộp thoại, rồi dùng “{button}” với đúng tệp của phiên bản đó hoặc một phiên bản cũ hơn.',
    ],
    'library.blocked.NOT_OLDER': [
      'This file is not older than version {from} in the design. Close this and use “{button}” instead.',
      'Tệp này không cũ hơn phiên bản {from} trong thiết kế. Hãy đóng hộp thoại và dùng “{button}”.',
    ],
    'library.blocked.LOCAL_EDITS': [
      'This would replace your changes to: {names}. Tick “{box}” below to replace them.',
      'Thao tác này sẽ ghi đè các thay đổi của bạn ở: {names}. Hãy đánh dấu ô “{box}” bên dưới để thay chúng.',
    ],
    'library.blocked.FONT_CONFLICT': [
      'The library has a different file for the font “{name}”, which the design already uses. Tick “{box}” below to keep yours.',
      'Thư viện có tệp khác cho phông chữ “{name}” mà thiết kế đang dùng. Hãy đánh dấu ô “{box}” bên dưới để giữ phông của bạn.',
    ],
    'library.blocked.ORPHANS_FULL': [
      'Too many overrides are kept aside to add more, on: {names}. Use “{button}” below to make room.',
      'Có quá nhiều ghi đè đang lưu riêng nên không thêm được nữa, tại: {names}. Hãy dùng “{button}” bên dưới để có chỗ.',
    ],
    'library.blocked.ID_TAKEN': [
      'This library needs IDs that yours hold: {names}. “{button}” changes only those IDs, and links and instances follow. Undo takes it back.',
      'Thư viện này cần các ID mà phần của bạn đang giữ: {names}. “{button}” chỉ đổi các ID đó, liên kết và bản sao đi theo. Có thể hoàn tác.',
    ],
    'library.blocked.ID_TAKEN.other': [
      'This library needs IDs that yours hold: {names}. Ask your agent to give them other IDs, then preview the file again.',
      'Thư viện này cần các ID mà phần của bạn đang giữ: {names}. Hãy nhờ trợ lý AI cấp ID khác cho chúng, rồi xem trước tệp lần nữa.',
    ],
    'library.free': ['Give them new IDs', 'Cấp ID mới'],
    'library.blocked.NOT_IN_USE': [
      'The design does not use this library.',
      'Thiết kế không dùng thư viện này.',
    ],
    'library.blocked.LOCKED': [
      'Locked layers would change: {names}. Unlock them in Layers, then preview the file again.',
      'Các lớp đã khóa sẽ bị thay đổi: {names}. Hãy mở khóa trong bảng Lớp, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.LOCKED.other': [
      'Locked layers would change: {names}. The lock button in Layers lifts only the position lock, so ask your agent to lift the others, then preview the file again.',
      'Các lớp đã khóa sẽ bị thay đổi: {names}. Nút khóa trong bảng Lớp chỉ mở khóa vị trí, nên hãy nhờ trợ lý AI mở các khóa còn lại, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID': [
      'The new version does not fit this design, so nothing was changed. Ask your agent or the library’s author what to change.',
      'Phiên bản mới không khớp với thiết kế này nên chưa thay đổi gì. Hãy hỏi trợ lý AI hoặc tác giả thư viện xem cần sửa gì.',
    ],
    'library.blocked.INVALID.takeTokens': [
      'The new version cannot use your value of: {names}. Tick “{box}” below to take the library’s value.',
      'Phiên bản mới không dùng được giá trị của bạn ở: {names}. Hãy đánh dấu ô “{box}” bên dưới để lấy giá trị của thư viện.',
    ],
    'library.blocked.INVALID.keepTokens': [
      'With the library’s values the design would not be valid. Untick “{box}” below to keep your own.',
      'Với giá trị của thư viện, thiết kế sẽ không hợp lệ. Hãy bỏ đánh dấu ô “{box}” bên dưới để giữ giá trị của bạn.',
    ],
    'library.blocked.INVALID.needs': [
      'This version needs tokens the design does not have: {names}. Ask your agent to add them, then preview the file again.',
      'Phiên bản này cần các token mà thiết kế chưa có: {names}. Hãy nhờ trợ lý AI thêm vào, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.retyped': [
      'Tokens of yours have the wrong type for this version: {names}. Ask your agent to change the type or rename your token, then preview the file again.',
      'Một số token của bạn khác loại mà phiên bản này cần: {names}. Hãy nhờ trợ lý AI đổi loại hoặc đổi tên token của bạn, rồi xem trước tệp lần nữa.',
    ],
    'library.retyped': [
      '“{name}” is a {has} token and has to be a {type} token',
      '“{name}” là token {has} và cần là token {type}',
    ],
    'library.type.color': ['colour', 'màu'],
    'library.type.number': ['number', 'số'],
    'library.type.font': ['font', 'phông chữ'],
    'library.blocked.INVALID.over.layers': [
      'The design would have more layers than it can. Delete layers you no longer need, then preview the file again.',
      'Thiết kế sẽ có nhiều lớp hơn mức cho phép. Hãy xóa các lớp không còn cần, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.over.depth': [
      'Layers would be nested more deeply than a design allows. Take groups or components out of one another, then preview the file again.',
      'Các lớp sẽ lồng nhau sâu hơn mức cho phép. Hãy tách bớt các nhóm hoặc thành phần lồng nhau, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.over.file': [
      'The design file would become too large. Delete layers or pictures you no longer need, then preview the file again.',
      'Tệp thiết kế sẽ quá lớn. Hãy xóa các lớp hoặc hình ảnh không còn cần, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.over.modes': [
      'The design would have more than {most} colour sets. Ask your agent to remove some, then preview the file again.',
      'Thiết kế sẽ có hơn {most} bộ màu. Hãy nhờ trợ lý AI bỏ bớt, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.over.tokens': [
      'The design would have more than {most} tokens. Ask your agent to remove some, then preview the file again.',
      'Thiết kế sẽ có hơn {most} token. Hãy nhờ trợ lý AI bỏ bớt, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.over.assets': [
      'The design would have more than {most} files (pictures and fonts). Ask your agent to remove some, then preview the file again.',
      'Thiết kế sẽ có hơn {most} tệp (hình ảnh và phông chữ). Hãy nhờ trợ lý AI bỏ bớt, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.over.assetBytes': [
      'Pictures and fonts would take more than {most} MB together. Ask your agent to remove or shrink some, then preview the file again.',
      'Hình ảnh và phông chữ sẽ chiếm tổng cộng hơn {most} MB. Hãy nhờ trợ lý AI bỏ bớt hoặc thu nhỏ, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.layer': [
      'The new version does not fit the layer “{name}”. Change or delete that layer, then preview the file again.',
      'Phiên bản mới không khớp với lớp “{name}”. Hãy sửa hoặc xóa lớp đó, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.token': [
      'The new version does not fit the token “{name}”. Ask your agent to change it, then preview the file again.',
      'Phiên bản mới không khớp với token “{name}”. Hãy nhờ trợ lý AI sửa token đó, rồi xem trước tệp lần nữa.',
    ],
    'library.blocked.INVALID.asset': [
      'The new version does not fit the file “{name}”. Ask your agent to replace it, then preview the file again.',
      'Phiên bản mới không khớp với tệp “{name}”. Hãy nhờ trợ lý AI thay tệp đó, rồi xem trước tệp lần nữa.',
    ],
  },
  css: [
    '.library-row{display:flex;flex-direction:column;gap:3px;align-items:flex-start}',
    '.library-row>span{font-size:11px;color:var(--muted)}',
    '.library-list{display:flex;flex-direction:column;gap:10px}',
    'dialog.library-preview h2{font-size:14px;text-transform:none;letter-spacing:0;color:var(--ink);margin:0 0 8px;overflow-wrap:anywhere}',
    'dialog.library-preview ul{margin:2px 0 8px;padding-left:18px;overflow-wrap:anywhere}',
    'dialog.library-preview p{margin:0 0 8px}',
    'dialog.library-preview code{overflow-wrap:anywhere}',
    'dialog.library-preview .buttons{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}',
    'dialog.library-preview .library-blocked{margin:10px 0 4px}',
    'dialog.library-preview .library-option{display:flex;gap:8px;align-items:flex-start;margin:10px 0}',
    // A notice about what just happened stands over an open drawer, not under it.
    '.shell[data-drawer=left] .foot:has(.notice),.shell[data-drawer=right] .foot:has(.notice){z-index:3}',
  ].join(''),
};
