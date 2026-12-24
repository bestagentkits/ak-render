/**
 * Full slides in English and Vietnamese, each kind at several sizes so that some
 * fit, some are close to the edge of the frame and some are too full.
 */

type Block = Record<string, unknown>;

const many = <T>(count: number, make: (i: number) => T): T[] =>
  Array.from({ length: count }, (_, i) => make(i));
const pick = (list: readonly string[], i: number): string => list[i % list.length] as string;

const WORDS = {
  en: {
    heading: 'This quarter',
    areas: [
      'Billing',
      'Onboarding',
      'Search',
      'Exports',
      'Mobile app',
      'Sign-in',
      'Support',
      'Data',
    ],
    sentence: 'Customers can now finish this step without contacting our support team.',
    delta: '+4% on last quarter',
    columns: ['To do', 'Doing', 'Review', 'Done'],
    heads: ['Area', 'Owner', 'Status'],
    owner: 'Ana Lim',
    status: 'On track',
  },
  vi: {
    heading: 'Quý này',
    areas: [
      'Thanh toán',
      'Làm quen',
      'Tìm kiếm',
      'Xuất dữ liệu',
      'Di động',
      'Đăng nhập',
      'Hỗ trợ',
      'Dữ liệu',
    ],
    sentence: 'Khách hàng giờ có thể hoàn tất bước này mà không cần liên hệ đội hỗ trợ.',
    delta: '+4% so với quý trước',
    columns: ['Cần làm', 'Đang làm', 'Đang duyệt', 'Đã xong'],
    heads: ['Mảng', 'Phụ trách', 'Tình trạng'],
    owner: 'Trần Minh',
    status: 'Đúng tiến độ',
  },
} as const;

type Words = (typeof WORDS)[keyof typeof WORDS];

const said = (words: Words, times: number): string => many(times, () => words.sentence).join(' ');

const kpi = (words: Words, count: number): Block => ({
  type: 'kpi',
  title: words.heading,
  items: many(count, (i) => ({
    label: pick(words.areas, i),
    value: `${(i + 1) * 12}%`,
    delta: '+4%',
    caption: words.delta,
  })),
});
const alert = (words: Words, times: number): Block => ({
  type: 'alert',
  title: words.heading,
  text: said(words, times),
});
const cards = (words: Words, count: number): Block => ({
  type: 'card-grid',
  title: words.heading,
  items: many(count, (i) => ({ title: pick(words.areas, i), text: words.sentence })),
});
const kanban = (words: Words, each: number): Block => ({
  type: 'kanban',
  title: words.heading,
  columns: words.columns.map((title, i) => ({ id: `c${i}`, title })),
  cards: many(each * words.columns.length, (i) => ({
    column: `c${i % words.columns.length}`,
    title: pick(words.areas, i),
    text: words.delta,
    owner: words.owner,
  })),
});
const split = (words: Words, count: number): Block => ({
  type: 'split',
  blocks: [
    { type: 'text', text: said(words, 4) },
    {
      type: 'table',
      columns: [...words.heads],
      rows: many(count, (i) => [pick(words.areas, i), words.owner, words.status]),
    },
  ],
});

export interface Heavy {
  name: string;
  block: Block;
}

export const HEAVY: readonly Heavy[] = (['en', 'vi'] as const).flatMap((language) => {
  const words = WORDS[language];
  const of = (kind: string, sizes: readonly number[], make: (w: Words, n: number) => Block) =>
    sizes.map((size) => ({ name: `${kind} ${size} ${language}`, block: make(words, size) }));
  return [
    ...of('kpi row', [4, 6, 8], kpi),
    ...of('alert', [3, 8, 14, 20], alert),
    ...of('card grid', [6, 8, 9, 12], cards),
    ...of('kanban board', [1, 2, 3, 5], kanban),
    ...of('split with table', [4, 7, 10, 12], split),
  ];
});

export function heavyDeck({ block }: Heavy): Record<string, unknown> {
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Full' },
    slides: [
      {
        id: 'a',
        layout: 'title-content',
        objects: [
          { type: 'text', slot: 'title', text: 'This week' },
          { type: 'block', slot: 'body', block },
        ],
      },
    ],
  };
}
