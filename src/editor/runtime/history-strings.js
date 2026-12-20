/**
 * Interface text of drafts and history, in the page's language (English by
 * default, Vietnamese for `vi`). Kept apart from `strings.js` so the history
 * feature reads as one module.
 */

const EN = {
  history: 'History',
  historyTip: 'Drafts, snapshots and restore',
  close: 'Close',
  // Status line. A draft never updates the file, so no message says it did.
  draftPending: 'Unsaved changes · saving a draft in this browser…',
  draftSaved: (time) => `Draft kept in this browser at ${time} · the file is unchanged`,
  draftSavedInvalid: (time) =>
    `Draft kept in this browser at ${time}, problem included · fix it before you save`,
  draftFailed: {
    quota:
      'Draft not saved: this browser is out of storage space. Download a copy to keep your work',
    blocked: 'Draft not saved: this browser blocks storage. Download a copy to keep your work',
    error: 'Draft not saved. Your changes are still open in this tab; download a copy to keep them',
  },
  draftUnavailable:
    'This browser keeps no drafts here, so changes live in this tab only. Download a copy to keep them',
  otherTab: 'Also open in another tab',
  conflict: 'Also being edited in another tab · each tab keeps its own draft',
  // Recovery.
  recoverTitle: 'Unsaved draft found',
  recoverCurrent: (time) => `Saved in this browser ${time}. The file itself was not changed.`,
  recoverStale: (time) =>
    `Saved in this browser ${time}, on an older version of this file. Compare before you restore it.`,
  recoverCopy: (time, where) =>
    `Saved ${time} in another copy of this document (${where}). Compare before you restore it.`,
  recoverCount: (index, total) => `${index} of ${total}`,
  recoverChanges: (count) =>
    `${count} block${count === 1 ? ' differs' : 's differ'} from this file`,
  recoverSame: 'Only page settings differ from this file',
  recoverInvalid:
    'It was kept while something needed a fix; restore it, then fix that before you save or download.',
  restoreDraft: 'Restore draft',
  compare: 'Compare',
  hideCompare: 'Hide comparison',
  discard: 'Discard',
  discardConfirm: 'Discard for good',
  later: 'Not now',
  next: 'Next draft',
  unreadable: (count) =>
    `${count} stored record${count === 1 ? '' : 's'} could not be read and ${count === 1 ? 'was' : 'were'} left untouched.`,
  restoredDraft: 'Draft restored · it stays a draft until you download or save the page',
  discarded: 'Draft discarded',
  // Panel.
  draftHeading: 'Draft',
  draftHelp:
    'While you edit, a draft is kept in this browser about a second after each change. It survives a reload or a crash, but it is not the file: the file on disk changes only when you save or download it. Drafts stay until you discard them or your changes match the file again.',
  storageMemory: 'Drafts and snapshots are kept in this tab only and are lost when it closes.',
  storageUsage: (used, quota) =>
    `Using ${used} of about ${quota} this browser allows for pages here.`,
  storagePersisted: 'This browser keeps this storage unless you clear site data.',
  storageEvictable:
    'This browser may clear this storage when it runs low on space, so download a copy of anything important.',
  snapshotsHeading: 'Snapshots',
  snapshotsHelp:
    'A snapshot is a named, read-only copy of the page with its media. Snapshots are never changed or removed automatically; restoring one adds a new snapshot instead of rewriting history.',
  snapshotName: 'Snapshot name',
  snapshotPlaceholder: 'e.g. Before the Q3 figures',
  snapshotSave: 'Save snapshot',
  snapshotSaved: (name) => `Snapshot “${name}” saved in this browser`,
  snapshotUnchanged: 'Nothing changed since the last snapshot',
  snapshotInvalid: 'Fix the highlighted problem before saving a snapshot',
  snapshotRetry: 'Another tab saved a snapshot meanwhile; saved yours after it',
  snapshotFailed: {
    quota: 'Snapshot not saved: this browser is out of storage space',
    blocked: 'Snapshot not saved: this browser blocks storage',
    error: 'Snapshot not saved',
  },
  snapshotCorrupt: 'This snapshot could not be read; it was left untouched',
  snapshotsEmpty: 'No snapshots yet.',
  forked: (count) =>
    `Two tabs saved snapshots at the same time, so history has ${count} branches. Nothing was lost: the latest snapshot of each branch is marked. Compare a branch with the newest one, or restore either.`,
  branch: 'Branch',
  branchLatest: 'Newest branch',
  compareBranch: (name) => `Compare “${name}” with the newest branch`,
  branchDiff: (from, to) => `Changes from “${from}” to “${to}”`,
  fileEntry: 'File on disk',
  fileEntryHelp: 'What this file holds: as opened, or as last saved here',
  by: { person: 'you', agent: 'an agent', system: 'the editor' },
  restore: 'Restore',
  restoreConfirm: (name) =>
    `Restore “${name}”? What you have open now is kept as a snapshot first, so nothing is lost.`,
  restoreYes: 'Restore',
  cancel: 'Cancel',
  keptName: (name) => `Work before restoring “${name}”`,
  restoredName: (name) => `Restored “${name}”`,
  restored: (name) => `Restored “${name}” · your previous work is a snapshot`,
  diffHeading: (name) => `Changes from “${name}” to what is open now`,
  diffSame: 'No differences.',
  diffDocument: (keys) => `Page settings changed: ${keys.join(', ')}`,
  kinds: { added: 'Added', removed: 'Removed', changed: 'Changed', moved: 'Moved' },
  draftEntry: 'Draft',
  contentHash: 'Content hash',
  imported: (count) =>
    `Added ${count} snapshot${count === 1 ? '' : 's'} this file carried to this browser's history`,
  importRejected: (count) =>
    `${count} snapshot${count === 1 ? '' : 's'} in this file did not verify and ${count === 1 ? 'was' : 'were'} not added`,
};

