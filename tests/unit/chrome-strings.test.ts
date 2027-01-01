import { describe, expect, it } from 'vitest';
import { formatValue } from '../../src/data/format-value.js';
import { numberMarks } from '../../src/data/number-marks.js';
import { DECK_RUNTIME } from '../../src/deck/html/runtime.js';
import { controller } from '../../src/deck/phone/controller.js';
import { hostControls } from '../../src/deck/phone/host.js';
import { presenterRuntime } from '../../src/deck/presenter/presenter-runtime.js';
import { DIAGRAM_MOTION_RUNTIME } from '../../src/motion/diagram-motion.js';
import { CHROME_RUNTIME_SOURCES, localizeChromeRuntime } from '../../src/render/chrome-runtime.js';
import { chromeFor } from '../../src/render/chrome-strings.js';
import { DIAGRAM_VIEWER_RUNTIME } from '../../src/render/diagram-viewer.js';
import { LIVE_MEDIA_RUNTIME } from '../../src/render/live-media-runtime.js';
import { compile } from '../../src/render/render.js';

/** Blocks whose chrome the compiler writes, with every authored word in Vietnamese. */
function page(locale: string): string {
  return `version: 1
meta: { title: Bảng giá, locale: ${locale} }
blocks:
  - type: hero
    title: Bảng giá
  - type: pricing
    plans:
      - { name: Khởi đầu, price: 0, currency: VND, period: month, features: [Một người] }
      - { name: Nhóm, price: 1234568, currency: VND, period: year, highlight: true, features: [Mười người] }
  - type: feature-matrix
    plans: [Khởi đầu, Nhóm]
    rows:
      - { feature: Hỗ trợ, values: [false, true] }
  - type: chart
    kind: waterfall
    title: Dòng tiền
    labels: [Đầu kỳ, Chi]
    series: [{ label: Tiền, values: [10, -3] }]
    markers: [{ x: Total, label: Chốt sổ }]
  - type: chart
    kind: gauge
    title: Tiến độ
    labels: [Tiến độ]
    series: [{ label: Tiến độ, values: [38] }]
    target: 45
  - type: chart
    kind: bar
    title: Doanh thu
    labels: [Quý một, Quý hai]
    series: [{ label: Thu, values: [1200, 1500] }]
  - type: kpi
    items: [{ label: Người dùng, value: '41', delta: '+31%', good: up }]
  - type: checklist
    items: [{ text: Viết tài liệu, done: true }, { text: Phát hành }]
  - type: calendar
    month: 2026-10
    events: [{ date: 2026-10-05, title: Họp }]
  - type: code
    text: "npm test"
    language: bash
  - type: before-after
    before: { src: assets/a.png, alt: Cũ }
    after: { src: assets/b.png, alt: Mới }
`;
}

/** The text a reader or a screen reader gets, without the sheet and the script. */
function markup(html: string): string {
  return html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gu, '');
}

const ENGLISH = [
  'Skip to main content',
  'Back to top',
  'Toggle dark theme',
  'Recommended',
  '>per <',
  'Included',
  'Feature',
  'Chart data table',
  '>Series<',
  'Increase',
  'Decrease',
  'Running total',
  'on a scale of',
  'Target 45',
  '(improving)',
  ' of 2 done',
  '1 event',
  '>Mon<',
  'October',
  '>Copy<',
  '>Before<',
  '>After<',
];

