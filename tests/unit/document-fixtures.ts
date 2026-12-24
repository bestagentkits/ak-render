import type { JsonValue } from '../../src/index.js';

/**
 * A report an agent might draft: typed spans and legacy markup, a list inside
 * a section, code, Vietnamese and other Unicode, a dataset that a chart reads,
 * a tabs widget with nested blocks, and a button that targets a block.
 */
export function reportSpec(): JsonValue {
  return {
    version: 1,
    meta: { title: 'Báo cáo quý 3', locale: 'vi' },
    datasets: {
      usage: [
        { month: 'Jan', model: 'Opus', tokens: 42000 },
        { month: 'Feb', model: 'Opus', tokens: 51000 },
        { month: 'Jan', model: 'Haiku', tokens: 31000 },
        { month: 'Feb', model: 'Haiku', tokens: 29000 },
      ],
    },
    blocks: [
      { type: 'hero', title: 'Báo cáo quý 3', description: 'Doanh thu tăng **12%** nhờ `edge`.' },
      {
        type: 'section',
        title: 'Tổng quan',
        blocks: [
          {
            type: 'text',
            text: [
              { text: 'Đọc ' },
              { text: 'hướng dẫn', href: 'docs/guide.html', marks: ['strong'] },
              { text: ' trước khi ' },
              { text: 'triển khai', marks: ['em'] },
              { text: ' 🚀 مرحبا.' },
            ],
          },
          { type: 'list', title: 'Điểm chính', items: [{ text: 'Một' }, { text: '`hai`' }] },
          { type: 'list', items: [{ text: 'Có badge', badge: 'mới' }] },
          {
            type: 'checklist',
            items: [
              { text: 'Kiểm tra số liệu', done: true },
              { text: 'Gửi bản nháp', done: false },
            ],
          },
        ],
      },
      { type: 'code', id: 'snippet', language: 'bash', text: 'echo "xin chào" && ls -la\n' },
      {
        type: 'chart',
        kind: 'line',
        title: 'Token theo tháng',
        dataRef: 'usage',
        x: { field: 'month', label: 'Tháng' },
        y: { field: 'tokens', label: 'Token' },
        series: { field: 'model' },
      },
      {
        type: 'tabs',
        items: [
          { title: 'Một', blocks: [{ type: 'text', text: 'Tab đầu' }] },
          { title: 'Hai', text: 'Tab hai' },
        ],
      },
      { type: 'table', columns: ['Chỉ số', 'Giá trị'], rows: [['Doanh thu', '12%']] },
      { type: 'quote', text: 'Ít mà chất.', cite: 'Nhóm sản phẩm' },
      { type: 'callout', tone: 'warning', title: 'Lưu ý', text: 'Số liệu **tạm tính**.' },
      { type: 'divider' },
      { type: 'button', label: 'Sao chép', on: { click: [{ action: 'copy', target: 'snippet' }] } },
    ],
  };
}