const VI = {
  history: 'Lịch sử',
  historyTip: 'Bản nháp, ảnh chụp và khôi phục',
  close: 'Đóng',
  draftPending: 'Có thay đổi chưa lưu · đang lưu bản nháp trong trình duyệt…',
  draftSaved: (time) => `Đã giữ bản nháp trong trình duyệt lúc ${time} · tệp chưa thay đổi`,
  draftSavedInvalid: (time) =>
    `Đã giữ bản nháp trong trình duyệt lúc ${time}, kể cả phần cần sửa · hãy sửa trước khi lưu`,
  draftFailed: {
    quota:
      'Chưa lưu được bản nháp: trình duyệt đã hết dung lượng. Hãy tải bản sao về để giữ công việc',
    blocked: 'Chưa lưu được bản nháp: trình duyệt chặn bộ nhớ. Hãy tải bản sao về để giữ công việc',
    error: 'Chưa lưu được bản nháp. Thay đổi vẫn còn trong thẻ này; hãy tải bản sao về để giữ lại',
  },
  draftUnavailable:
    'Trình duyệt này không giữ bản nháp ở đây, nên thay đổi chỉ nằm trong thẻ này. Hãy tải bản sao về để giữ lại',
  otherTab: 'Đang mở ở một thẻ khác',
  conflict: 'Cũng đang được sửa ở thẻ khác · mỗi thẻ giữ bản nháp riêng',
  recoverTitle: 'Tìm thấy bản nháp chưa lưu',
  recoverCurrent: (time) => `Đã lưu trong trình duyệt ${time}. Bản thân tệp không thay đổi.`,
  recoverStale: (time) =>
    `Đã lưu trong trình duyệt ${time}, trên một phiên bản cũ hơn của tệp này. Hãy so sánh trước khi khôi phục.`,
  recoverCopy: (time, where) =>
    `Đã lưu ${time} trong một bản sao khác của tài liệu này (${where}). Hãy so sánh trước khi khôi phục.`,
  recoverCount: (index, total) => `${index} / ${total}`,
  recoverChanges: (count) => `${count} khối khác với tệp này`,
  recoverSame: 'Chỉ phần cài đặt trang khác với tệp này',
  recoverInvalid:
    'Bản nháp được giữ khi còn chỗ cần sửa; hãy khôi phục rồi sửa chỗ đó trước khi lưu hoặc tải về.',
  restoreDraft: 'Khôi phục bản nháp',
  compare: 'So sánh',
  hideCompare: 'Ẩn so sánh',
  discard: 'Bỏ',
  discardConfirm: 'Bỏ hẳn',
  later: 'Để sau',
  next: 'Bản nháp tiếp',
  unreadable: (count) => `${count} bản ghi không đọc được và được giữ nguyên.`,
  restoredDraft: 'Đã khôi phục bản nháp · nó vẫn là bản nháp cho đến khi bạn tải về hoặc lưu trang',
  discarded: 'Đã bỏ bản nháp',
  draftHeading: 'Bản nháp',
  draftHelp:
    'Khi bạn sửa, trình duyệt giữ một bản nháp khoảng một giây sau mỗi thay đổi. Bản nháp còn sau khi tải lại hoặc khi trình duyệt bị lỗi, nhưng nó không phải là tệp: tệp trên đĩa chỉ thay đổi khi bạn lưu hoặc tải về. Bản nháp còn cho đến khi bạn bỏ nó hoặc thay đổi trùng lại với tệp.',
  storageMemory: 'Bản nháp và ảnh chụp chỉ nằm trong thẻ này và sẽ mất khi đóng thẻ.',
  storageUsage: (used, quota) =>
    `Đang dùng ${used} trên khoảng ${quota} trình duyệt cho phép ở đây.`,
  storagePersisted: 'Trình duyệt giữ bộ nhớ này trừ khi bạn xoá dữ liệu trang.',
  storageEvictable:
    'Trình duyệt có thể xoá bộ nhớ này khi thiếu dung lượng, nên hãy tải về bản sao của những gì quan trọng.',
  snapshotsHeading: 'Ảnh chụp',
  snapshotsHelp:
    'Ảnh chụp là một bản sao chỉ đọc, có tên, của trang kèm phương tiện của nó. Ảnh chụp không bao giờ bị tự động sửa hay xoá; khôi phục sẽ thêm một ảnh chụp mới chứ không ghi đè lịch sử.',
  snapshotName: 'Tên ảnh chụp',
  snapshotPlaceholder: 'VD: Trước khi cập nhật số liệu Q3',
  snapshotSave: 'Lưu ảnh chụp',
  snapshotSaved: (name) => `Đã lưu ảnh chụp “${name}” trong trình duyệt`,
  snapshotUnchanged: 'Không có gì thay đổi từ ảnh chụp gần nhất',
  snapshotInvalid: 'Hãy sửa lỗi đang được đánh dấu trước khi lưu ảnh chụp',
  snapshotRetry: 'Một thẻ khác vừa lưu ảnh chụp; ảnh chụp của bạn được lưu ngay sau đó',
  snapshotFailed: {
    quota: 'Chưa lưu được ảnh chụp: trình duyệt đã hết dung lượng',
    blocked: 'Chưa lưu được ảnh chụp: trình duyệt chặn bộ nhớ',
    error: 'Chưa lưu được ảnh chụp',
  },
  snapshotCorrupt: 'Không đọc được ảnh chụp này; nó được giữ nguyên',
  snapshotsEmpty: 'Chưa có ảnh chụp nào.',
  forked: (count) =>
    `Hai thẻ đã lưu ảnh chụp cùng lúc, nên lịch sử có ${count} nhánh. Không mất gì: ảnh chụp mới nhất của mỗi nhánh được đánh dấu. Hãy so sánh một nhánh với nhánh mới nhất, hoặc khôi phục nhánh nào cũng được.`,
  branch: 'Nhánh',
  branchLatest: 'Nhánh mới nhất',
  compareBranch: (name) => `So sánh “${name}” với nhánh mới nhất`,
  branchDiff: (from, to) => `Thay đổi từ “${from}” đến “${to}”`,
  fileEntry: 'Tệp trên đĩa',
  fileEntryHelp: 'Nội dung tệp đang có: khi mở, hoặc khi lưu gần nhất tại đây',
  by: { person: 'bạn', agent: 'một agent', system: 'trình soạn thảo' },
  restore: 'Khôi phục',
  restoreConfirm: (name) =>
    `Khôi phục “${name}”? Nội dung đang mở sẽ được lưu thành ảnh chụp trước, nên không mất gì.`,
  restoreYes: 'Khôi phục',
  cancel: 'Huỷ',
  keptName: (name) => `Nội dung trước khi khôi phục “${name}”`,
  restoredName: (name) => `Đã khôi phục “${name}”`,
  restored: (name) => `Đã khôi phục “${name}” · nội dung trước đó là một ảnh chụp`,
  diffHeading: (name) => `Thay đổi từ “${name}” đến nội dung đang mở`,
  diffSame: 'Không có khác biệt.',
  diffDocument: (keys) => `Cài đặt trang đã đổi: ${keys.join(', ')}`,
  kinds: { added: 'Thêm', removed: 'Xoá', changed: 'Sửa', moved: 'Chuyển' },
  draftEntry: 'Bản nháp',
  contentHash: 'Mã băm nội dung',
  imported: (count) => `Đã thêm ${count} ảnh chụp đi kèm tệp này vào lịch sử của trình duyệt`,
  importRejected: (count) => `${count} ảnh chụp trong tệp không xác minh được và không được thêm`,
};

export function historyStringsFor(lang) {
  return String(lang ?? '')
    .toLowerCase()
    .startsWith('vi')
    ? VI
    : EN;
}
