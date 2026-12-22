#!/usr/bin/env node
// Writes the two decks the release matrix runs against: the same 39 slides in
// English and Vietnamese. All content is synthetic and every picture is drawn
// here, so the files are byte-stable on any machine.
//
// Usage: node scripts/deck-matrix-fixtures.mjs [--check]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

/** Strings that must never reach an audience copy of the deck. */
export const CANARIES = {
  notes: 'AKCANARY-NOTES-7Q4X',
  hiddenSlide: 'AKCANARY-HIDDEN-SLIDE-9K2M',
  hiddenObject: 'AKCANARY-HIDDEN-OBJECT-3P8R',
};

export const FIXTURE_LANGS = ['en', 'vi'];
export const FIXTURE_SLIDES = 39;

export const fixtureUrl = (lang) =>
  new URL(`../fixtures/decks/matrix/matrix-${lang}.yaml`, import.meta.url);

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4);
  return out;
}

/** An RGB PNG with a stored (uncompressed) deflate stream: no zlib version drift. */
function png(width, height, pixel) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) raw.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  let a = 1;
  let b = 0;
  for (const byte of raw) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const stored = Buffer.alloc(raw.length + 11);
  stored.set([0x78, 0x01, 0x01], 0);
  stored.writeUInt16LE(raw.length, 3);
  stored.writeUInt16LE(~raw.length & 0xffff, 5);
  raw.copy(stored, 7);
  stored.writeUInt32BE(((b << 16) | a) >>> 0, raw.length + 7);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', stored),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const picture = (name, pixel) => ({
  type: 'image/png',
  name,
  data: png(96, 72, pixel).toString('base64'),
});

