/**
 * Seeded content for every block type a slide admits: the examples' shapes
 * filled with English, Vietnamese, long words, CJK and emoji, in several
 * frames. The same seed always gives the same corpus.
 */

import { ADMITTED_EXAMPLES, blockDeck, exampleBlock } from './deck-blocks.js';

export const LANGUAGES = ['en', 'vi', 'long', 'cjk', 'emoji'] as const;
export type Language = (typeof LANGUAGES)[number] | 'ja' | 'de' | 'ar' | 'he' | 'th';
export const FRAMES = [
  [1120, 456],
  [544, 456],
  [360, 456],
  [1200, 640],
  [544, 260],
] as const;
export const LENGTHS = ['small', 'typical', 'long'] as const;

const VOCABULARY: Record<Language, readonly string[]> = {
  en: 'latency budget holds across regions while teams ship every single week Service Owner Availability Configuration'.split(
    ' ',
  ),
  vi: 'độ trễ vẫn nằm trong ngân sách ở mọi khu vực khi các nhóm phát hành hằng tuần Trách nhiệm Quản trị Khả dụng'.split(
    ' ',
  ),
  long: 'Responsibility internationalization MaximumSustainedThroughput configuration_of_the_gateway Environment https://example.test/a/very/long/path/segment WWWWMMMM ok'.split(
    ' ',
  ),
  cjk: '延迟预算在所有区域保持稳定 团队每周发布一次 サービスの可用性 설정 책임'.split(' '),
  ja: '毎週すべての地域でサービスを公開します 可用性 目標 担当者 確認 改善 ユーザー データ'.split(
    ' ',
  ),
  de: 'Die Aufbewahrungsfrist für Rechnungsdaten über Verfügbarkeit Qualitätssicherung Zuständigkeiten Donaudampfschifffahrtsgesellschaft und jede Woche'.split(
    ' ',
  ),
  ar: 'يمكن للعملاء الآن إلغاء خطتهم من صفحة الإعدادات دون الاتصال بفريق الدعم لدينا'.split(' '),
  he: 'לקוחות יכולים כעת לבטל את התוכנית שלהם מדף ההגדרות בלי לפנות אלינו בכלל'.split(' '),
  th: 'ลูกค้าสามารถยกเลิก แผนของตนได้ จากหน้าการตั้งค่า โดยไม่ต้องติดต่อเรา ทุกสัปดาห์'.split(' '),
  emoji: '🚀 ✅ 📈 👩‍💻 done 🇻🇳 ⚠️ shipped 🔥 ok'.split(' '),
};

function seeded(seed: string): () => number {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ (char.codePointAt(0) ?? 0), 16777619);
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822507);
    state = Math.imul(state ^ (state >>> 13), 3266489909);
    state ^= state >>> 16;
    return (state >>> 0) / 4294967296;
  };
}

/** Keys whose strings are free text; everything else is data the schema constrains. */
const FREE = new Set(
  'text title label note cite caption quote role bio name summary message description value key area feature authors source when delta owner columns features rows tags subtitle'.split(
    ' ',
  ),
);

function fill(value: unknown, key: string, language: Language, random: () => number): unknown {
  const word = (): string => {
    const list = VOCABULARY[language];
    return list[Math.floor(random() * list.length)] as string;
  };
  if (typeof value === 'string') {
    if (key === 'path' && value.startsWith('src/')) {
      return `src/${word().replace(/\//gu, '-')}/${word().replace(/\//gu, '-')}-${value.slice(4).replace(/\//gu, '-')}`;
    }
    if (!FREE.has(key)) return value;
    const count = Math.max(1, value.split(/\s+/u).length);
    return value
      .split('\n')
      .map((line) =>
        Array.from(
          { length: line === '' ? 0 : Math.max(1, Math.round(count / value.split('\n').length)) },
          word,
        ).join(language === 'cjk' || language === 'ja' ? '' : ' '),
      )
      .join('\n');
  }
  if (Array.isArray(value)) return value.map((item) => fill(item, key, language, random));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        // A column's `key` names the field of each row; only its label is prose.
        name === 'key' && 'label' in value ? item : fill(item, name, language, random),
      ]),
    );
  }
  return value;
}

export interface Case {
  type: string;
  length: (typeof LENGTHS)[number];
  language: Language;
  frame: readonly [number, number];
}

export function casesOf(type: string): Case[] {
  return LENGTHS.flatMap((length) =>
    LANGUAGES.flatMap((language) => FRAMES.map((frame) => ({ type, length, language, frame }))),
  );
}

export const CORPUS_TYPES: readonly string[] = ADMITTED_EXAMPLES;

export function caseDeck({ type, length, language, frame }: Case): Record<string, unknown> {
  const random = seeded(`${type}/${length}/${language}`);
  const block = exampleBlock(type, length) as Record<string, unknown>;
  const filled = fill(block, '', language, random) as Record<string, unknown>;
  const deck = blockDeck(filled) as { slides: { objects: Record<string, unknown>[] }[] };
  const object = deck.slides[0]?.objects[1];
  if (object) object.frame = { x: 40, y: 40, w: frame[0], h: frame[1] };
  return deck;
}
