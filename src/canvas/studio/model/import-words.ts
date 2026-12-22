/**
 * What the picture and SVG importer says, in plain words and both languages.
 * The engine writes English for developers; each pattern here turns one of its
 * sentences into what a person can act on. A sentence no pattern knows gets the
 * general one, so nothing technical or untranslated reaches the page.
 */

type Words = readonly [key: string, pattern: RegExp, en: string, vi: string];

/** Why one part of an SVG file was left out or changed. */
const NOTES: readonly Words[] = [
  [
    'script',
    /^(scripts|event handlers|embedded markup)/u,
    'Scripts and embedded web content are never kept.',
    'Mã lệnh và nội dung web nhúng không bao giờ được giữ lại.',
  ],
  [
    'effects',
    /^(masks|clipping paths|filters|patterns|markers) are not supported/u,
    'Masks, clipping, filters, patterns and markers are not supported.',
    'Chưa hỗ trợ mặt nạ, cắt xén, bộ lọc, hoa văn và đầu mũi tên.',
  ],
  [
    'layerEffect',
    /^not supported, so the layer is drawn/u,
    'Not supported, so the layer is drawn without it.',
    'Chưa hỗ trợ, nên lớp được vẽ mà không có hiệu ứng này.',
  ],
  [
    'text',
    /^text is not imported/u,
    'Text is not imported. Turn it into outlines in the other program first.',
    'Chữ không được nhập. Hãy chuyển chữ thành đường nét trong chương trình kia trước.',
  ],
  ['motion', /^animation/u, 'Animation is not kept.', 'Chuyển động không được giữ lại.'],
  [
    'css',
    /^(only plain CSS|only tag, class|this style property)/u,
    'This style rule is not applied.',
    'Quy tắc kiểu này không được áp dụng.',
  ],
  [
    'attribute',
    /^this (attribute is not applied|element is not supported)/u,
    'Not supported, so it is left out.',
    'Chưa hỗ trợ nên đã bỏ qua.',
  ],
  [
    'long',
    /^the value is too long/u,
    'The value is too long and is ignored.',
    'Giá trị quá dài nên bị bỏ qua.',
  ],
  [
    'black',
    /^no colour is set/u,
    'No colour is set, so it is drawn black.',
    'Không có màu nên được vẽ màu đen.',
  ],
  [
    'label',
    /^layers have no accessible name; it is only kept/u,
    'Only pictures can have a description, so this title is only the layer name.',
    'Chỉ ảnh mới có mô tả, nên tiêu đề này chỉ dùng làm tên lớp.',
  ],
  [
    'noLabel',
    /^layers have no accessible name/u,
    'Only pictures can have a description, so this one is not kept.',
    'Chỉ ảnh mới có mô tả, nên mô tả này không được giữ.',
  ],
  [
    'colour',
    /^this colour cannot be read/u,
    'This colour cannot be read, so it is not painted.',
    'Không đọc được màu này nên không tô.',
  ],
  [
    'reference',
    /^only gradients can be referred to/u,
    'Only gradients can be reused as paint.',
    'Chỉ dải màu chuyển mới dùng lại làm màu tô được.',
  ],
  [
    'gradient',
    /(gradient|its stops|focal point|box ellipse|without width or height has no box|last colour fills|is shortened)/u,
    'The colour gradient is simplified and may look a little different.',
    'Dải màu chuyển được đơn giản hóa và có thể hơi khác.',
  ],
  [
    'stroke',
    /(stroke|miter|join is used|line is solid|dashes|strokes are drawn|its first .* lengths)/u,
    'The outline style is simplified and may look a little different.',
    'Kiểu nét viền được đơn giản hóa và có thể hơi khác.',
  ],
  [
    'shadow',
    /^a drawn shadow/u,
    'A drawn shadow cannot be read back and is lost.',
    'Không đọc lại được bóng đổ đã vẽ nên bóng bị mất.',
  ],
  [
    'link',
    /^the link is removed/u,
    'The link is removed; its content is kept.',
    'Liên kết bị bỏ, nội dung vẫn được giữ.',
  ],
  [
    'use',
    /^(it refers to itself|its target is missing)/u,
    'A reused part is missing, so it is left out.',
    'Phần dùng lại bị thiếu nên đã bỏ qua.',
  ],
  [
    'partial',
    /(partway|nothing to draw)/u,
    'Part of the drawing data is wrong or empty and is left out.',
    'Một phần dữ liệu hình bị sai hoặc trống nên đã bỏ qua.',
  ],
  [
    'transform',
    /(cannot be read and is left out|not finite|transform on the root)/u,
    'A position or turn cannot be read and is not applied.',
    'Không đọc được một phép đặt vị trí hoặc xoay nên không áp dụng.',
  ],
  [
    'size',
    /^the file gives no size/u,
    'The file gives no size, so 300 × 150 is used.',
    'Tệp không ghi kích thước nên dùng 300 × 150.',
  ],
  [
    'overflow',
    /^what overflows/u,
    'Parts outside a turned view are not cut off.',
    'Phần tràn ra khỏi khung đã xoay không bị cắt.',
  ],
  [
    'slanted',
    /^a slanted picture/u,
    'A slanted picture is drawn upright.',
    'Ảnh bị nghiêng xiên được vẽ thẳng lại.',
  ],
  [
    'unread',
    /^it cannot be (read|used)/u,
    'It cannot be read and is ignored.',
    'Không đọc được nên bỏ qua.',
  ],
  [
    'pictureKind',
    /^only embedded PNG/u,
    'Only PNG, JPEG and WebP pictures inside the file are imported.',
    'Chỉ nhập ảnh PNG, JPEG và WebP nằm trong tệp.',
  ],
  [
    'pictureLarge',
    /picture is larger than 16 MB/u,
    'The picture is larger than 16 MB.',
    'Ảnh lớn hơn 16 MB.',
  ],
  [
    'pictureRoom',
    /(would pass 32 MB|pictures and fonts$)/u,
    'The design has no room for more pictures.',
    'Bản thiết kế không còn chỗ cho thêm ảnh.',
  ],
  [
    'pictureBroken',
    /(picture|base64|it has no size)/u,
    'This picture cannot be read.',
    'Không đọc được ảnh này.',
  ],
];

