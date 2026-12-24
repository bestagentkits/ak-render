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
  // Said instead when a service, not a file, keeps the document.
  remote: {
    draftSaved: (time) => `Draft kept in this browser at ${time} · not yet in AK Cloud`,
    recoverCurrent: (time) => `Saved in this browser ${time}. It is not yet in AK Cloud.`,
    recoverStale: (time) =>
      `Saved in this browser ${time}, on an older revision. Compare before you restore it.`,
    recoverChanges: (count) =>
      `${count} block${count === 1 ? ' differs' : 's differ'} from this document`,
    recoverSame: 'Only page settings differ from this document',
    saveDraftAsNew: 'Save as new',
    draftHelp:
      'While you edit, a draft is kept in this browser about a second after each change. It survives a reload or a crash, but it is not in AK Cloud: the document there changes only when you save. Drafts stay until you discard them or your changes match the document again.',
    storageFailed:
      'Browser storage stopped working, so this did not happen. Your open edits are still in this tab: save them or download a copy to keep them, then reload the page.',
    snapshotFailed: {
      quota:
        'Snapshot not saved: this browser is out of storage space. Your edits are still in this tab; save them or download a copy to keep them',
      blocked: 'Snapshot not saved: this browser blocks storage',
      error: 'Snapshot not saved',
    },
    fileEntry: 'Saved in AK Cloud',
    fileEntryHelp: 'What AK Cloud holds: as opened, or as last saved here',
    restoreNotKept:
      'Nothing was restored, because what is open now could not be kept first. It is still in this tab: save it or download a copy, then reload the page.',
    restoreRefused:
      'The draft was not restored, because what is open now could not be kept first. It is still in this tab: save it or download a copy, then reload the page.',
  },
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
  recoverOtherFolder: (time) =>
    `Saved in this browser ${time}, in another copy of this document. Compare before you restore it.`,
  recoverGone: (time, file) =>
    `Written in ${file}, which is no longer there, and saved in this browser ${time}. Nothing changes until you restore it.`,
  recoverMissing: (time) =>
    `Saved in this browser ${time}. The file is not there; nothing is written to it until you restore it and save.`,
  recoverTypedAs: (file) => `It was typed when the file was ${file}.`,
  recoverRetired: (time, file) =>
    `Written in ${file}, an exported copy that has since been replaced, and saved in this browser ${time}. Nothing was applied to any file.`,
  saveDraftAsNew: 'Save as a new file',
  downloadDraft: 'Download draft',
  draftSavedAsNew: (name) => `Draft saved as ${name}`,
  draftNotSavedAsNew: (why) => `The draft is still kept here. ${why}`,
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
  storageFailed:
    'Browser storage stopped working, so this did not happen. Your open edits are still in this tab: save or download the file to keep them, then reload the page.',
  snapshotFailed: {
    quota:
      'Snapshot not saved: this browser is out of storage space. Your edits are still in this tab; save or download the file to keep them',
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
  snapshotInTab: (name) =>
    `Snapshot “${name}” is kept only while this tab is open. To keep it, export an editable copy with history.`,
  importNotStored:
    'The history in this file was not copied into this browser. It is still in the file, so keep a copy of this file.',
  importUnreadable: 'The history in this file could not be read. Keep a copy of this file.',
  restoreNotKept:
    'Nothing was restored, because what is open now could not be kept first. It is still in this tab: save or download the file, then reload the page.',
  restoreRefused:
    'The draft was not restored, because what is open now could not be kept first. It is still in this tab: save or download the file, then reload the page.',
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
  // Media kept for drafts and snapshots.
  mediaHeading: 'Images and files',
  mediaNone: 'No images or files are kept for drafts or snapshots.',
  mediaUsage: (files, size) =>
    `Drafts and snapshots keep ${files} image${files === 1 ? '' : 's'} or file${files === 1 ? '' : 's'} here, ${size} in all.`,
  mediaUnused: (files, size) =>
    `${files} of them (${size}) ${files === 1 ? 'is' : 'are'} no longer used by any draft or snapshot.`,
  freeSpace: 'Free space',
  freeSpaceHelp:
    'Free space removes only images and files that no draft and no snapshot uses any more, in every document on this browser. Drafts, snapshots and the media they show are never removed. Unused media are also cleared when an editable page opens, at most once a day.',
  freeing: 'Freeing space…',
  freed: (files, size) =>
    `Removed ${files} unused image${files === 1 ? '' : 's'} or file${files === 1 ? '' : 's'}, ${size}. Every draft and snapshot keeps its media.`,
  freedNothing: 'Nothing to free: every stored image or file is used by a draft or snapshot.',
  freeFailed: (files, size) =>
    `Space was not fully freed: removed ${files} unused image${files === 1 ? '' : 's'} or file${files === 1 ? '' : 's'} (${size}) before it stopped. Nothing a draft or snapshot uses was removed; try again later.`,
  freeNoLock:
    'This browser cannot coordinate its tabs, so space is not freed here; that keeps work in other tabs safe.',
  imported: (count) =>
    `Added ${count} snapshot${count === 1 ? '' : 's'} this file carried to this browser's history`,
  importRejected: (count) =>
    `${count} snapshot${count === 1 ? '' : 's'} in this file did not verify and ${count === 1 ? 'was' : 'were'} not added`,
};

