/**
 * Interface text of the in-page editor, in the page's own language. English
 * is the default; a page whose `lang` starts with `vi` gets Vietnamese.
 */

const mb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

const EN = {
  toolbar: 'Document editor',
  modes: 'Mode',
  more: 'More',
  reviewChanged: 'Changed',
  reviewNew: 'New',
  // The words the compiler writes above a callout (`render/chrome-strings.ts`).
  tones: { info: 'Note', success: 'Done', warning: 'Warning', danger: 'Danger' },
  read: 'Read',
  readTip: 'Read the page as people will see it',
  edit: 'Edit',
  editTip: 'Edit text and blocks in place',
  review: 'Review',
  reviewTip: 'See which blocks changed, without editing',
  bold: 'Bold',
  italic: 'Italic',
  code: 'Code',
  link: 'Link',
  linkPrompt: 'Link address',
  linkApply: 'Apply',
  linkRemove: 'Remove link',
  linkInvalid: 'Use an http, https or mailto address, or a relative path',
  undo: 'Undo',
  redo: 'Redo',
  insert: 'Insert',
  insertTip: 'Insert a block, or type / in an empty line',
  moveUp: 'Move up',
  moveDown: 'Move down',
  dragHandle: (name) => `Drag to move: ${name}`,
  duplicate: 'Duplicate',
  remove: 'Delete block',
  download: 'Download copy',
  downloadTip: 'Download the updated page source (JSON) to keep or share',
  statusClean: 'No changes',
  restoring: 'Restoring… editing pauses until it is done',
  targetMoved: (name) =>
    `Nothing changed: the selection was no longer in “${name}”. It is selected again, so press once more.`,
  targetGone: 'Nothing changed: that block is no longer there.',
  statusDirty: 'Unsaved changes, kept in this tab only',
  statusInvalid: 'Needs a fix',
  statusChanged: (count) => `${count} block${count === 1 ? '' : 's'} changed`,
  lockedCopy: 'This block cannot be duplicated in the editor yet',
  pastedBlockLost:
    'The pasted block cannot be saved, because the document no longer holds the block it was copied from. Delete the pasted block.',
  locked: 'Not editable here yet',
  placeholder: 'Type / to insert a block',
  headingHint: 'Heading',
  titleHint: 'Title (optional)',
  textHint: 'Write the note',
  menuLabel: 'Insert block',
  language: 'Language',
  required: (what) => `${what} is empty`,
  inspect: 'Edit',
  inspectorKicker: 'Block settings',
  closeInspector: 'Close settings',
  replaceFile: 'Replace file',
  noControls: 'This block has no settings to change here.',
  keptAsWritten: 'Kept as written (bound to data or set in the source)',
  embeddedFile: 'Embedded file. Use Replace file to change it.',
  fieldRequired: 'Required',
  defaultOption: 'Default',
  numberRange: (low, high) =>
    low === undefined && high === undefined
      ? 'Enter a number'
      : `Enter a number from ${low ?? '…'} to ${high ?? '…'}`,
  numbersHelp: 'Numbers separated by commas',
  numbersInvalid: 'Use numbers separated by commas',
  linesHelp: 'One per line',
  tooMany: (max) => `At most ${max}`,
  addRow: 'Add item',
  removeRow: (index) => `Remove item ${index}`,
  previewNote: 'Preview. The finished block appears when the page is compiled.',
  missingFile: 'File not found in this page',
  missingAsset: (what) => `${what}: its file is missing; replace it`,
  fromFile: 'From file',
  fileAdded: (name) => `Added ${name}, embedded in the page`,
  fileReading: 'Reading the file…',
  removeReferenced: (ids) =>
    `Cannot delete: a control on the page targets ${ids.map((id) => `"${id}"`).join(', ')}. Remove that control first`,
  brokenTarget: (target) =>
    `a control targets "${target}", which is gone; undo or remove the control`,
  assetProblem: (problem) => {
    switch (problem.code) {
      case 'wrong-kind':
        return `That is a ${problem.type} file; choose ${problem.kinds.join(' or ')}`;
      case 'unsupported-type':
        return `${problem.type} files cannot be embedded; use a common image, audio, video, PDF, text or Office file`;
      case 'signature-mismatch':
        return `The file content is not ${problem.type}; export it again in that format`;
      case 'too-large':
        return `The file is ${mb(problem.bytes)}; one file can be at most ${mb(problem.limit)}`;
      case 'total-too-large':
        return `Files would total ${mb(problem.bytes)}; a page can embed at most ${mb(problem.limit)}`;
      case 'too-many':
        return `A page embeds at most ${problem.limit} files`;
      default:
        return 'The file cannot be embedded';
    }
  },
  groups: { text: 'Text', data: 'Data', media: 'Media', structure: 'Structure', advanced: 'More' },
  types: {
    kpi: 'KPI row',
    stats: 'Stats',
    chart: 'Chart',
    timeline: 'Timeline',
    steps: 'Steps',
    progress: 'Progress bar',
    'key-value': 'Key-value list',
    alert: 'Alert',
    badge: 'Badge',
    link: 'Link',
    image: 'Image',
    video: 'Video',
    audio: 'Audio',
    attachment: 'File attachment',
  },
  fields: {
    title: 'Title',
    items: 'Items',
    label: 'Label',
    value: 'Value',
    delta: 'Change',
    trend: 'Trend',
    good: 'Better when',
    series: 'Series',
    values: 'Values',
    caption: 'Caption',
    kind: 'Chart type',
    description: 'Description',
    labels: 'Labels',
    when: 'When',
    text: 'Text',
    key: 'Key',
    tone: 'Tone',
    max: 'Maximum',
    alt: 'Alt text',
    width: 'Width (px)',
    height: 'Height (px)',
    fallback: 'Text alternative',
    linkText: 'Link text',
    url: 'Link',
    href: 'Address',
  },
  glyphs: {
    paragraph: '¶',
    heading2: 'H2',
    heading3: 'H3',
    list: '•',
    checklist: '✓',
    quote: '“',
    callout: '!',
    divider: '—',
    code: '{}',
    table: '▦',
    section: '§',
    kpi: '↗',
    stats: '#',
    chart: '▮',
    timeline: '⋯',
    steps: '1.',
    progress: '%',
    'key-value': '≡',
    alert: 'i',
    image: '▣',
    video: '▶',
    audio: '♪',
    attachment: '⎘',
  },
  blocks: {
    paragraph: 'Paragraph',
    heading2: 'Heading',
    heading3: 'Subheading',
    list: 'Bulleted list',
    checklist: 'Checklist',
    quote: 'Quote',
    callout: 'Callout',
    divider: 'Divider',
    code: 'Code block',
    table: 'Table',
    section: 'Section',
  },
  kinds: {
    hero: 'Title',
    heading: 'Heading',
    paragraph: 'Paragraph',
    quote: 'Quote',
    callout: 'Callout',
    list: 'List',
    checklist: 'Checklist',
    code: 'Code',
    table: 'Table',
    section: 'Section',
  },
};