/** Why nothing at all was imported. */
const REFUSALS: readonly Words[] = [
  [
    'atRules',
    /at-rules/u,
    'Its style sheet uses @ rules (such as @import), which are not accepted. Remove them and export the file again.',
    'Bảng kiểu của tệp dùng quy tắc @ (như @import), không được chấp nhận. Hãy bỏ chúng rồi xuất lại tệp.',
  ],
  [
    'outside',
    /outside itself/u,
    'It links to something outside the file. Embed the pictures, remove web links and try again.',
    'Tệp liên kết tới thứ nằm ngoài tệp. Hãy nhúng ảnh vào, bỏ liên kết web rồi thử lại.',
  ],
  [
    'xml',
    /(document types|processing instructions|entity)/u,
    'It uses XML features that are not accepted. Export it again as a plain SVG.',
    'Tệp dùng tính năng XML không được chấp nhận. Hãy xuất lại dưới dạng SVG thuần.',
  ],
  ['encoding', /not UTF-8/u, 'It is not saved as UTF-8 text.', 'Tệp không được lưu dạng UTF-8.'],
  ['svgLarge', /an SVG may be at most/u, 'It is larger than 4 MB.', 'Tệp lớn hơn 4 MB.'],
  [
    'assets',
    /holds at most \d+ pictures and fonts/u,
    'The design already holds as many pictures and fonts as it can. Remove some first.',
    'Bản thiết kế đã chứa tối đa số ảnh và phông chữ. Hãy bỏ bớt trước.',
  ],
  [
    'assetBytes',
    /would pass 32 MB/u,
    'The pictures and fonts of this design would pass 32 MB. Use smaller pictures.',
    'Ảnh và phông chữ của bản thiết kế sẽ vượt 32 MB. Hãy dùng ảnh nhỏ hơn.',
  ],
  [
    'layers',
    /holds at most \d+ layers/u,
    'The design would have too many layers.',
    'Bản thiết kế sẽ có quá nhiều lớp.',
  ],
  [
    'values',
    /too many values/u,
    'The design would hold more than 2,000,000 values. Simplify it or split it in two.',
    'Bản thiết kế sẽ có hơn 2.000.000 giá trị. Hãy làm gọn hoặc tách làm hai.',
  ],
  [
    'complex',
    /(more than|nest|too many attributes|too far|repeats|coordinate limit|further apart)/u,
    'The drawing is too complex or too large to import. Simplify it in the other program.',
    'Hình quá phức tạp hoặc quá lớn để nhập. Hãy đơn giản hóa trong chương trình kia.',
  ],
  [
    'notSvg',
    /(not an SVG|nothing in the file)/u,
    'It is not an SVG, or nothing in it can be drawn.',
    'Đây không phải SVG, hoặc không có gì trong đó vẽ được.',
  ],
  ['bigPicture', /larger than 16 MB/u, 'The picture is larger than 16 MB.', 'Ảnh lớn hơn 16 MB.'],
  [
    'pictureKind',
    /only PNG, JPEG/u,
    'Only PNG, JPEG and WebP pictures can be used.',
    'Chỉ dùng được ảnh PNG, JPEG và WebP.',
  ],
  ['animated', /animated/u, 'Animated pictures are not supported.', 'Chưa hỗ trợ ảnh động.'],
  [
    'pictureSize',
    /(64 megapixels|16384|megapixel|on a side)/u,
    'The picture is wider or taller than 16384 px, or larger than 64 megapixels.',
    'Ảnh rộng hoặc cao hơn 16384 px, hoặc lớn hơn 64 megapixel.',
  ],
  [
    'corrupt',
    /(headers cannot be read|has no size)/u,
    'The picture file is damaged.',
    'Tệp ảnh bị hỏng.',
  ],
];

