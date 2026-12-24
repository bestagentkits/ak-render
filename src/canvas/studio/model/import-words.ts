/**
 * What the picture and SVG importer says, in plain words and both languages.
 * The engine writes English for developers; each pattern here turns one of its
 * sentences into what a person can act on. A sentence no pattern knows gets the
 * general one, so nothing technical or untranslated reaches the page.
 */

type Words = readonly [key: string, pattern: RegExp, en: string, vi: string];

/** Why one part of an SVG file was left out or changed. */
const NOTES: ReadonlyArray<readonly [key: string, pattern: RegExp]> = [
  ['script', /^(scripts|event handlers|embedded markup)/u],
  ['effects', /^(masks|clipping paths|filters|patterns|markers) are not supported/u],
  ['layerEffect', /^not supported, so the layer is drawn/u],
  ['text', /^text is not imported/u],
  ['motion', /^animation/u],
  ['css', /^(only plain CSS|only tag, class|this style property)/u],
  ['attribute', /^this (attribute is not applied|element is not supported)/u],
  ['long', /^the value is too long/u],
  ['black', /^no colour is set/u],
  ['label', /^layers have no accessible name; it is only kept/u],
  ['noLabel', /^layers have no accessible name/u],
  ['colour', /^this colour cannot be read/u],
  ['reference', /^only gradients can be referred to/u],
  [
    'gradient',
    /(gradient|its stops|focal point|box ellipse|without width or height has no box|last colour fills|is shortened)/u,
  ],
  [
    'stroke',
    /(stroke|miter|join is used|line is solid|dashes|strokes are drawn|its first .* lengths)/u,
  ],
  ['shadow', /^a drawn shadow/u],
  ['link', /^the link is removed/u],
  ['use', /^(it refers to itself|its target is missing)/u],
  ['partial', /(partway|nothing to draw)/u],
  ['transform', /(cannot be read and is left out|not finite|transform on the root)/u],
  ['size', /^the file gives no size/u],
  ['overflow', /^what overflows/u],
  ['slanted', /^a slanted picture/u],
  ['unread', /^it cannot be (read|used)/u],
  ['pictureKind', /^only embedded PNG/u],
  ['pictureLarge', /picture is larger than 16 MB/u],
  ['pictureRoom', /(would pass 32 MB|pictures and fonts$)/u],
  ['pictureBroken', /(picture|base64|it has no size)/u],
];

/**
 * What happened to the parts of one kind: English for one and for several, and
 * Vietnamese, which counts either way.
 */