/** The deck in one language; `t(en, vi)` picks each string. */
function deck(lang) {
  const t = (en, vi) => (lang === 'vi' ? vi : en);
  const slides = [];
  const text = (id, slot, value, extra = {}) => ({ id, type: 'text', slot, text: value, ...extra });
  const list = (id, slot, items, extra = {}) => ({ id, type: 'text', slot, items, ...extra });
  const add = (id, layout, title, objects, extra = {}) => {
    const heading = title === null ? [] : [text(`${id}-title`, 'title', title)];
    slides.push({ id, layout, ...extra, objects: [...heading, ...objects] });
  };
  const source = (id, slot = 'caption', extra = {}) =>
    text(
      `${id}-source`,
      slot,
      t('Source: synthetic survey, 2027', 'Nguồn: khảo sát giả lập, 2027'),
      extra,
    );
  const quarters = ['Q1', 'Q2', 'Q3', 'Q4'];
  const series = [
    { name: t('Vietnam', 'Việt Nam'), values: [12, 18, 21, 30] },
    { name: t('Region', 'Khu vực'), values: [9, 11, 15, 19] },
  ];
  const owner = {
    product: t('Product', 'Sản phẩm'),
    sales: t('Sales', 'Kinh doanh'),
    data: t('Data', 'Dữ liệu'),
  };
  const chart = (id, slot, kind, extra = {}) => ({
    id: `${id}-chart`,
    type: 'chart',
    slot,
    chart: kind,
    categories: quarters,
    series: kind === 'pie' || kind === 'doughnut' ? series.slice(0, 1) : series,
    alt: t('Revenue rose every quarter.', 'Doanh thu tăng đều qua từng quý.'),
    ...extra,
  });
  const table = (id, slot, extra = {}) => ({
    id: `${id}-table`,
    type: 'table',
    slot,
    columns: [t('Stage', 'Giai đoạn'), t('Goal', 'Mục tiêu'), t('Owner', 'Phụ trách'), 'KPI'],
    rows: [
      ['Q1', t('Pilot in Da Nang', 'Thử nghiệm tại Đà Nẵng'), owner.product, 12],
      ['Q2', t('Expand to two cities', 'Mở rộng ra hai thành phố lớn'), owner.sales, 18],
      ['Q3', t('Measure and tune', 'Đo lường và tối ưu'), owner.data, 21],
      ['Q4', t('Scale nationally', 'Nhân rộng toàn quốc'), t('All', 'Toàn đội'), 30],
    ],
    alt: t('Plan by quarter', 'Kế hoạch theo quý'),
    ...extra,
  });
  const image = (id, slot, asset, extra = {}) => ({
    id: `${id}-image`,
    type: 'image',
    slot,
    src: `asset:${asset}`,
    alt: t(
      'A soft abstract gradient stands in for a photograph.',
      'Một dải màu chuyển nhẹ được dùng thay cho ảnh chụp.',
    ),
    ...extra,
  });
  const block = (id, slot, value, extra = {}) => ({
    id: `${id}-block`,
    type: 'block',
    slot,
    block: value,
    ...extra,
  });
  const notes = (value) => `${value} ${CANARIES.notes}`;

  add(
    'cover',
    'cover',
    t(
      'A durable growth strategy through the digital transition',
      'Chiến lược tăng trưởng bền vững cho thị trường Việt Nam trong giai đoạn chuyển đổi số',
    ),
    [
      text('cover-kicker', 'kicker', t('Annual keynote', 'Báo cáo thường niên')),
      text('cover-subtitle', 'subtitle', t('Release matrix fixture', 'Bộ dữ liệu kiểm thử')),
      text('cover-footer', 'footer', t('Synthetic data only', 'Chỉ dùng dữ liệu giả lập')),
    ],
    {
      notes: notes(t('Keep the opening under a minute.', 'Giữ phần mở đầu dưới một phút.')),
      duration: 60,
    },
  );
  add('agenda', 'agenda', t('Agenda', 'Nội dung trình bày'), [
    list('agenda-body', 'body', [
      t('Where we are', 'Hiện trạng của chúng ta'),
      t('What customers told us', 'Những điều khách hàng đã chia sẻ'),
      { text: t('Interviews and surveys', 'Phỏng vấn và khảo sát'), level: 1 },
      t('The plan for next year', 'Kế hoạch cho năm tới'),
      t('What we need from you', 'Những gì chúng tôi cần từ quý vị'),
    ]),
  ]);
  add(
    'section-customers',
    'section',
    t('Customers', 'Khách hàng'),
    [
      text('section-customers-kicker', 'kicker', t('Part one', 'Phần một')),
      text('section-customers-subtitle', 'subtitle', t('What we learned', 'Những điều đã học')),
    ],
    { background: 'surface' },
  );
  add(
    'lessons',
    'title-content',
    t('What we learned', 'Những điều chúng tôi đã học được từ khách hàng'),
    [
      list('lessons-body', 'body', [
        t(
          'Customers want one clear roadmap with dates they can check',
          'Khách hàng muốn một lộ trình rõ ràng, có mốc thời gian để họ tự kiểm tra tiến độ',
        ),
        t(
          'Setup must finish in the first session, without a ticket',
          'Việc cài đặt phải hoàn tất ngay trong phiên đầu tiên, không cần gửi yêu cầu hỗ trợ',
        ),
        [
          { text: t('Onboarding time fell by ', 'Thời gian triển khai đã giảm ') },
          { text: t('half', 'một nửa'), marks: ['strong'] },
        ],
      ]),
    ],
    { notes: notes(t('Mention the harbour pilot.', 'Nhắc đến đợt thử nghiệm ở cảng.')) },
  );
  add('story', 'image-story', t('A pilot by the harbour', 'Đợt thử nghiệm bên bến cảng'), [
    text(
      'story-body',
      'body',
      t(
        'Three teams ran the same workflow for six weeks and kept it afterwards.',
        'Ba đội cùng chạy một quy trình trong sáu tuần và vẫn tiếp tục dùng sau đó.',
      ),
    ),
    image('story', 'media', 'dusk', { fit: 'cover' }),
  ]);
  add(
    'column',
    'chart',
    t('Revenue by quarter', 'Doanh thu theo quý'),
    [chart('column', 'chart', 'column'), source('column', 'caption', { step: 1 })],
    { notes: notes(t('Pause on the fourth quarter.', 'Dừng lại ở quý bốn.')) },
  );
  add('bar', 'chart', t('Demand by city', 'Nhu cầu theo thành phố'), [
    chart('bar', 'chart', 'bar', {
      alt: t(
        'Demand in four cities, comparing Vietnam with the region.',
        'Nhu cầu tại bốn thành phố, so sánh Việt Nam với khu vực.',
      ),
      categories: [
        t('Ho Chi Minh City', 'Thành phố Hồ Chí Minh'),
        t('Hanoi', 'Hà Nội'),
        t('Da Nang', 'Đà Nẵng'),
        t('Can Tho', 'Cần Thơ'),
      ],
    }),
    source('bar'),
  ]);
  add('line', 'chart', t('Weekly active teams', 'Số đội hoạt động hằng tuần'), [
    chart('line', 'chart', 'line'),
    source('line'),
  ]);
  add('area', 'chart', t('Usage over time', 'Mức sử dụng theo thời gian'), [
    chart('area', 'chart', 'area'),
    source('area'),
  ]);
  add('pie', 'chart', t('Revenue share', 'Tỷ trọng doanh thu'), [
    chart('pie', 'chart', 'pie', {
      alt: t(
        'The fourth quarter brought the largest share of revenue.',
        'Quý bốn đóng góp tỷ trọng doanh thu lớn nhất.',
      ),
    }),
    source('pie'),
  ]);
  add('doughnut', 'chart', t('Support load', 'Khối lượng hỗ trợ'), [
    chart('doughnut', 'chart', 'doughnut', {
      alt: t(
        'Support requests grew in each of the four quarters.',
        'Số yêu cầu hỗ trợ tăng trong cả bốn quý.',
      ),
    }),
    source('doughnut'),
  ]);
  add('plan-table', 'title-content', t('The plan by quarter', 'Kế hoạch theo từng quý'), [
    table('plan-table', 'body', { step: 1 }),
  ]);
  const shapeAlt = {
    rect: t('A rectangle marks the current product.', 'Hình chữ nhật đánh dấu sản phẩm hiện tại.'),
    'round-rect': t('A rounded box names the pilot.', 'Khung bo góc ghi tên đợt thử nghiệm.'),
    ellipse: t('An oval stands for the customers.', 'Hình bầu dục tượng trưng cho khách hàng.'),
    triangle: t('A triangle points at the main risk.', 'Hình tam giác chỉ vào rủi ro chính.'),
    line: t('A line separates today from next year.', 'Đường kẻ tách hôm nay với năm sau.'),
    arrow: t('An arrow shows the direction of growth.', 'Mũi tên cho thấy hướng tăng trưởng.'),
  };
  add('shapes', 'blank', null, [
    text('shapes-title', undefined, t('Every shape', 'Đủ mọi loại hình khối'), {
      frame: { x: 80, y: 56, w: 1120, h: 80 },
      fontSize: 40,
    }),
    ...['rect', 'round-rect', 'ellipse', 'triangle', 'line', 'arrow'].map((shape, i) => ({
      id: `shapes-${shape}`,
      type: 'shape',
      shape,
      frame: { x: 80 + (i % 3) * 384, y: 200 + Math.floor(i / 3) * 224, w: 320, h: 160 },
      ...(shape === 'line' || shape === 'arrow'
        ? { stroke: 'accent', strokeWidth: 6 }
        : { fill: 'surface', stroke: 'accent', strokeWidth: 3 }),
      ...(shape === 'round-rect' ? { text: t('Pilot', 'Thử nghiệm') } : {}),
      alt: shapeAlt[shape],
      ...(i > 2 ? { step: i - 2 } : {}),
    })),
    // Purely decorative: no text and no alternative text, so a phone may drop it.
    {
      id: 'shapes-divider',
      type: 'shape',
      shape: 'rect',
      frame: { x: 80, y: 152, w: 1120, h: 6 },
      fill: 'accent',
    },
  ]);
  add('compare', 'comparison', t('Before and after', 'Trước và sau khi thay đổi'), [
    list('compare-left', 'left', [
      t('Five tools', 'Năm công cụ rời rạc'),
      t('Weekly handoffs', 'Bàn giao mỗi tuần'),
    ]),
    list(
      'compare-right',
      'right',
      [
        t('One workspace', 'Một không gian làm việc'),
        t('Daily visibility', 'Theo dõi được mỗi ngày'),
      ],
      { step: 1 },
    ),
  ]);
  add('voice', 'quote', null, [
    text(
      'voice-quote',
      'quote',
      t(
        'We stopped asking where the file was.',
        'Chúng tôi không còn phải hỏi nhau tệp đang nằm ở đâu nữa.',
      ),
    ),
    text(
      'voice-attribution',
      'attribution',
      t('A pilot team lead (synthetic)', 'Trưởng nhóm thử nghiệm (nhân vật giả lập)'),
    ),
  ]);
  add('figures', 'kpi', t('Key figures', 'Các chỉ số chính'), [
    text('figures-a', 'metrics', '42%'),
    text('figures-b', 'metrics', t('3.1×', '3,1×'), { step: 1 }),
    text('figures-c', 'metrics', '18', { step: 2 }),
    source('figures', 'body'),
  ]);
  add('system', 'architecture', t('How data moves', 'Dòng dữ liệu di chuyển thế nào'), [
    image('system', 'diagram', 'grid', { fit: 'contain' }),
  ]);
  add('steps', 'process', t('Three steps', 'Ba bước thực hiện'), [
    ...[t('Listen', 'Lắng nghe'), t('Build', 'Xây dựng'), t('Measure', 'Đo lường')].map(
      (label, i) => ({
        id: `steps-${i + 1}`,
        type: 'shape',
        slot: 'steps',
        shape: 'round-rect',
        fill: 'surface',
        stroke: 'accent',
        strokeWidth: 2,
        text: label,
        step: i,
      }),
    ),
    text(
      'steps-body',
      'body',
      t('Each step ends with a review.', 'Mỗi bước kết thúc bằng một buổi rà soát.'),
    ),
  ]);
  add('roadmap', 'roadmap', t('Roadmap', 'Lộ trình triển khai'), [
    ...quarters.map((q, i) =>
      list(
        `roadmap-${q.toLowerCase()}`,
        'phases',
        [
          q,
          [
            t('Pilot', 'Thử nghiệm'),
            t('Expand', 'Mở rộng'),
            t('Tune', 'Tối ưu'),
            t('Scale', 'Nhân rộng'),
          ][i],
        ],
        { step: i },
      ),
    ),
  ]);
  add('widgets', 'comparison', t('Page widgets', 'Các khối nội dung'), [
    block('widgets-callout', 'left', {
      type: 'callout',
      title: t('Decision', 'Quyết định'),
      text: t('Ship the pilot first.', 'Triển khai thử nghiệm trước.'),
    }),
    block('widgets-progress', 'right', {
      type: 'progress',
      label: t('Migration', 'Tiến độ chuyển đổi'),
      value: 62,
    }),
  ]);
  add('photo-table', 'comparison', t('Evidence side by side', 'Bằng chứng đặt cạnh nhau'), [
    image('photo-table', 'left', 'dusk', { fit: 'contain' }),
    table('photo-table', 'right'),
  ]);
  add(
    'hidden-backup',
    'title-content',
    `${t('Backup', 'Dự phòng')} ${CANARIES.hiddenSlide}`,
    [text('hidden-backup-body', 'body', `${CANARIES.hiddenSlide} ${t('internal only', 'nội bộ')}`)],
    { hidden: true, notes: notes(t('Internal only.', 'Chỉ dùng nội bộ.')) },
  );
  add(
    'hidden-object',
    'title-content',
    t('Visible slide', 'Trang hiển thị'),
    [
      text('hidden-object-body', 'body', t('This text is shown.', 'Đoạn này được hiển thị.')),
      text('hidden-object-secret', 'body', CANARIES.hiddenObject, { hidden: true }),
    ],
    { readingOrder: ['hidden-object-title', 'hidden-object-body', 'hidden-object-secret'] },
  );
  add('locked', 'title-content', t('Approved wording', 'Nội dung đã được phê duyệt'), [
    text('locked-body', 'body', t('This sentence is locked.', 'Câu này đã được khóa.'), {
      locks: ['content'],
    }),
  ]);
  add(
    'long-text',
    'title-content',
    t(
      'A long title checks that wrapping keeps every accent readable on the slide',
      'Tiêu đề rất dài dùng để kiểm tra việc xuống dòng vẫn giữ đủ dấu tiếng Việt',
    ),
    [
      text(
        'long-text-body',
        'body',
        t(
          'Vietnamese stacks two marks on one letter, so line height and measurement matter.\nThe second paragraph repeats the check with a longer run of words that must wrap several times without clipping at any viewport.\nThe third paragraph is short.',
          'Tiếng Việt có thể đặt hai dấu trên cùng một chữ cái, vì vậy chiều cao dòng và phép đo chữ rất quan trọng: ường, ễ, ộ, ữ, ẵ, ỹ.\nĐoạn thứ hai lặp lại phép kiểm tra với một câu dài hơn, phải xuống dòng nhiều lần mà không bị cắt mất chữ ở bất kỳ kích thước màn hình nào.\nĐoạn thứ ba ngắn gọn.',
        ),
      ),
    ],
  );
  add(
    'section-next',
    'section',
    t('Next year', 'Năm tới'),
    [text('section-next-subtitle', 'subtitle', t('What happens now', 'Việc cần làm ngay'))],
    { background: 'accent-contrast' },
  );
  add('asks', 'agenda', t('What we need', 'Những gì chúng tôi cần'), [
    list(
      'asks-body',
      'body',
      [
        t('A named owner per city', 'Một người phụ trách cho mỗi thành phố'),
        t('A monthly review', 'Một buổi rà soát hằng tháng'),
      ],
      { step: 1 },
    ),
  ]);
  add(
    'hidden-costs',
    'chart',
    `${t('Cost detail', 'Chi tiết chi phí')} ${CANARIES.hiddenSlide}`,
    [chart('hidden-costs', 'chart', 'column', { title: CANARIES.hiddenSlide })],
    { hidden: true },
  );
  // A shape filled with the accent, on the two backgrounds close to that fill.
  for (const background of ['accent', 'muted']) {
    add(
      `shape-on-${background}`,
      'title-content',
      t('Start here', 'Bắt đầu từ đây'),
      [
        {
          id: `shape-on-${background}-link`,
          type: 'shape',
          shape: 'round-rect',
          text: 'lumen.example/start',
          frame: { x: 480, y: 360, w: 320, h: 64 },
          alt: t('The address to start from.', 'Địa chỉ để bắt đầu.'),
        },
      ],
      { background },
    );
  }
  // Narrower than a chart usually is: the category names must still be drawn.
  add('small-pie', 'title-content', t('Sales by channel', 'Doanh số theo kênh'), [
    chart('small-pie', undefined, 'pie', {
      frame: { x: 450, y: 220, w: 380, h: 300 },
      categories: [t('Retail', 'Bán lẻ'), t('Partners', 'Đối tác'), t('Online', 'Trực tuyến')],
      series: [{ name: t('Share', 'Tỷ trọng'), values: [45, 30, 25] }],
      alt: t('Retail is the largest channel.', 'Bán lẻ là kênh lớn nhất.'),
    }),
  ]);
  const parts = ['Gateway', 'Queue', 'Worker', 'Database', 'Monitor'];
  add('services', 'architecture', t('How the services connect', 'Các dịch vụ kết nối ra sao'), [
    block('services', 'diagram', {
      type: 'diagram-panel',
      title: t('Request path', 'Đường đi của yêu cầu'),
      spec: {
        meta: { title: t('Request path', 'Đường đi của yêu cầu') },
        components: parts.map((label) => ({ id: label.toLowerCase(), label })),
        connections: [
          ['gateway', 'queue'],
          ['queue', 'worker'],
          ['worker', 'database'],
          ['queue', 'monitor'],
        ].map(([from, to]) => ({ from, to })),
      },
    }),
  ]);
  add('wrapping-title', 'comparison', t('Recurring revenue', 'Doanh thu định kỳ'), [
    chart('wrapping-title', 'left', 'column', {
      title: t(
        'Monthly recurring revenue by region, after refunds and currency conversion, compared with the plan agreed by the leadership team',
        'Doanh thu định kỳ hằng tháng theo khu vực, sau khi trừ hoàn tiền và quy đổi tiền tệ, so với kế hoạch đã được ban lãnh đạo thông qua',
      ),
    }),
    text('wrapping-title-note', 'right', t('The plan was met.', 'Kế hoạch đã hoàn thành.')),
  ]);
  const lines = (count, value) => Array.from({ length: count }, (_, i) => value(i + 1)).join('\n');
  add('broken-list', 'title-content', t('Notes from each city', 'Ghi chú từ từng thành phố'), [
    list(
      'broken-list-body',
      'body',
      Array.from({ length: 6 }, (_, item) =>
        lines(4, (line) => t(`City ${item + 1}, note ${line}`, `Thành phố ${item + 1}, ý ${line}`)),
      ),
    ),
  ]);
  add('broken-cells', 'title-content', t('Weekly duties', 'Công việc hằng tuần'), [
    {
      id: 'broken-cells-table',
      type: 'table',
      slot: 'body',
      columns: [t('Team', 'Đội'), t('Duties', 'Công việc')],
      rows: Array.from({ length: 4 }, (_, row) => [
        t(`Team ${row + 1}`, `Đội ${row + 1}`),
        lines(5, (line) => t(`Duty ${row + 1}.${line}`, `Việc ${row + 1}.${line}`)),
      ]),
      alt: t('Duties of four teams', 'Công việc của bốn đội'),
    },
  ]);
  add('half-cards', 'comparison', t('Two decisions', 'Hai quyết định'), [
    block('half-cards', 'left', {
      type: 'card-grid',
      items: [1, 2].map((n) => ({
        title: t(`Decision ${n}`, `Quyết định ${n}`),
        text: t(
          'Customers finish sign-up without contacting support.',
          'Khách hàng hoàn tất onboarding mà không cần gọi helpdesk.',
        ),
      })),
    }),
    text('half-cards-note', 'right', t('Both are agreed.', 'Cả hai đã được thống nhất.')),
  ]);
  add('half-stats', 'comparison', t('Speed in numbers', 'Tốc độ bằng con số'), [
    block('half-stats', 'left', {
      type: 'stats',
      items: [
        { label: t('Requests', 'Yêu cầu'), value: '12k' },
        { label: t('Regions', 'Khu vực'), value: '3' },
        { label: t('Latency', 'Độ trễ'), value: '40 ms' },
      ],
    }),
    text('half-stats-note', 'right', t('Measured last week.', 'Đo trong tuần trước.')),
  ]);
  add('sources', 'title-content', t('Sources', 'Nguồn số liệu'), [
    list('sources-body', 'body', [
      [
        { text: t('Synthetic customer survey, 2027: ', 'Khảo sát khách hàng giả lập, 2027: ') },
        { text: t('method note', 'ghi chú phương pháp'), href: 'https://example.com/method' },
      ],
      [
        { text: t('Synthetic finance extract, 2027: ', 'Trích xuất tài chính giả lập, 2027: ') },
        { text: t('back to the agenda', 'quay lại nội dung'), href: '#agenda' },
      ],
    ]),
  ]);
  add(
    'closing',
    'closing',
    t('Thank you', 'Xin cảm ơn'),
    [
      text(
        'closing-subtitle',
        'subtitle',
        t('Questions and next steps', 'Câu hỏi và bước tiếp theo'),
      ),
      text(
        'closing-body',
        'body',
        t('Sources are listed on each chart.', 'Nguồn số liệu ghi ở từng biểu đồ.'),
      ),
    ],
    { notes: notes(t('Leave time for questions.', 'Dành thời gian cho câu hỏi.')) },
  );

  return {
    kind: 'deck',
    version: 1,
    meta: {
      title: t('Release matrix deck', 'Bộ trình chiếu kiểm thử phát hành'),
      lang,
      author: 'AK Render fixtures',
    },
    theme: 'editorial',
    assets: {
      dusk: picture('dusk.png', (x, y) => [40 + x * 2, 30 + y * 2, 120 + y]),
      grid: picture('grid.png', (x, y) =>
        x % 24 < 2 || y % 24 < 2 ? [60, 60, 70] : [225, 228, 235],
      ),
    },
    slides,
  };
}

export function buildFixture(lang) {
  const header = `# Generated by scripts/deck-matrix-fixtures.mjs. Do not edit by hand.\n`;
  // Drop the `slot: undefined` of free-placed objects.
  const plain = JSON.parse(JSON.stringify(deck(lang)));
  return header + stringify(plain, { lineWidth: 0, aliasDuplicateObjects: false });
}

function main() {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const lang of FIXTURE_LANGS) {
    const url = fixtureUrl(lang);
    const next = buildFixture(lang);
    if (check) {
      let current = '';
      try {
        current = readFileSync(url, 'utf8');
      } catch {
        current = '';
      }
      if (current !== next) {
        stale += 1;
        console.error(`stale: ${fileURLToPath(url)}`);
      }
    } else {
      mkdirSync(new URL('.', url), { recursive: true });
      writeFileSync(url, next);
      console.log(`wrote ${fileURLToPath(url)}`);
    }
  }
  if (stale > 0) process.exitCode = 1;
}

if (process.argv[1]?.endsWith('deck-matrix-fixtures.mjs')) main();