const GENERAL_NOTE: Words = [
  'other',
  /(?:)/u,
  'This part was left out or changed.',
  'Phần này đã bị bỏ qua hoặc thay đổi.',
];
const GENERAL_REFUSAL: Words = [
  'refused',
  /(?:)/u,
  'The file cannot be read.',
  'Không đọc được tệp.',
];
const FALLBACK = /; its fallback is used$/u;

const find = (list: readonly Words[], text: string, general: Words): Words =>
  list.find(([, pattern]) => pattern.test(text)) ?? general;

/** The message key of a report entry's reason, without the feature prefix. */
export const noteKey = (reason: string): string =>
  `note.${find(NOTES, reason.replace(FALLBACK, ''), GENERAL_NOTE)[0]}`;

/** The message key of why a file was refused. */
export const refusalKey = (message: string): string =>
  `no.${find(REFUSALS, message, GENERAL_REFUSAL)[0]}`;

const KEPT: ReadonlyArray<readonly [key: string, pattern: RegExp, en: string, vi: string]> = [
  [
    'spread',
    /shadow spread above (\d+)/u,
    'A shadow spreads more than {name} px and is drawn at that.',
    'Bóng lan quá {name} px nên được vẽ ở mức đó.',
  ],
  [
    'slits',
    /may show slits/u,
    'The shadow may show thin gaps where the outline crosses itself.',
    'Bóng có thể hở khe mảnh ở chỗ nét tự cắt.',
  ],
  [
    'token',
    /token "(.*)" has no value/u,
    'The shared value “{name}” is missing, so it is not used.',
    'Thiếu giá trị dùng chung “{name}” nên không áp dụng.',
  ],
  [
    'type',
    /unknown layer type "(.*)"/u,
    'This version does not know the layer type “{name}”.',
    'Phiên bản này không biết loại lớp “{name}”.',
  ],
  [
    'colour',
    /not a hex colour/u,
    'A colour cannot be read and is not painted.',
    'Không đọc được một màu nên không tô.',
  ],
  [
    'paint',
    /paint kind/u,
    'A kind of paint from a newer version is not drawn.',
    'Không vẽ được một kiểu tô của phiên bản mới hơn.',
  ],
  [
    'field',
    /([A-Za-z]+)(?:\[\d+\])?$/u,
    '“{name}” is kept in the file but not drawn.',
    '“{name}” được giữ trong tệp nhưng không vẽ.',
  ],
];

/** The message, and the name in it, for one thing a layer keeps but does not draw. */
export function keptWords(what: string): { key: string; name: string } {
  for (const [key, pattern] of KEPT) {
    const found = pattern.exec(what);
    if (found) return { key: `kept.${key}`, name: found[1] ?? '' };
  }
  return { key: 'kept.field', name: what };
}

/** Every message above, as the language tables hold them. */
export const IMPORT_WORDS: Record<string, [string, string]> = Object.fromEntries([
  ...[...NOTES, GENERAL_NOTE].map(([key, , en, vi]) => [`note.${key}`, [en, vi]]),
  ...[...REFUSALS, GENERAL_REFUSAL].map(([key, , en, vi]) => [`no.${key}`, [en, vi]]),
  ...KEPT.map(([key, , en, vi]) => [`kept.${key}`, [en, vi]]),
]);
