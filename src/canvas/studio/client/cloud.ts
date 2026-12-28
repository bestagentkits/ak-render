/** Collaboration controls exist only when the loopback server advertises one Cloud file.
 * Presence has no payload. Polling updates activity, never the design or its base revision.
 */
import type {
  CloudLayerReview,
  CloudPresence,
  CloudRevision,
} from '../../../cloud/cloud-documents-client.js';
import { serializeDesign } from '../../../design/serialize.js';
import type { App } from './app.js';
import { button, h } from './dom.js';
import { ApiError, api, type Files } from './files.js';
import { currentLanguage, t } from './i18n.js';

const words = (en: string, vi: string) => (currentLanguage() === 'vi' ? vi : en);
const editable = (role: string) => role === 'manager' || role === 'editor';

function download(source: string, name: string) {
  const url = URL.createObjectURL(new Blob([source], { type: 'application/json' }));
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

type Page = { revisions: CloudRevision[]; nextCursor?: string };

export class CloudPanel {
  private readonly dialog = h('dialog', { class: 'cloud-panel', 'aria-labelledby': 'cloud-title' });
  private readonly signal = h('p', { class: 'cloud-signal', role: 'status' });
  private readonly error = h('p', { role: 'alert', class: 'cloud-error' });
  private readonly history = h('div', { class: 'cloud-log' });
  private readonly conversation = h('div', { class: 'cloud-log' });
  private latest: CloudPresence | undefined;
  private offline = false;
  private refused = false;
  private running = false;
  private probe = 0;
  private started = false;
  private action = 0;
  private trigger: HTMLButtonElement | undefined;
  private readonly drafts = new Map<string, string>();

  constructor(
    private readonly app: App,
    private readonly files: Files,
  ) {
    app.on(() => {
      if (!this.files.cloud) return;
      this.refreshLabel();
      if (this.started) return;
      this.started = true;
      document.body.append(this.dialog);
      void this.pulse();
      window.setInterval(() => {
        if (document.visibilityState === 'visible') void this.pulse();
      }, 10000);
      window.addEventListener('online', () => void this.pulse());
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void this.pulse();
      });
    });
    this.dialog.addEventListener('close', () => {
      this.action++;
    });
  }

  control(): HTMLElement {
    this.trigger = button('Cloud', () => this.open(), {
      'data-action': 'cloud',
      'aria-label': t('cloudOpen'),
      class: 'cloud-button',
    });
    this.refreshLabel();
    return this.trigger;
  }

  private refreshLabel() {
    const info = this.files.cloud;
    const trigger = this.trigger;
    if (!info || !trigger) return;
    const newer = (this.latest?.headRevision ?? 0) > info.revision;
    const role = info.role;
    const names: Record<string, string> = {
      manager: words('Manager', 'Quản lý'),
      editor: words('Editor', 'Chỉnh sửa'),
      reviewer: words('Reviewer', 'Nhận xét'),
      viewer: words('Viewer', 'Chỉ xem'),
    };
    const detail = this.refused
      ? words('Access ended', 'Đã mất quyền')
      : this.offline
        ? words('Offline', 'Ngoại tuyến')
        : newer
          ? t('cloudChanged')
          : (names[role] ?? role);
    const title = `Cloud · r${info.revision} · ${detail}`;
    if (trigger.textContent !== title) trigger.textContent = title;
    trigger.classList.toggle('changed', this.offline || this.refused || newer);
    const seen = this.latest;
    const status =
      title +
      (!this.offline && !this.refused && seen
        ? ' · ' +
          seen.online +
          words(' active recently', ' vừa hoạt động') +
          ' · ' +
          seen.comments +
          words(seen.comments === 1 ? ' comment' : ' comments', ' nhận xét')
        : '');
    if (this.signal.textContent !== status) this.signal.textContent = status;
  }

  private async pulse(fresh = false) {
    const info = this.files.cloud;
    if (!info || (this.running && !fresh)) return false;
    // An explicit permission check supersedes any earlier background poll.
    const probe = ++this.probe;
    this.running = true;
    const was = this.app.readOnly;
    try {
      const value = await api<CloudPresence>('api/presence', {});
      if (info !== this.files.cloud || probe !== this.probe) return false;
      const changed =
        this.refused || info.role !== value.role || info.canExport !== value.canExport;
      this.offline = false;
      this.refused = false;
      this.latest = value;
      info.role = value.role;
      info.canExport = value.canExport;
      this.app.readOnly = !editable(info.role);
      if (changed && this.dialog.open) this.open();
      return !this.app.readOnly;
    } catch (error) {
      if (info !== this.files.cloud || probe !== this.probe) return false;
      if (
        error instanceof ApiError &&
        ['DOC_NOT_FOUND', 'DOC_FORBIDDEN', 'UNAUTHENTICATED'].includes(error.code)
      ) {
        const redraw = !this.refused && this.dialog.open;
        this.refused = true;
        this.app.readOnly = true;
        // Retire pending controls and ignore in-flight reads.
        if (redraw) this.open();
        this.history.replaceChildren();
        this.conversation.replaceChildren();
      } else this.offline = true;
      return false;
    } finally {
      if (probe === this.probe) {
        this.running = false;
        if (this.app.readOnly !== was) this.app.emit('selection');
        this.refreshLabel();
      }
    }
  }

  /** Keep an old browser draft distinct from the current (possibly locked)
   * revision. A cached editor role alone cannot reopen stored work. */
  async recover(action: 'download' | 'restore' | 'discard') {
    const draft = this.files.offered;
    if (!draft || this.app.readOnly || this.app.busy) return;
    const allowed = await this.pulse(true);
    if (draft !== this.files.offered || this.app.readOnly || this.app.busy) return;
    if (!allowed) {
      if (this.offline) {
        this.files.draftProblem = 'offline';
        this.app.emit('selection');
      }
      return;
    }
    if (this.files.draftProblem === 'offline') {
      this.files.draftProblem = undefined;
      this.app.emit('selection');
    }
    if (action === 'restore') await this.files.restore();
    else if (action === 'discard') await this.files.discard();
    else if (this.files.cloud?.canExport)
      download(
        serializeDesign(draft.document),
        this.app.file.replace(/\.akdesign$/u, '-draft.akdesign'),
      );
  }

  copy() {
    if (this.app.settle?.() === false) return;
    if (this.app.readOnly && !this.files.dirty) return;
    download(serializeDesign(this.app.document), this.app.file);
  }

  async reload() {
    if (this.files.dirty && !window.confirm(t('cloudConfirm'))) return;
    this.dialog.close();
    await this.files.reload();
    await this.pulse();
  }

  private fail(error: unknown) {
    this.error.textContent =
      error instanceof ApiError
        ? error.message
        : words('Cloud did not answer. Try again.', 'Cloud chưa phản hồi. Hãy thử lại.');
  }

  private async log(turn: number, cursor?: string) {
    try {
      const page = await api<Page>('api/history', { cursor });
      if (turn !== this.action) return;
      if (!cursor) this.history.replaceChildren();
      const info = this.files.cloud;
      if (!info) return;
      for (const record of page.revisions) {
        const revision = record.revision;
        const fetchCopy = async () => {
          try {
            const snapshot = await api<{ source: string }>('api/snapshot', { revision });
            if (turn === this.action) download(snapshot.source, `snapshot-r${revision}.akdesign`);
          } catch (error) {
            this.fail(error);
          }
        };
        const restore = async () => {
          if (
            this.files.dirty ||
            this.files.state === 'saving' ||
            this.app.busy ||
            this.app.readOnly ||
            info !== this.files.cloud
          )
            return;
          if (
            !window.confirm(
              words(
                `Restore r${revision} as a new revision?`,
                `Khôi phục r${revision} thành phiên bản mới?`,
              ),
            )
          )
            return;
          try {
            await api('api/restore', { cloudBase: info.revision, revision, confirm: true });
            await this.reload();
          } catch (error) {
            this.fail(error);
          }
        };
        const changed = record.changedBlocks.join(', ');
        this.history.append(
          h(
            'article',
            {},
            h('strong', {}, `r${revision} · ${new Date(record.at).toLocaleString()}`),
            h(
              'p',
              {},
              changed,
              record.changedFrame
                ? words(' · Design or other layers', ' · Thiết kế hoặc các lớp khác')
                : '',
            ),
            h(
              'div',
              { class: 'cloud-actions' },
              info.canExport && button(words('Snapshot', 'Tải bản lưu'), () => void fetchCopy()),
              !this.app.readOnly &&
                revision !== info.revision &&
                button(words('Restore', 'Khôi phục'), () => void restore(), {
                  disabled: this.files.dirty || this.files.state === 'saving',
                }),
            ),
          ),
        );
      }
      if (page.nextCursor) {
        const more = button(words('Earlier revisions', 'Các phiên bản trước'), () => {
          more.remove();
          void this.log(turn, page.nextCursor);
        });
        this.history.append(more);
      }
    } catch (error) {
      if (turn === this.action) this.fail(error);
    }
  }

  private async comments(turn: number) {
    try {
      const { reviews } = await api<{ reviews: CloudLayerReview[] }>('api/reviews', {});
      if (turn !== this.action) return;
      this.conversation.replaceChildren(
        ...reviews
          .reverse()
          .map((item) =>
            h(
              'article',
              {},
              h('strong', {}, `${item.layerId} · r${item.revision}`),
              h('p', {}, item.text),
              h('small', {}, `${item.author} · ${new Date(item.at).toLocaleString()}`),
            ),
          ),
      );
      if (!reviews.length)
        this.conversation.append(h('p', {}, words('No comments yet.', 'Chưa có nhận xét.')));
    } catch (error) {
      if (turn === this.action) this.fail(error);
    }
  }

  open() {
    const info = this.files.cloud;
    if (!info) return;
    const turn = ++this.action;
    const layerId = this.app.selection[0];
    const cloudBase = info.revision;
    const key = `${cloudBase}/${layerId}`;
    const input = h('textarea', {
      maxlength: 1000,
      rows: 3,
      'aria-label': words('Comment', 'Nhận xét'),
    });
    input.value = this.drafts.get(key) ?? '';
    input.addEventListener('input', () => this.drafts.set(key, input.value));
    const send = button(
      words('Post comment', 'Gửi nhận xét'),
      async () => {
        if (!input.value.trim()) return;
        send.disabled = true;
        this.error.textContent = '';
        try {
          const text = input.value;
          await api('api/comment', { layerId, cloudBase, text });
          if (this.drafts.get(key) === text) this.drafts.delete(key);
          if (turn === this.action && input.value === text) input.value = '';
          await this.comments(turn);
          await this.pulse();
        } catch (error) {
          this.fail(error);
        } finally {
          send.disabled = false;
        }
      },
      { class: 'primary' },
    );
    const refresh = () => {
      this.error.textContent = '';
      void this.pulse();
      if (!this.refused) {
        void this.comments(turn);
        void this.log(turn);
      }
    };
    this.history.replaceChildren();
    this.conversation.replaceChildren();
    const canReview = !this.refused && info.role !== 'viewer';
    this.dialog.replaceChildren(
      h(
        'header',
        {},
        h('h2', { id: 'cloud-title' }, t('cloudOpen')),
        button(words('Close', 'Đóng'), () => this.dialog.close()),
      ),
      h('h3', {}, this.app.document.name ?? this.app.file),
      this.signal,
      h(
        'div',
        { class: 'cloud-actions' },
        (!this.app.readOnly || this.files.dirty) && button(t('cloudCopy'), () => this.copy()),
        button(t('cloudReload'), () => void this.reload()),
        button(words('Refresh', 'Làm mới'), refresh),
      ),
      this.error,
      this.files.changedElsewhere.length > 0
        ? h(
            'p',
            {},
            words('Changed layers · ', 'Lớp đã đổi · '),
            this.files.changedElsewhere.join(', '),
          )
        : '',
      this.files.frameChanged
        ? h(
            'p',
            {},
            words(
              'Design settings or other layers also changed.',
              'Cài đặt thiết kế hoặc các lớp khác đã thay đổi.',
            ),
          )
        : '',
      h(
        'div',
        { class: 'cloud-columns' },
        h(
          'section',
          {},
          h('h2', {}, words('Comments', 'Nhận xét')),
          canReview &&
            (layerId
              ? h(
                  'div',
                  { class: 'cloud-form' },
                  h('strong', {}, `${layerId} · r${cloudBase}`),
                  input,
                  send,
                )
              : h(
                  'p',
                  {},
                  words('Select a layer before commenting.', 'Chọn một lớp trước khi nhận xét.'),
                )),
          this.conversation,
        ),
        h('section', {}, h('h2', {}, words('History', 'Lịch sử')), this.history),
      ),
    );
    if (!this.dialog.open) this.dialog.showModal();
    refresh();
  }
}