const COUNTED: Record<string, readonly [one: string, many: string, vi: string]> = {
  script: [
    '1 script or embedded web part was removed.',
    '{count} scripts or embedded web parts were removed.',
    '{count} mã lệnh hoặc nội dung web nhúng đã bị bỏ.',
  ],
  effects: [
    '1 mask, clip, filter, pattern or marker was left out.',
    '{count} masks, clips, filters, patterns or markers were left out.',
    '{count} mặt nạ, vùng cắt, bộ lọc, hoa văn hoặc đầu mũi tên đã bị bỏ qua.',
  ],
  layerEffect: [
    '1 effect was left out, so the layer is drawn without it.',
    '{count} effects were left out, so the layers are drawn without them.',
    '{count} hiệu ứng đã bị bỏ qua, lớp được vẽ mà không có chúng.',
  ],
  text: [
    '1 piece of text was left out. Turn text into outlines in the other program first.',
    '{count} pieces of text were left out. Turn text into outlines in the other program first.',
    '{count} đoạn chữ đã bị bỏ qua. Hãy chuyển chữ thành đường nét trong chương trình kia trước.',
  ],
  motion: [
    '1 animation was left out.',
    '{count} animations were left out.',
    '{count} chuyển động đã bị bỏ qua.',
  ],
  css: [
    '1 style rule was not applied.',
    '{count} style rules were not applied.',
    '{count} quy tắc kiểu không được áp dụng.',
  ],
  attribute: [
    '1 unsupported setting or element was left out.',
    '{count} unsupported settings or elements were left out.',
    '{count} thiết lập hoặc phần tử chưa hỗ trợ đã bị bỏ qua.',
  ],
  long: [
    '1 value was too long and was ignored.',
    '{count} values were too long and were ignored.',
    '{count} giá trị quá dài đã bị bỏ qua.',
  ],
  black: [
    '1 shape had no colour and is drawn black.',
    '{count} shapes had no colour and are drawn black.',
    '{count} hình không có màu nên được vẽ màu đen.',
  ],
  label: [
    '1 title is only a layer name, as only pictures can have a description.',
    '{count} titles are only layer names, as only pictures can have a description.',
    '{count} tiêu đề chỉ dùng làm tên lớp, vì chỉ ảnh mới có mô tả.',
  ],
  noLabel: [
    '1 description was not kept, as only pictures can have one.',
    '{count} descriptions were not kept, as only pictures can have one.',
    '{count} mô tả không được giữ, vì chỉ ảnh mới có mô tả.',
  ],
  colour: [
    '1 colour could not be read and was not painted.',
    '{count} colours could not be read and were not painted.',
    '{count} màu không đọc được nên không tô.',
  ],
  reference: [
    '1 reused paint was left out, as only gradients can be reused.',
    '{count} reused paints were left out, as only gradients can be reused.',
    '{count} kiểu tô dùng lại đã bị bỏ qua, vì chỉ dải màu chuyển mới dùng lại được.',
  ],
  gradient: [
    '1 colour gradient was simplified and may look a little different.',
    '{count} colour gradients were simplified and may look a little different.',
    '{count} dải màu chuyển được đơn giản hóa và có thể hơi khác.',
  ],
  stroke: [
    '1 outline style was simplified and may look a little different.',
    '{count} outline styles were simplified and may look a little different.',
    '{count} kiểu nét viền được đơn giản hóa và có thể hơi khác.',
  ],
  shadow: [
    '1 drawn shadow was lost, as it cannot be read back.',
    '{count} drawn shadows were lost, as they cannot be read back.',
    '{count} bóng đổ đã vẽ bị mất vì không đọc lại được.',
  ],
  link: [
    '1 link was removed; its content is kept.',
    '{count} links were removed; their content is kept.',
    '{count} liên kết đã bị bỏ, nội dung vẫn được giữ.',
  ],
  use: [
    '1 reused part was missing and was left out.',
    '{count} reused parts were missing and were left out.',
    '{count} phần dùng lại bị thiếu nên đã bỏ qua.',
  ],
  partial: [
    '1 piece of wrong or empty drawing data was left out.',
    '{count} pieces of wrong or empty drawing data were left out.',
    '{count} phần dữ liệu hình bị sai hoặc trống đã bị bỏ qua.',
  ],
  transform: [
    '1 position or turn could not be read and was not applied.',
    '{count} positions or turns could not be read and were not applied.',
    '{count} phép đặt vị trí hoặc xoay không đọc được nên không áp dụng.',
  ],
  size: [
    'The file gives no size, so 300 × 150 is used.',
    'The file gives no size, so 300 × 150 is used.',
    'Tệp không ghi kích thước nên dùng 300 × 150.',
  ],
  overflow: [
    '1 part outside a turned view was not cut off.',
    '{count} parts outside turned views were not cut off.',
    '{count} phần tràn ra khỏi khung đã xoay không bị cắt.',
  ],
  slanted: [
    '1 slanted picture is drawn upright.',
    '{count} slanted pictures are drawn upright.',
    '{count} ảnh bị nghiêng xiên được vẽ thẳng lại.',
  ],
  unread: [
    '1 value could not be read and was ignored.',
    '{count} values could not be read and were ignored.',
    '{count} giá trị không đọc được nên bỏ qua.',
  ],
  pictureKind: [
    '1 picture was left out: only PNG, JPEG and WebP inside the file are imported.',
    '{count} pictures were left out: only PNG, JPEG and WebP inside the file are imported.',
    '{count} ảnh đã bị bỏ qua: chỉ nhập ảnh PNG, JPEG và WebP nằm trong tệp.',
  ],
  pictureLarge: [
    '1 picture over 16 MB was left out.',
    '{count} pictures over 16 MB were left out.',
    '{count} ảnh lớn hơn 16 MB đã bị bỏ qua.',
  ],
  pictureRoom: [
    '1 picture was left out, as the design has no room for more.',
    '{count} pictures were left out, as the design has no room for more.',
    '{count} ảnh đã bị bỏ qua vì bản thiết kế không còn chỗ.',
  ],
  pictureBroken: [
    '1 picture could not be read.',
    '{count} pictures could not be read.',
    '{count} ảnh không đọc được.',
  ],
  other: [
    '1 other part was left out or changed.',
    '{count} other parts were left out or changed.',
    '{count} phần khác đã bị bỏ qua hoặc thay đổi.',
  ],
};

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

const GENERAL_REFUSAL: Words = [
  'refused',
  /(?:)/u,
  'The file cannot be read.',
  'Không đọc được tệp.',
];
const FALLBACK = /; its fallback is used$/u;

const find = (list: readonly Words[], text: string, general: Words): Words =>
  list.find(([, pattern]) => pattern.test(text)) ?? general;

/** Which kind of report entry a reason is, without the feature prefix. */
export const noteKey = (reason: string): string =>
  `note.${NOTES.find(([, pattern]) => pattern.test(reason.replace(FALLBACK, '')))?.[0] ?? 'other'}`;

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
  ...Object.entries(COUNTED).flatMap(([key, [one, many, vi]]) => [
    [`note.${key}`, [many, vi]],
    [`one.${key}`, [one, vi.replace('{count}', '1')]],
  ]),
  ...[...REFUSALS, GENERAL_REFUSAL].map(([key, , en, vi]) => [`no.${key}`, [en, vi]]),
  ...KEPT.map(([key, , en, vi]) => [`kept.${key}`, [en, vi]]),
]);