const VI = {
  history: 'Lịch sử',
  historyTip: 'Bản nháp, ảnh chụp và khôi phục',
  close: 'Đóng',
  remote: {
    draftSaved: (time) => `Đã giữ bản nháp trong trình duyệt lúc ${time} · chưa có trên AK Cloud`,
    recoverCurrent: (time) =>
      `Đã lưu trong trình duyệt ${time}. Nội dung này chưa có trên AK Cloud.`,
    recoverStale: (time) =>
      `Đã lưu trong trình duyệt ${time}, trên một bản sửa cũ hơn. Hãy so sánh trước khi khôi phục.`,
    recoverChanges: (count) => `${count} khối khác với tài liệu này`,
    recoverSame: 'Chỉ phần cài đặt trang khác với tài liệu này',
    saveDraftAsNew: 'Lưu thành bản mới',
    draftHelp:
      'Khi bạn sửa, trình duyệt giữ một bản nháp khoảng một giây sau mỗi thay đổi. Bản nháp còn sau khi tải lại hoặc khi trình duyệt bị lỗi, nhưng nó chưa ở trên AK Cloud: tài liệu trên đó chỉ thay đổi khi bạn lưu. Bản nháp còn cho đến khi bạn bỏ nó hoặc thay đổi trùng lại với tài liệu.',
    storageFailed:
      'Bộ nhớ của trình duyệt ngừng hoạt động nên thao tác này chưa thực hiện được. Thay đổi đang mở vẫn còn trong thẻ này: hãy lưu hoặc tải một bản sao về để giữ lại, rồi tải lại trang.',
    snapshotFailed: {
      quota:
        'Chưa lưu được ảnh chụp: trình duyệt đã hết dung lượng. Thay đổi vẫn còn trong thẻ này; hãy lưu hoặc tải một bản sao về để giữ lại',
      blocked: 'Chưa lưu được ảnh chụp: trình duyệt chặn bộ nhớ',
      error: 'Chưa lưu được ảnh chụp',
    },
    fileEntry: 'Bản trên AK Cloud',
    fileEntryHelp: 'Nội dung AK Cloud đang có: khi mở, hoặc khi lưu gần nhất tại đây',
    restoreNotKept:
      'Chưa khôi phục gì, vì không giữ lại được nội dung đang mở. Nội dung đó vẫn còn trong thẻ này: hãy lưu hoặc tải một bản sao về, rồi tải lại trang.',
    restoreRefused:
      'Chưa khôi phục bản nháp, vì không giữ lại được nội dung đang mở. Nội dung đó vẫn còn trong thẻ này: hãy lưu hoặc tải một bản sao về, rồi tải lại trang.',
  },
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
  recoverOtherFolder: (time) =>
    `Đã lưu trong trình duyệt ${time}, từ một bản sao khác của tài liệu này. Hãy so sánh trước khi khôi phục.`,
  recoverGone: (time, file) =>
    `Được viết trong ${file}, tệp này không còn nữa, và đã lưu trong trình duyệt ${time}. Chưa có gì thay đổi cho đến khi bạn khôi phục.`,
  recoverMissing: (time) =>
    `Đã lưu trong trình duyệt ${time}. Tệp không còn ở đó; không có gì được ghi vào tệp cho đến khi bạn khôi phục rồi lưu.`,
  recoverTypedAs: (file) => `Nội dung này được gõ khi tệp còn tên là ${file}.`,
  recoverRetired: (time, file) =>
    `Được viết trong ${file}, một bản xuất đã bị thay thế, và đã lưu trong trình duyệt ${time}. Chưa có gì được áp dụng vào tệp nào.`,
  saveDraftAsNew: 'Lưu thành tệp mới',
  downloadDraft: 'Tải bản nháp về',
  draftSavedAsNew: (name) => `Đã lưu bản nháp thành ${name}`,
  draftNotSavedAsNew: (why) => `Bản nháp vẫn được giữ ở đây. ${why}`,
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
  storageFailed:
    'Bộ nhớ của trình duyệt ngừng hoạt động nên thao tác này chưa thực hiện được. Thay đổi đang mở vẫn còn trong thẻ này: hãy lưu hoặc tải tệp về để giữ lại, rồi tải lại trang.',
  snapshotFailed: {
    quota:
      'Chưa lưu được ảnh chụp: trình duyệt đã hết dung lượng. Thay đổi vẫn còn trong thẻ này; hãy lưu hoặc tải tệp về để giữ lại',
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
  snapshotInTab: (name) =>
    `Ảnh chụp “${name}” chỉ được giữ khi thẻ này còn mở. Để giữ lại, hãy xuất bản có thể sửa kèm lịch sử.`,
  importNotStored:
    'Lịch sử trong tệp này chưa được chép vào trình duyệt. Lịch sử vẫn nằm trong tệp, nên hãy giữ một bản của tệp này.',
  importUnreadable: 'Không đọc được lịch sử trong tệp này. Hãy giữ một bản của tệp này.',
  restoreNotKept:
    'Chưa khôi phục gì, vì không giữ lại được nội dung đang mở. Nội dung đó vẫn còn trong thẻ này: hãy lưu hoặc tải tệp về, rồi tải lại trang.',
  restoreRefused:
    'Chưa khôi phục bản nháp, vì không giữ lại được nội dung đang mở. Nội dung đó vẫn còn trong thẻ này: hãy lưu hoặc tải tệp về, rồi tải lại trang.',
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
  mediaHeading: 'Ảnh và tệp',
  mediaNone: 'Không có ảnh hay tệp nào được giữ cho bản nháp hoặc ảnh chụp.',
  mediaUsage: (files, size) =>
    `Bản nháp và ảnh chụp đang giữ ${files} ảnh hoặc tệp ở đây, tổng cộng ${size}.`,
  mediaUnused: (files, size) =>
    `Trong đó ${files} mục (${size}) không còn bản nháp hay ảnh chụp nào dùng.`,
  freeSpace: 'Giải phóng dung lượng',
  freeSpaceHelp:
    'Giải phóng dung lượng chỉ xoá ảnh và tệp không còn bản nháp hay ảnh chụp nào dùng, trong mọi tài liệu trên trình duyệt này. Bản nháp, ảnh chụp và phương tiện chúng hiển thị không bao giờ bị xoá. Phương tiện không dùng cũng được dọn khi một trang có thể sửa được mở, tối đa một lần mỗi ngày.',
  freeing: 'Đang giải phóng dung lượng…',
  freed: (files, size) =>
    `Đã xoá ${files} ảnh hoặc tệp không dùng, ${size}. Mọi bản nháp và ảnh chụp vẫn giữ phương tiện của chúng.`,
  freedNothing: 'Không có gì để dọn: mọi ảnh hay tệp đang lưu đều có bản nháp hoặc ảnh chụp dùng.',
  freeFailed: (files, size) =>
    `Chưa dọn hết (đã xoá ${files} mục không dùng, ${size}). Không có gì mà bản nháp hay ảnh chụp đang dùng bị xoá; hãy thử lại sau.`,
  freeNoLock:
    'Trình duyệt này không phối hợp được các thẻ, nên không dọn dung lượng ở đây để giữ an toàn cho công việc ở các thẻ khác.',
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