describe('compiler chrome', () => {
  const vietnamese = markup(compile(page('vi')).html);
  const english = markup(compile(page('en')).html);

  it('writes a Vietnamese page without English chrome', () => {
    for (const phrase of ENGLISH) {
      expect(english, `${phrase} is an English page's wording`).toContain(phrase);
      expect(vietnamese, phrase).not.toContain(phrase);
    }
  });

  it('writes it in Vietnamese with its diacritics', () => {
    for (const phrase of [
      'Chuyển đến nội dung chính',
      'Lên đầu trang',
      'Đề xuất',
      'Bảng dữ liệu biểu đồ',
      'Lũy kế',
      'Mục tiêu 45',
      'Đã xong <strong>1</strong> trên 2',
      'Tháng 10 năm 2026',
      '>T2<',
      'Sao chép',
      '>Tổng<',
      '>Chốt sổ<',
      '1.234.568\u00a0₫',
    ]) {
      expect(vietnamese, phrase).toContain(phrase);
    }
  });

  it('follows the language subtag and leaves other languages in English', () => {
    expect(chromeFor('vi-VN')('Back to top')).toBe('Lên đầu trang');
    expect(chromeFor('en-GB')('Back to top')).toBe('Back to top');
    expect(chromeFor(undefined)('Copy {title}', { title: '{x}' })).toBe('Copy {x}');
    expect(chromeFor('de')('Chart data table')).toBe('Chart data table');
  });

  it('writes Vietnamese dong, dates and yes/no, and leaves English as it was', () => {
    const vi = { marks: numberMarks('vi') };
    expect(formatValue(1234568, { ...vi, format: 'currency', currency: 'VND' })).toBe(
      '1.234.568\u00a0₫',
    );
    expect(formatValue(-5, { ...vi, format: 'currency', currency: 'VND' })).toBe('-5\u00a0₫');
    expect(formatValue(12, { ...vi, format: 'currency', currency: 'USD' })).toBe('$12,00');
    expect(formatValue('2026-01-05', { ...vi, format: 'date' })).toBe('5 thg 1, 2026');
    expect(formatValue(true, vi)).toBe('Có');
    expect(formatValue(1234568, { format: 'currency', currency: 'VND' })).toBe('₫1,234,568');
    expect(formatValue('2026-01-05', { format: 'date' })).toBe('Jan 5, 2026');
  });
});

describe('compiler chrome in the page script', () => {
  const interactive = (locale: string) =>
    compile(`version: 1
meta: { title: Tương tác, locale: ${locale} }
blocks:
  - type: tabs
    items: [{ title: Một, text: A }, { title: Hai, text: B }]
  - type: data-table
    id: rows
    columns: [{ key: name, label: Tên }]
    dataRef: people
  - type: filter-bar
    target: rows
    blocks:
      - { type: select, id: who, label: Tên, field: name, optionsFrom: name }
  - type: code
    text: "npm test"
    language: bash
  - type: feedback
datasets:
  people: [{ name: An }, { name: Bình }]
`).html.match(/<script[^>]*>([\s\S]*?)<\/script>/u)?.[1] ?? '';

  it('translates the words the script writes after load', () => {
    const vietnamese = interactive('vi');
    const english = interactive('en');
    const used = CHROME_RUNTIME_SOURCES.filter((source) => english.includes(source));
    // The page wires tabs, a sortable table, a filter bar, copy and comments.
    expect(used.length).toBeGreaterThan(20);
    for (const source of used) expect(vietnamese, source).not.toContain(source);
    expect(vietnamese).toContain("announce('Đã sao chép')");
    expect(() => new Function(vietnamese)).not.toThrow();
  });

  it('pins every replaced statement to a runtime that still has it', async () => {
    const { readFileSync } = await import('node:fs');
    // The sources of the page's modules, and the scripts the other surfaces emit.
    const runtimes = [
      ...[
        'render/runtime.ts',
        'blocks/data-table/data-table-runtime.ts',
        'blocks/controls/controls-runtime.ts',
        'blocks/composition/composition-runtime.ts',
        'blocks/product/product-runtime.ts',
        'blocks/review/review-runtime.ts',
      ].map((path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')),
      DIAGRAM_VIEWER_RUNTIME,
      DIAGRAM_MOTION_RUNTIME,
      LIVE_MEDIA_RUNTIME,
      DECK_RUNTIME,
      presenterRuntime(hostControls('k').runtime),
      controller('n'),
    ].join('\n');
    for (const source of CHROME_RUNTIME_SOURCES) expect(runtimes, source).toContain(source);
    expect(localizeChromeRuntime(runtimes, 'en')).toBe(runtimes);
  });
});
