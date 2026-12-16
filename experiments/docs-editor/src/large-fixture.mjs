// A large report at the compiler's document limit (200 blocks): 32 sections,
// each with Vietnamese prose (one lead paragraph and a six-paragraph
// rich-text), a KPI row, a chart and a checklist, plus a tabs subtree every
// tenth section. Built in code so the fixture stays deterministic and small
// in the repository.

const SENTENCES = [
  'Doanh thu khu vực tăng đều nhờ khách hàng doanh nghiệp mới.',
  'Chi phí vận hành giữ ổn định dù số đơn hàng tăng gần gấp đôi.',
  'Nhóm hỗ trợ rút ngắn thời gian phản hồi xuống dưới hai giờ.',
  'Tỷ lệ gia hạn hợp đồng đạt mức cao nhất trong ba năm qua.',
];

export function largeSpec(sections = 32) {
  const blocks = [];
  for (let index = 0; index < sections; index += 1) {
    const n = index + 1;
    const children = [
      { type: 'text', text: `${SENTENCES[index % 4]} Mục ${n} ghi nhận kết quả của vùng số ${n}.` },
      {
        type: 'rich-text',
        text: [0, 1, 2, 3, 4, 5]
          .map((p) => `${SENTENCES[(index + p) % 4]} ${SENTENCES[(index + p + 1) % 4]} Xem \`bao-cao-${n}-${p}\`.`)
          .join('\n\n'),
      },
      {
        type: 'kpi',
        items: [
          { label: 'Doanh thu', value: `${(n * 1.3).toFixed(1)} tỷ`, delta: '+4%', trend: 'up' },
          { label: 'Đơn hàng', value: String(100 + n), delta: '+12', trend: 'up' },
        ],
      },
      {
        type: 'chart',
        kind: 'bar',
        title: `Doanh thu vùng ${n}`,
        labels: ['T7', 'T8', 'T9'],
        series: [{ label: 'Tỷ đồng', values: [n % 7, (n % 5) + 1, (n % 3) + 2] }],
      },
      {
        type: 'checklist',
        items: [{ text: 'Chốt số liệu', done: true }, { text: 'Gửi báo cáo vùng' }],
      },
    ];
    if (n % 10 === 0) {
      children.push({
        type: 'tabs',
        id: `chi-tiet-${n}`,
        items: [
          { id: `a-${n}`, title: 'Tổng quan', text: 'Ba tháng tăng trưởng.' },
          { id: `b-${n}`, title: 'Rủi ro', text: 'Tỷ giá.' },
        ],
      });
    }
    blocks.push({ type: 'section', id: `vung-${n}`, title: `Vùng ${n}`, blocks: children });
  }
  return {
    version: 1,
    meta: { title: 'Báo cáo lớn', description: 'Báo cáo nhiều vùng để đo hiệu năng trình soạn thảo', locale: 'vi' },
    theme: { preset: 'editorial' },
    policy: { network: 'deny' },
    blocks,
  };
}
