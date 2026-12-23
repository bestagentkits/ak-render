/**
 * Slides made from a seed, so that no one picks the cases: layouts, themes,
 * counts, scripts, blocks and words are all drawn at random, the same for the
 * same seed.
 */
import { presetNames } from '../../src/theme/presets.js';
import { exampleBlock } from './deck-blocks.js';
import { slideDeck } from './deck-slides.js';

export interface RandomSlide {
  name: string;
  /** English words only, with no token too long for a line. */
  plain: boolean;
  deck: ReturnType<typeof slideDeck>;
}

const WORDS =
  'the a and of to in for with we our team customers release plan billing export nightly review quarter revenue support latency region rollout settings without before after every now within weekends measured reduced improved'.split(
    ' ',
  );
const LONG = [
  'NEXT_PUBLIC_TELEMETRY_ENDPOINT_URL',
  'https://docs.example.com/guides/releases/canary-and-rollback',
  'apps/worker/src/routes/admin/reports',
  'internationalisation-and-localisation',
  'Donaudampfschifffahrtsgesellschaft',
  'WWWWWMMMMMWWWWW',
];
/** Words of the other scripts decks are written in; a whole slide takes one. */
const SCRIPTS: Readonly<Record<string, readonly string[]>> = {
  vi: 'độ trễ vẫn nằm trong ngân sách ở mọi khu vực khi các nhóm phát hành hằng tuần'.split(' '),
  de: 'Die Aufbewahrungsfrist für Rechnungsdaten über Verfügbarkeit Zuständigkeiten und jede Woche'.split(
    ' ',
  ),
  ja: '毎週 すべての 地域で サービスを 公開します 可用性の 目標と 担当者を 確認し 改善します'.split(
    ' ',
  ),
  ar: 'يمكن للعملاء الآن إلغاء خطتهم من صفحة الإعدادات دون الاتصال بفريق الدعم لدينا'.split(' '),
  he: 'לקוחות יכולים כעת לבטל את התוכנית שלהם מדף ההגדרות בלי לפנות אלינו בכלל'.split(' '),
  th: 'ลูกค้าสามารถยกเลิก แผนของตนได้ จากหน้าการตั้งค่า โดยไม่ต้องติดต่อเรา ทุกสัปดาห์'.split(' '),
};
const OTHER = ['Überprüfung', 'khách hàng', '顧客の設定', 'поддержка', '12,480', '99.98%'];

function source(seed: number) {
  let script: readonly string[] | undefined;
  let plain = true;
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const whole = (least: number, most: number): number =>
    least + Math.floor(next() * (most - least + 1));
  const one = <T>(from: readonly T[]): T => from[whole(0, from.length - 1)] as T;
  /** Ordinary words, now and then a long token or another script. */
  const text = (least: number, most: number): string =>
    Array.from({ length: whole(least, most) }, () => {
      if (script) return one(script);
      const roll = next();
      if (roll < 0.09) plain = false;
      return roll < 0.03 ? one(LONG) : roll < 0.09 ? one(OTHER) : one(WORDS);
    }).join(' ');
  const some = <T>(least: number, most: number, make: () => T): T[] =>
    Array.from({ length: whole(least, most) }, make);
  /** Choose the script of the next slide; most are English. */
  const start = (): void => {
    script = next() < 0.3 ? SCRIPTS[one(Object.keys(SCRIPTS))] : undefined;
    plain = script === undefined;
  };
  return { next, whole, one, text, some, start, plain: () => plain };
}

type Source = ReturnType<typeof source>;
type Objects = Record<string, unknown>[];

const title = (r: Source) => ({ type: 'text', slot: 'title', text: r.text(1, 8) });
const at = (slot: string, value: string) => ({ type: 'text', slot, text: value });

