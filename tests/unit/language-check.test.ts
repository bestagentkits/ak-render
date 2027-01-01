import { describe, expect, it } from 'vitest';
import { validate } from '../../src/index.js';

const warns = (title: string, text: string): boolean =>
  validate({
    version: 1,
    meta: { title },
    blocks: [{ type: 'text', text }],
  }).diagnostics.some((diagnostic) => diagnostic.message.includes('reads as Vietnamese'));

describe('the warning for Vietnamese text in another page language', () => {
  it.each([
    ['news', 'Tất cả mọi người sinh ra đều được tự do và bình đẳng về nhân phẩm và quyền lợi.'],
    [
      'technical text full of English terms',
      'xAI mở beta Grok 5 với 60 điểm trên bảng Artificial Analysis. Bản API đã có trên OpenRouter, giá input 2 USD mỗi triệu token. Developer dùng được ngay trong Cursor.',
    ],
    ['one short sentence', 'Đoạn mã này đọc tệp cấu hình và trả về kết quả cho người dùng.'],
  ])('warns for Vietnamese %s', (_, text) => {
    expect(warns('Bản tin', text)).toBe(true);
  });

  // These share dot-below, tilde or breve letters with Vietnamese.
  it.each([
    [
      'Yoruba',
      'Gbogbo ènìyàn ni a bí ní òmìnira; iyì àti ẹ̀tọ́ kọ̀ọ̀kan sì dọ́gba. Wọ́n ní ẹ̀bùn ti làákàyè.',
    ],
    [
      'Igbo',
      "A mụrụ mmadụ nile n'ohere nakwa nha anya ugwu na ikike. E nyere ha uche na mmụọ ime ihe ziri ezi.",
    ],
    [
      'Kikuyu',
      'Andũ othe maciarĩtwo marĩ na wĩyathi na maiganaine gĩtĩĩo-inĩ na ihooto-inĩ. Nĩ maheetwo ũũgĩ.',
    ],
    [
      'Romanian',
      'Dacă află că fată mică să vină acasă după masă, mamă, să fiarbă apă și să facă o ciorbă bună.',
    ],
    [
      'English naming Vietnamese people',
      'The summit was chaired by Nguyễn Tấn Dũng and Phạm Bình Minh, with Trương Tấn Sang attending. Delegates discussed trade, energy and security cooperation across the region for three days.',
    ],
  ])('stays quiet for %s', (_, text) => {
    expect(warns('Notes', text)).toBe(false);
  });
});