const VI = {
  toolbar: 'Trình soạn thảo tài liệu',
  modes: 'Chế độ',
  more: 'Thêm',
  reviewChanged: 'Đã đổi',
  reviewNew: 'Mới',
  tones: { info: 'Ghi chú', success: 'Hoàn thành', warning: 'Cảnh báo', danger: 'Nguy hiểm' },
  read: 'Đọc',
  readTip: 'Xem trang như người đọc sẽ thấy',
  edit: 'Sửa',
  editTip: 'Sửa chữ và khối ngay trên trang',
  review: 'Duyệt',
  reviewTip: 'Xem khối nào đã đổi, không sửa',
  bold: 'In đậm',
  italic: 'In nghiêng',
  code: 'Mã',
  link: 'Liên kết',
  linkPrompt: 'Địa chỉ liên kết',
  linkApply: 'Áp dụng',
  linkRemove: 'Bỏ liên kết',
  linkInvalid: 'Dùng địa chỉ http, https, mailto hoặc đường dẫn tương đối',
  undo: 'Hoàn tác',
  redo: 'Làm lại',
  insert: 'Chèn',
  insertTip: 'Chèn khối, hoặc gõ / ở dòng trống',
  moveUp: 'Lên trên',
  moveDown: 'Xuống dưới',
  dragHandle: (name) => `Kéo để di chuyển: ${name}`,
  duplicate: 'Nhân bản',
  remove: 'Xoá khối',
  download: 'Tải bản cập nhật',
  downloadTip: 'Tải mã nguồn trang đã cập nhật (JSON) để lưu hoặc chia sẻ',
  statusClean: 'Chưa có thay đổi',
  restoring: 'Đang khôi phục… tạm ngừng chỉnh sửa cho đến khi xong',
  targetMoved: (name) =>
    `Chưa thay đổi gì: vùng chọn không còn ở “${name}”. Khối đó đã được chọn lại, hãy nhấn thêm lần nữa.`,
  targetGone: 'Chưa thay đổi gì: khối đó không còn nữa.',
  statusDirty: 'Có thay đổi chưa lưu, chỉ giữ trong tab này',
  statusInvalid: 'Cần sửa',
  statusChanged: (count) => `${count} khối đã đổi`,
  lockedCopy: 'Chưa nhân bản được khối này trong trình soạn thảo',
  pastedBlockLost:
    'Không lưu được khối vừa dán, vì tài liệu không còn khối đã được sao chép. Hãy xoá khối vừa dán.',
  locked: 'Chưa sửa được ở đây',
  placeholder: 'Gõ / để chèn khối',
  headingHint: 'Tiêu đề',
  titleHint: 'Tiêu đề (không bắt buộc)',
  textHint: 'Viết nội dung ghi chú',
  menuLabel: 'Chèn khối',
  language: 'Ngôn ngữ',
  required: (what) => `${what} đang trống`,
  inspect: 'Sửa',
  inspectorKicker: 'Cài đặt khối',
  closeInspector: 'Đóng cài đặt',
  replaceFile: 'Thay tệp',
  noControls: 'Khối này không có cài đặt nào để đổi ở đây.',
  keptAsWritten: 'Giữ nguyên như đã viết (gắn với dữ liệu hoặc đặt trong mã nguồn)',
  embeddedFile: 'Tệp nhúng. Dùng Thay tệp để đổi.',
  fieldRequired: 'Bắt buộc',
  defaultOption: 'Mặc định',
  numberRange: (low, high) =>
    low === undefined && high === undefined
      ? 'Nhập một số'
      : `Nhập số từ ${low ?? '…'} đến ${high ?? '…'}`,
  numbersHelp: 'Các số, cách nhau bằng dấu phẩy',
  numbersInvalid: 'Dùng các số cách nhau bằng dấu phẩy',
  linesHelp: 'Mỗi dòng một mục',
  tooMany: (max) => `Tối đa ${max}`,
  addRow: 'Thêm mục',
  removeRow: (index) => `Xoá mục ${index}`,
  previewNote: 'Bản xem trước. Khối hoàn chỉnh hiện khi trang được biên dịch.',
  missingFile: 'Không tìm thấy tệp trong trang này',
  missingAsset: (what) => `${what}: thiếu tệp; hãy thay tệp`,
  fromFile: 'Từ tệp',
  fileAdded: (name) => `Đã thêm ${name}, nhúng vào trang`,
  fileReading: 'Đang đọc tệp…',
  removeReferenced: (ids) =>
    `Không xoá được: một nút điều khiển trên trang trỏ tới ${ids.map((id) => `"${id}"`).join(', ')}. Hãy xoá nút đó trước`,
  brokenTarget: (target) =>
    `một nút điều khiển trỏ tới "${target}", khối này không còn; hãy hoàn tác hoặc xoá nút đó`,
  assetProblem: (problem) => {
    switch (problem.code) {
      case 'wrong-kind':
        return `Đây là tệp ${problem.type}; hãy chọn tệp ${problem.kinds.join(' hoặc ')}`;
      case 'unsupported-type':
        return `Không nhúng được tệp ${problem.type}; dùng ảnh, âm thanh, video, PDF, văn bản hoặc tệp Office thông dụng`;
      case 'signature-mismatch':
        return `Nội dung tệp không phải ${problem.type}; hãy xuất lại đúng định dạng`;
      case 'too-large':
        return `Tệp nặng ${mb(problem.bytes)}; mỗi tệp tối đa ${mb(problem.limit)}`;
      case 'total-too-large':
        return `Tổng các tệp sẽ là ${mb(problem.bytes)}; mỗi trang nhúng tối đa ${mb(problem.limit)}`;
      case 'too-many':
        return `Mỗi trang nhúng tối đa ${problem.limit} tệp`;
      default:
        return 'Không nhúng được tệp này';
    }
  },
  groups: {
    text: 'Văn bản',
    data: 'Dữ liệu',
    media: 'Đa phương tiện',
    structure: 'Bố cục',
    advanced: 'Khác',
  },
  types: {
    kpi: 'Hàng KPI',
    stats: 'Số liệu',
    chart: 'Biểu đồ',
    timeline: 'Dòng thời gian',
    steps: 'Các bước',
    progress: 'Thanh tiến độ',
    'key-value': 'Danh sách khoá–giá trị',
    alert: 'Thông báo',
    badge: 'Nhãn',
    link: 'Liên kết',
    image: 'Hình ảnh',
    video: 'Video',
    audio: 'Âm thanh',
    attachment: 'Tệp đính kèm',
  },
  fields: {
    title: 'Tiêu đề',
    items: 'Các mục',
    label: 'Nhãn',
    value: 'Giá trị',
    delta: 'Thay đổi',
    trend: 'Xu hướng',
    good: 'Tốt khi',
    series: 'Chuỗi dữ liệu',
    values: 'Giá trị',
    caption: 'Chú thích',
    kind: 'Loại biểu đồ',
    description: 'Mô tả',
    labels: 'Nhãn',
    when: 'Thời điểm',
    text: 'Nội dung',
    key: 'Khoá',
    tone: 'Sắc thái',
    max: 'Tối đa',
    alt: 'Văn bản thay thế',
    width: 'Rộng (px)',
    height: 'Cao (px)',
    fallback: 'Nội dung thay thế',
    linkText: 'Chữ liên kết',
    url: 'Liên kết',
    href: 'Địa chỉ',
  },
  glyphs: null,
  blocks: {
    paragraph: 'Đoạn văn',
    heading2: 'Tiêu đề',
    heading3: 'Tiêu đề phụ',
    list: 'Danh sách',
    checklist: 'Danh sách kiểm',
    quote: 'Trích dẫn',
    callout: 'Ghi chú nổi bật',
    divider: 'Đường kẻ',
    code: 'Khối mã',
    table: 'Bảng',
    section: 'Phần',
  },
  kinds: {
    hero: 'Tiêu đề trang',
    heading: 'Tiêu đề',
    paragraph: 'Đoạn văn',
    quote: 'Trích dẫn',
    callout: 'Ghi chú nổi bật',
    list: 'Danh sách',
    checklist: 'Danh sách kiểm',
    code: 'Khối mã',
    table: 'Bảng',
    section: 'Phần',
  },
};

VI.glyphs = EN.glyphs;

export function stringsFor(lang) {
  return /^vi(?![a-z])/iu.test(lang ?? '') ? VI : EN;
}
