/**
 * The words the emitted scripts write after load, on a page, in a deck, on the
 * presenter view and on a paired phone: announcements, button labels that
 * change, live counts. Each is swapped for the page's language by an exact
 * piece of the script, so an English page ships its script untouched.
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
  [
    "'lines ' + first + '-' + last : 'line ' + first",
    "'dòng ' + first + '-' + last : 'dòng ' + first",
  ],
  // Diagram reader controls.
  [
    "line(after.length + ' outgoing, ' + before.length + ' incoming')",
    "line(after.length + ' liên kết đi, ' + before.length + ' liên kết đến')",
  ],
  ["line('Relationships')", "line('Liên kết')"],
  ["arm.textContent = 'Trace a route from here';", "arm.textContent = 'Truy đường đi từ đây';"],
  [
    "say('Select the destination node to trace a route from ' + label(id) + '.');",
    "say('Chọn nút đích để truy đường đi từ ' + label(id) + '.');",
  ],
  [
    "downstream.textContent = 'Show everything downstream';",
    "downstream.textContent = 'Hiện mọi nút phía sau';",
  ],
  [
    "say(label(id) + ' selected' + (has('trace') ? '. Choose Trace a route, or Shift+select another node.' : '.'));",
    "say('Đã chọn ' + label(id) + (has('trace') ? '. Chọn Truy đường đi, hoặc giữ Shift và chọn nút khác.' : '.'));",
  ],
  [
    "show([heading('Downstream of ' + label(id)), line(count + ' node' + (count === 1 ? '' : 's') + ' reachable along the arrows.')]);",
    "show([heading('Phía sau ' + label(id)), line('Đi theo mũi tên đến được ' + count + ' nút.')]);",
  ],
  [
    "say(count + ' nodes reachable from ' + label(id));",
    "say(count + ' nút đến được từ ' + label(id));",
  ],
  [
    "say('No directed route from ' + label(from) + ' to ' + label(to) + '.');",
    "say('Không có đường đi theo mũi tên từ ' + label(from) + ' đến ' + label(to) + '.');",
  ],
  [
    "show([heading('No route'), line('Nothing leads from ' + label(from) + ' to ' + label(to) + ' along the arrows.')]);",
    "show([heading('Không có đường đi'), line('Không có mũi tên nào dẫn từ ' + label(from) + ' đến ' + label(to) + '.')]);",
  ],
  [
    "heading('Route, ' + path.length + ' step' + (path.length === 1 ? '' : 's'))",
    "heading('Đường đi, ' + path.length + ' bước')",
  ],
  [
    "say('Route from ' + label(from) + ' to ' + label(to) + ': ' + path.length + ' steps.');",
    "say('Đường đi từ ' + label(from) + ' đến ' + label(to) + ': ' + path.length + ' bước.');",
  ],
  [
    "say('Relationship from ' + label(from) + ' to ' + label(to) + '.');",
    "say('Liên kết từ ' + label(from) + ' đến ' + label(to) + '.');",
  ],
  [
    "label(id) + ', ' + out[id].length + ' outgoing, ' + inc[id].length + ' incoming'",
    "label(id) + ', ' + out[id].length + ' liên kết đi, ' + inc[id].length + ' liên kết đến'",
  ],
  [
    "say(hits.length + ' match' + (hits.length === 1 ? '' : 'es') + (hits.length ? '. Press Enter to select the first.' : '.'));",
    "say(hits.length + ' kết quả' + (hits.length ? '. Nhấn Enter để chọn kết quả đầu tiên.' : '.'));",
  ],
  [
    "say('Zoom ' + Math.round(scale * 100) + '%');",
    "say('Thu phóng ' + Math.round(scale * 100) + '%');",
  ],
  // Diagram motion.
  ["entry.paused ? 'Play flow' : 'Pause flow'", "entry.paused ? 'Phát luồng' : 'Tạm dừng luồng'"],
  [
    "timer ? 'Pause' : at >= edges.length - 1 ? 'Replay' : 'Play sequence'",
    "timer ? 'Tạm dừng' : at >= edges.length - 1 ? 'Phát lại' : 'Phát trình tự'",
  ],
  [
    "'Step ' + (index + 1) + ' of ' + edges.length + ': '",
    "'Bước ' + (index + 1) + ' trên ' + edges.length + ': '",
  ],
  // Media that arrives after the page: its states and why one is missing.
  [
    '{"generating":"Generating","uploading":"Uploading","probing":"Checking the file","transcoding":"Transcoding","thumbnailing":"Making the poster"}',
    '{"generating":"Đang tạo","uploading":"Đang tải lên","probing":"Đang kiểm tra tệp","transcoding":"Đang chuyển mã","thumbnailing":"Đang tạo ảnh bìa"}',
  ],
  [
    `{"timeout":"the job timed out","unavailable":"the file is unavailable","unsupported":"the format is not supported","too-large":"the file is too large","policy":"the page's network policy does not allow it","cancelled":"the job was cancelled","error":"the job failed"}`,
    '{"timeout":"tác vụ quá thời gian","unavailable":"không có tệp","unsupported":"định dạng không được hỗ trợ","too-large":"tệp quá lớn","policy":"chính sách mạng của trang không cho phép","cancelled":"tác vụ đã bị hủy","error":"tác vụ thất bại"}',
  ],
  ["return alt ? alt : 'Decorative image';", "return alt ? alt : 'Ảnh trang trí';"],
  [
    "return text || (kind === 'video' ? 'Video' : 'Audio');",
    "return text || (kind === 'video' ? 'Video' : 'Âm thanh');",
  ],
  [
    "var noun = kind === 'image' ? 'image' : kind === 'video' ? 'video' : 'audio';",
    "var noun = kind === 'image' ? 'ảnh' : kind === 'video' ? 'video' : 'âm thanh';",
  ],
  ["return 'Waiting for this ' + noun;", "return 'Đang chờ ' + noun + ' này';"],
  ["|| 'Processing';", "|| 'Đang xử lý';"],
  [
    "return 'Not available' + (reason ? ': ' + reason : '');",
    "return 'Không khả dụng' + (reason ? ': ' + reason : '');",
  ],
  [
    `return 'Blocked: ' + (reason || "the page's policy does not allow it");`,
    "return 'Đã chặn: ' + (reason || 'chính sách của trang không cho phép');",
  ],
  ["return 'This ' + noun + ' could not be loaded';", "return 'Không tải được ' + noun + ' này';"],
  ["retry.textContent = 'Try again';", "retry.textContent = 'Thử lại';"],
  // The deck player.
  [
    "'Slide ' + (index + 1) + ' of ' + slides.length + '. Jump to a slide'",
    "'Trang ' + (index + 1) + ' trên ' + slides.length + '. Chuyển đến trang'",
  ],
  [
    "note += '. Step ' + step + ' of ' + stepsOf(index);",
    "note += '. Bước ' + step + ' trên ' + stepsOf(index);",
  ],
  ["button.textContent = action || 'Dismiss';", "button.textContent = action || 'Đóng';"],
  [
    "say('Fullscreen is not available here. Controls are tucked away; press F11 for full screen.');",
    "say('Không mở được toàn màn hình ở đây. Thanh điều khiển đã được ẩn; nhấn F11 để xem toàn màn hình.');",
  ],
  [
    "say('Resumed at slide ' + (index + 1), 'Start over',",
    "say('Tiếp tục từ trang ' + (index + 1), 'Bắt đầu lại',",
  ],
  // The presenter view.
  [
    "out.push('This slide is ' + clock(used - slide.duration) + ' over its time');",
    "out.push('Trang này đã quá giờ ' + clock(used - slide.duration));",
  ],
  [
    "out.push('Over time by ' + clock(total - goal));",
    "out.push('Đã quá giờ ' + clock(total - goal));",
  ],
  ["out.push(clock(goal - total) + ' left');", "out.push('Còn ' + clock(goal - total));"],
  [
    "out.push('Behind the plan by ' + clock(total - due));",
    "out.push('Chậm so với kế hoạch ' + clock(total - due));",
  ],
  ["var cue = 'End of the deck';", "var cue = 'Hết bài trình chiếu';"],
  [
    "cue = 'Reveal ' + next.step + ' of ' + slides[at].steps",
    "cue = 'Hiện bước ' + next.step + ' trên ' + slides[at].steps",
  ],
  ["cue = 'Slide ' + (next.at + 1)", "cue = 'Trang ' + (next.at + 1)"],
  ["text = text || 'No notes for this slide.';", "text = text || 'Trang này không có ghi chú.';"],
  [
    "lost = 'The browser blocked the audience window';",
    "lost = 'Trình duyệt đã chặn cửa sổ khán giả';",
  ],
  [
    "'Allow pop-ups for this file and press W again, or press S to show the slides on this screen.'",
    "'Hãy cho phép cửa sổ bật lên với tệp này rồi nhấn W lần nữa, hoặc nhấn S để chiếu trên màn hình này.'",
  ],
  ["'Opening the audience window\\u2026'", "'Đang mở cửa sổ khán giả\\u2026'"],
  ["lost = 'The audience window was closed';", "lost = 'Cửa sổ khán giả đã đóng';"],
  [
    "'Your place is kept. Press W to open the audience window again.'",
    "'Vị trí trình bày vẫn được giữ. Nhấn W để mở lại cửa sổ khán giả.'",
  ],
  [
    "'Audience window connected. Move it to the projector and press F in it for fullscreen.'",
    "'Đã kết nối cửa sổ khán giả. Kéo cửa sổ đó sang máy chiếu rồi nhấn F trong đó để xem toàn màn hình.'",
  ],
  [
    "'The audience window cannot open a file: ' + message.href + '. Open it from its folder.'",
    "'Cửa sổ khán giả không mở được tệp: ' + message.href + '. Hãy mở tệp từ thư mục chứa nó.'",
  ],
  [
    "running ? 'Pause' : totalUs ? 'Resume' : 'Start';",
    "running ? 'Tạm dừng' : totalUs ? 'Tiếp tục' : 'Bắt đầu';",
  ],
  ["'Timing brought back.'", "'Đã khôi phục thời gian.'"],
  [
    "cleared ? 'Timing cleared. Press R again to bring it back.' : 'Timing cleared.'",
    "cleared ? 'Đã xóa thời gian. Nhấn R lần nữa để khôi phục.' : 'Đã xóa thời gian.'",
  ],
  [
    "firstChild.textContent = totalUs ? 'Resume' : 'Start';",
    "firstChild.textContent = totalUs ? 'Tiếp tục' : 'Bắt đầu';",
  ],
  ["'Timing file downloaded.'", "'Đã tải xuống tệp thời gian.'"],
  // Reads the deck's own slide names, which the compiler wrote in this language.
  [".replace(/^Slide \\d+ of \\d+(: )?/, '')", ".replace(/^Trang \\d+ trên \\d+(: )?/, '')"],
  ["name || 'Untitled'", "name || 'Không có tiêu đề'"],
  [
    "'Press W to open the audience window, or S to show the slides on this screen.'",
    "'Nhấn W để mở cửa sổ khán giả, hoặc S để chiếu trên màn hình này.'",
  ],
  // Pairing a phone, on the presenter.
  [
    "'Phone paired' + (wantsNotes && value.share ? ' · Notes on' : '') : idle ? 'Pair phone' : 'Pairing…';",
    "'Đã ghép điện thoại' + (wantsNotes && value.share ? ' · Đang chia sẻ ghi chú' : '') : idle ? 'Ghép điện thoại' : 'Đang ghép…';",
  ],
  [
    "'On trusted Wi-Fi, scan the private code with your phone. Keep it off the audience screen. Notes start off.'",
    "'Dùng Wi-Fi tin cậy và quét mã riêng bằng điện thoại. Không để mã lên màn hình khán giả. Ghi chú mặc định tắt.'",
  ],
  [
    "'Scan once with the phone camera. Use the same Wi-Fi and a trusted certificate. Never bypass a security warning.'",
    "'Quét một lần bằng camera điện thoại. Dùng cùng mạng Wi-Fi và chứng chỉ tin cậy. Không bao giờ bỏ qua cảnh báo bảo mật.'",
  ],
  [
    "'Do the six digits match your phone? Approve only if they match.'",
    "'Sáu chữ số có khớp với điện thoại không? Chỉ chấp thuận khi khớp.'",
  ],
  [
    "'One phone can move the slides and control the timer. Revoke to disconnect it.'",
    "'Một điện thoại có thể chuyển trang và điều khiển đồng hồ. Bấm Thu hồi để ngắt kết nối.'",
  ],
  [
    "(active ? 'Access' : 'Invitation') + ' expires in '",
    "(active ? 'Quyền truy cập' : 'Lời mời') + ' hết hạn sau '",
  ],
  [
    "'Phone link unavailable. Keep presenting here. Stop the command to end access.'",
    "'Mất liên kết với điện thoại. Cứ tiếp tục trình bày tại đây. Dừng lệnh để chấm dứt quyền truy cập.'",
  ],
  ["open.textContent = 'Phone unavailable';", "open.textContent = 'Không dùng được điện thoại';"],
  // The phone itself.
  [
    "pause('Disconnected', 'Scan a fresh code on the presenter to pair again.');",
    "pause('Đã ngắt kết nối', 'Quét mã mới trên máy trình bày để ghép lại.');",
  ],
  [
    "pause('Confirm', 'Match these digits on the presenter, then approve this phone there.');",
    "pause('Xác nhận', 'So khớp các chữ số này trên máy trình bày, rồi chấp thuận điện thoại này ở đó.');",
  ],
  ["say(link, 'Connected');", "say(link, 'Đã kết nối');"],
  ["'Reveal ' + view.step + ' / ' + view.steps", "'Bước ' + view.step + ' / ' + view.steps"],
  [
    "view.running ? 'Pause' : view.elapsed === '0:00' ? 'Start' : 'Resume';",
    "view.running ? 'Tạm dừng' : view.elapsed === '0:00' ? 'Bắt đầu' : 'Tiếp tục';",
  ],
  [
    "'Slide state changed. Check your place and tap again.'",
    "'Trang chiếu đã thay đổi. Kiểm tra vị trí rồi chạm lại.'",
  ],
  [
    "pause('Reconnecting', 'Check Wi-Fi and keep the presenter open. Local controls still work. No taps will be replayed.');",
    "pause('Đang kết nối lại', 'Kiểm tra Wi-Fi và giữ màn hình trình bày luôn mở. Điều khiển tại máy vẫn dùng được. Các lần chạm sẽ không được gửi lại.');",
  ],
  ["pause('Paused', 'Return to reconnect.');", "pause('Tạm ngưng', 'Quay lại để kết nối lại.');"],
  [
    "pause('Reconnecting', 'Check Wi-Fi. Local controls still work.')",
    "pause('Đang kết nối lại', 'Kiểm tra Wi-Fi. Điều khiển tại máy vẫn dùng được.')",
  ],
];

/** The statements a translation replaces, for the test that pins them. */
export const CHROME_RUNTIME_SOURCES: readonly string[] = VI.map(([source]) => source);

export function localizeChromeRuntime(code: string, lang: string | undefined): string {
  if (!/^vi(?:[-_]|$)/iu.test(lang ?? '')) return code;
  return VI.reduce((out, [source, text]) => out.replaceAll(source, () => text), code);
}
