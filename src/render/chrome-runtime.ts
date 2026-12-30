/**
 * The words the emitted page script writes after load: announcements, button
 * labels that change, live counts. Each is swapped for the page's language by
 * an exact piece of the script, so an English page ships its script untouched.
 *
 * The prompt the feedback block copies stays in English: an agent reads it.
 */

/** The script as written, and the same statement in Vietnamese. */
const VI: readonly (readonly [string, string])[] = [
  // Theme, copy, download and search.
  [
    "announce('Theme set to ' + next);",
    "announce('Đã chuyển sang giao diện ' + (next === 'dark' ? 'tối' : 'sáng'));",
  ],
  ["scheme === 'dark' ? 'Light' : 'Dark'", "scheme === 'dark' ? 'Sáng' : 'Tối'"],
  ["announce('Copied to clipboard')", "announce('Đã sao chép')"],
  ["announce('Copy failed')", "announce('Không sao chép được')"],
  ["announce('Downloaded ' + safeName)", "announce('Đã tải xuống ' + safeName)"],
  [
    "announce(visible + ' of ' + total + ' items shown')",
    "announce('Đang hiện ' + visible + ' trên ' + total + ' mục')",
  ],
  // Data tables, filter bars, tabs and the image viewer.
  [
    "announce('Sorted by ' + (head.textContent || '').trim() + ', ' + direction)",
    "announce('Đã sắp xếp theo ' + (head.textContent || '').trim() + (direction === 'ascending' ? ', tăng dần' : ', giảm dần'))",
  ],
  ["var noun = total === 1 ? ' row' : ' rows';", "var noun = ' dòng';"],
  ["shown + ' of ' + total + noun;", "shown + ' trên ' + total + noun;"],
  [
    "announce(shown + ' of ' + total + noun + ' shown')",
    "announce('Đang hiện ' + shown + ' trên ' + total + noun)",
  ],
  [
    "getAttribute('data-ak-filter-noun') || 'items'",
    "getAttribute('data-ak-filter-noun') || 'mục'",
  ],
  [
    "shown + ' of ' + entries.length + ' ' + noun",
    "shown + ' trên ' + entries.length + ' ' + noun",
  ],
  [
    "announce('Tab ' + (index + 1) + ' of ' + tabs.length)",
    "announce('Thẻ ' + (index + 1) + ' trên ' + tabs.length)",
  ],
  [
    "announce('Image ' + (current + 1) + ' of ' + figures.length",
    "announce('Ảnh ' + (current + 1) + ' trên ' + figures.length",
  ],
  ["|| 'Image viewer'", "|| 'Trình xem ảnh'"],
  // Review comments and the feedback panel.
  [
    "editor.setAttribute('aria-label', 'Comment')",
    "editor.setAttribute('aria-label', 'Bình luận')",
  ],
  ["make('label', '', 'Comment')", "make('label', '', 'Bình luận')"],
  ["button('ak-review-save', 'Save'", "button('ak-review-save', 'Lưu'"],
  ["button('ak-review-cancel', 'Cancel'", "button('ak-review-cancel', 'Hủy'"],
  ["'Comment removed' : 'Comment saved'", "'Đã xóa bình luận' : 'Đã lưu bình luận'"],
  ["button('ak-review-float', 'Comment'", "button('ak-review-float', 'Bình luận'"],
  ["has ? 'Edit comment' : 'Comment'", "has ? 'Sửa bình luận' : 'Bình luận'"],
  ["has ? 'Edit comment on ' : 'Comment on '", "has ? 'Sửa bình luận về ' : 'Bình luận về '"],
  ["make('button', 'ak-review-add', 'Comment')", "make('button', 'ak-review-add', 'Bình luận')"],
  ["'Go to ' + comment.where", "'Đến ' + comment.where"],
  ["button('ak-feedback-edit', 'Edit'", "button('ak-feedback-edit', 'Sửa'"],
  ["button('ak-feedback-remove', 'Remove'", "button('ak-feedback-remove', 'Xóa'"],
  ["announce('Comment removed')", "announce('Đã xóa bình luận')"],
  [
    "count === 0 ? 'Select text to comment' : count + (count === 1 ? ' comment' : ' comments') + ' · Review'",
    "count === 0 ? 'Bôi đen chữ để bình luận' : count + ' bình luận · Xem lại'",
  ],
  ["clear.textContent = 'Click again to clear'", "clear.textContent = 'Bấm lần nữa để xóa'"],
  ["clear.textContent = 'Clear'", "clear.textContent = 'Xóa'"],
  ["announce('Feedback cleared')", "announce('Đã xóa phản hồi')"],
];

/** The statements a translation replaces, for the test that pins them. */
export const CHROME_RUNTIME_SOURCES: readonly string[] = VI.map(([source]) => source);

export function localizeChromeRuntime(code: string, lang: string | undefined): string {
  if (!/^vi(?:[-_]|$)/iu.test(lang ?? '')) return code;
  return VI.reduce((out, [source, text]) => out.replaceAll(source, () => text), code);
}