const MAKERS: Record<string, (r: Source) => Objects> = {
  agenda: (r) => [
    title(r),
    { type: 'text', slot: 'body', items: r.some(3, 10, () => r.text(3, 16)) },
  ],
  'title-content': (r) => [
    title(r),
    r.next() < 0.5
      ? { type: 'text', slot: 'body', items: r.some(3, 10, () => r.text(3, 18)) }
      : at('body', r.text(20, 130)),
  ],
  comparison: (r) => [
    title(r),
    r.next() < 0.5
      ? at('left', r.text(5, 60))
      : { type: 'text', slot: 'left', items: r.some(2, 4, () => r.text(1, 5)) },
    { type: 'text', slot: 'right', items: r.some(2, 8, () => r.text(1, 12)) },
  ],
  process: (r) => [
    title(r),
    ...r.some(3, 5, () => at('steps', `${r.text(1, 2)}\n${r.text(2, 14)}`)),
  ],
  roadmap: (r) => [
    title(r),
    ...r.some(3, 4, () => at('phases', `${r.text(1, 3)}\n${r.text(3, 20)}`)),
  ],
  cover: (r) => [title(r), at('subtitle', r.text(4, 20)), at('footer', r.text(4, 18))],
  closing: (r) => [title(r), at('subtitle', r.text(3, 24))],
  chart: (r) => [
    title(r),
    {
      type: 'chart',
      slot: 'chart',
      chart: r.one(['bar', 'line', 'column']),
      categories: ['Q1', 'Q2', 'Q3'],
      series: [{ name: 'Revenue', values: [4, 6, 5] }],
    },
    at('caption', r.text(5, 22)),
  ],
  kpi: (r) => [
    title(r),
    ...r.some(1, 2, () => ({
      type: 'block',
      slot: 'metrics',
      block: {
        type: 'kpi',
        items: r.some(1, 3, () => ({
          label: r.text(1, 3),
          value: r.one(['4.7/5', '99.98%', '12,480', '$1.2M', '38 ms']),
        })),
      },
    })),
  ],
  'image-story': (r) => [
    title(r),
    {
      type: 'block',
      slot: 'body',
      block: {
        type: 'grid',
        columns: r.whole(2, 3),
        blocks: r.some(2, 6, () => ({
          type: 'kpi',
          items: [{ label: r.text(1, 2), value: r.one(['4.7/5', '99.98%', '12,480', '7']) }],
        })),
      },
    },
  ],
};

const trees = (r: Source): Objects => [
  title(r),
  {
    type: 'block',
    slot: 'body',
    block: {
      type: 'file-tree',
      items: r.some(3, 14, () => ({
        path: `${r.some(1, 4, () => r.one(['apps', 'src', 'db', 'routes', 'queue'])).join('/')}/file-${r.whole(1, 99)}.ts`,
        status: r.one(['added', 'modified', 'unchanged']),
      })),
    },
  },
];

const tables = (r: Source): Objects => [
  title(r),
  {
    type: 'table',
    slot: 'body',
    columns: ['Area', 'Change', 'Owner'],
    rows: r.some(2, 8, () => [r.text(1, 2), r.text(2, 10), r.text(1, 2)]),
  },
];

/** Blocks that are put into the narrow columns of a row. */
const ROW_BLOCKS = [
  'list',
  'checklist',
  'file-tree',
  'key-value',
  'steps',
  'timeline',
  'callout',
  'card',
  'code',
  'terminal',
  'stats',
  'kpi',
  'table',
  'comparison',
] as const;

/** A block of the examples, its sentences in the slide's own words. */
function block(r: Source): Record<string, unknown> {
  const type = r.one(ROW_BLOCKS);
  const reword = (value: unknown, key: string): unknown => {
    if (typeof value === 'string') {
      const free = ['text', 'title', 'label', 'note', 'caption', 'name', 'message'];
      return free.includes(key) ? r.text(1, value.split(' ').length > 4 ? 10 : 3) : value;
    }
    if (Array.isArray(value)) return value.map((item) => reword(item, key));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        name === 'key' && 'label' in value ? item : reword(item, name),
      ]),
    );
  };
  return reword(exampleBlock(type, r.one(['small', 'typical'])), '') as Record<string, unknown>;
}

/** One block among text in a row slot, or alone in a column or full slot. */
const rows =
  (slot: string): ((r: Source) => Objects) =>
  (r) => [
    title(r),
    { type: 'block', slot, block: block(r) },
    ...r.some(1, 3, () => at(slot, `${r.text(1, 2)}\n${r.text(2, 10)}`)),
  ];
const sides = (r: Source): Objects => [
  title(r),
  { type: 'block', slot: 'left', block: block(r) },
  { type: 'block', slot: 'right', block: block(r) },
];
const alone =
  (slot: string) =>
  (r: Source): Objects => [title(r), { type: 'block', slot, block: block(r) }];

const ALL: ReadonlyArray<readonly [string, (r: Source) => Objects]> = [
  ...Object.entries(MAKERS),
  ['title-content', trees],
  ['title-content', tables],
  ['roadmap', rows('phases')],
  ['process', rows('steps')],
  ['comparison', sides],
  ['title-content', alone('body')],
  ['image-story', alone('body')],
];

const WIDGET = [
  {
    type: 'block',
    slot: 'body',
    block: { type: 'checklist', items: [{ text: 'Press briefing', done: true }] },
  },
];

export function randomSlides(seed: number, count: number): RandomSlide[] {
  const r = source(seed);
  return Array.from({ length: count }, (_, i) => {
    r.start();
    const [layout, make] = r.one(ALL);
    const theme = r.one(presetNames());
    const deck = slideDeck(layout, make(r), theme);
    const background = r.one(['background', 'background', 'muted', 'accent', 'text']);
    Object.assign(deck.slides[0] as object, { background });
    // A widget elsewhere in the deck brings the page's own list rules with it.
    (deck.slides as unknown[]).push({ id: 'z', layout: 'title-content', objects: WIDGET });
    const name = `seed ${seed} #${i} ${layout} ${theme} on ${background}`;
    return { name, deck, plain: r.plain() };
  });
}
