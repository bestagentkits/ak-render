/**
 * Interface text of Save, Save As and the two exports, in the page's
 * language (English by default, Vietnamese for `vi`).
 */

const EN = {
  save: 'Save',
  saveTip: 'Write the changes to this file; the first time, confirm which file',
  more: 'More options',
  moreTip: 'Save as a new document, export editable or published copies',
  menu: 'Save and export',
  // Said instead when a service, not a file, keeps the document.
  remote: {
    saveTip: 'Save the changes to AK Cloud',
    exportEditableHelp: 'One offline page with the content, its media and the editor',
    historyWarning:
      'History can hold text and media you later deleted or never meant to publish. Anyone who gets this copy can read every snapshot.',
    notSaved: 'Not saved to AK Cloud',
  },
  saveAs: 'Save as a new document',
  saveAsButton: 'Save as…',
  saveAsHelp: 'An independent copy with its own drafts and history',
  exportEditable: 'Export editable copy',
  exportEditableHelp: 'One offline file with the content, its media and the editor',
  exportPublished: 'Export published page',
  exportPublishedHelp: 'A clean reading copy: no editor, no drafts, no history',
  historyUnavailable: 'History cannot be read in this browser right now, so it cannot be included',
  includeHistory: (count) => `Include history (${count} snapshot${count === 1 ? '' : 's'})`,
  historyWarning:
    'History can hold text and media you later deleted or never meant to publish. Anyone who gets this file can read every snapshot.',
  exportButton: 'Download',
  close: 'Close',
  saving: 'Saving…',
  busy: 'Still finishing the last save or export; try again in a moment',
  saved: (name) => `Saved to ${name}`,
  savedAs: (name) =>
    `Saved a new document as ${name}. This tab still edits the original; open ${name} to edit the copy.`,
  cancelled: 'Save cancelled; nothing was written',
  downloaded: (name) =>
    `This browser cannot write files directly, so ${name} was downloaded to your downloads folder. Replace the original with it to keep these changes.`,
  denied: (name) =>
    `No permission to write the file, so ${name} was downloaded to your downloads folder instead.`,
  writeFailed: (name) =>
    `The file could not be written, so ${name} was downloaded to your downloads folder instead.`,
  changed: (name) =>
    `${name} changed on disk since it was opened or last saved here, or it is a different file. Overwrite it?`,
  changedRemote: (name) =>
    `A newer revision of ${name} was saved in AK Cloud while you edited. Save yours over it? Theirs stays in History.`,
  overwrite: 'Overwrite',
  saveAsInstead: 'Save as new',
  cancel: 'Cancel',
  exportedEditable: (name) => `Downloaded ${name} to your downloads folder`,
  exportedEditableHistory: (name, count) =>
    `Downloaded ${name} with ${count} snapshot${count === 1 ? '' : 's'} of history to your downloads folder`,
  exportedPublished: (name) =>
    `Downloaded ${name} to your downloads folder: current content only, nothing uploaded`,
  invalid: 'Fix the highlighted problem first; nothing was written',
  failed: (reason) => `Could not build the page: ${reason}`,
  refused: (reason) => `Not saved: ${reason}`,
  notSaved: 'The file was not saved',
  noCompiler:
    'This copy cannot rebuild itself (it was compiled without its compiler). Use Download copy for the page source.',
};

const VI = {
  save: 'Lưu',
  saveTip: 'Ghi thay đổi vào tệp này; lần đầu hãy xác nhận tệp',
  more: 'Tùy chọn khác',
  moreTip: 'Lưu thành tài liệu mới, xuất bản có thể sửa hoặc trang công bố',
  menu: 'Lưu và xuất',
  remote: {
    saveTip: 'Lưu thay đổi lên AK Cloud',
    exportEditableHelp: 'Một trang offline gồm nội dung, phương tiện và trình soạn thảo',
    historyWarning:
      'Lịch sử có thể chứa văn bản và phương tiện bạn đã xoá hoặc không định công bố. Ai nhận được bản này cũng đọc được mọi ảnh chụp.',
    notSaved: 'Chưa lưu lên AK Cloud',
  },
  saveAs: 'Lưu thành tài liệu mới',
  saveAsButton: 'Lưu bản mới',
  saveAsHelp: 'Một bản độc lập với bản nháp và lịch sử riêng',
  exportEditable: 'Xuất bản có thể sửa',
  exportEditableHelp: 'Một tệp offline gồm nội dung, phương tiện và trình soạn thảo',
  exportPublished: 'Xuất trang công bố',
  exportPublishedHelp: 'Bản đọc sạch: không trình soạn thảo, không bản nháp, không lịch sử',
  historyUnavailable: 'Hiện không đọc được lịch sử trong trình duyệt nên không thể kèm theo',
  includeHistory: (count) => `Kèm lịch sử (${count} ảnh chụp)`,
  historyWarning:
    'Lịch sử có thể chứa văn bản và phương tiện bạn đã xoá hoặc không định công bố. Ai nhận được tệp này cũng đọc được mọi ảnh chụp.',
  exportButton: 'Tải về',
  close: 'Đóng',
  saving: 'Đang lưu…',
  busy: 'Vẫn đang hoàn tất lần lưu hoặc xuất trước; hãy thử lại sau giây lát',
  saved: (name) => `Đã lưu vào ${name}`,
  savedAs: (name) =>
    `Đã lưu thành tài liệu mới ${name}. Thẻ này vẫn sửa bản gốc; hãy mở ${name} để sửa bản sao.`,
  cancelled: 'Đã huỷ lưu; không có gì được ghi',
  downloaded: (name) =>
    `Trình duyệt này không ghi tệp trực tiếp được, nên ${name} đã được tải về thư mục tải xuống. Hãy thay tệp gốc bằng nó để giữ thay đổi.`,
  denied: (name) =>
    `Không có quyền ghi tệp, nên ${name} đã được tải về thư mục tải xuống thay thế.`,
  writeFailed: (name) =>
    `Không ghi được tệp, nên ${name} đã được tải về thư mục tải xuống thay thế.`,
  changed: (name) =>
    `${name} đã thay đổi trên đĩa kể từ khi mở hoặc lưu gần nhất ở đây, hoặc đó là một tệp khác. Ghi đè?`,
  changedRemote: (name) =>
    `Đã có bản sửa mới hơn của ${name} trên AK Cloud trong khi bạn sửa. Lưu đè phần của bạn? Bản của người kia vẫn còn trong Lịch sử.`,
  overwrite: 'Ghi đè',
  saveAsInstead: 'Lưu thành bản mới',
  cancel: 'Huỷ',
  exportedEditable: (name) => `Đã tải ${name} về thư mục tải xuống`,
  exportedEditableHistory: (name, count) =>
    `Đã tải ${name} kèm ${count} ảnh chụp lịch sử về thư mục tải xuống`,
  exportedPublished: (name) =>
    `Đã tải ${name} về thư mục tải xuống: chỉ nội dung hiện tại, không tải lên đâu cả`,
  invalid: 'Hãy sửa lỗi đang được đánh dấu trước; không có gì được ghi',
  failed: (reason) => `Không dựng được trang: ${reason}`,
  refused: (reason) => `Chưa lưu được: ${reason}`,
  notSaved: 'Tệp chưa được lưu',
  noCompiler:
    'Bản này không tự dựng lại được (được biên dịch không kèm trình biên dịch). Hãy dùng Tải bản sao để lấy mã nguồn trang.',
};

export function saveStringsFor(lang) {
  return String(lang ?? '')
    .toLowerCase()
    .startsWith('vi')
    ? VI
    : EN;
}
