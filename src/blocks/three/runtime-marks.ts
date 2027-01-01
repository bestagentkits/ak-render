/**
 * The figures and words the 3D runtime writes in the page, in the document language.
 *
 * The bundle writes them the English way. A page with other marks ships it with
 * those few expressions rewritten, and a Vietnamese page its words too; an
 * English page ships it untouched.
 */

// biome-ignore-all lint/suspicious/noTemplateCurlyInString: these strings match template literals inside the minified bundle
import { ENGLISH_MARKS, type NumberMarks } from '../../data/number-marks.js';

const ID = String.raw`[\w$]+`;
/** A figure the bundle formats through a helper, such as `${Lo(le)}`. */
const CALL = String.raw`\$\{(${ID}\(${ID}\))\}`;
const LOCALE = String.raw`\.toLocaleString\("en-US"\)\}`;

/**
 * [expression in the minified bundle, the Vietnamese one]. Identifiers change
 * with every build, so a pattern that names one matches any.
 */
export const VIETNAMESE_RUNTIME_WORDS: readonly (readonly [string | RegExp, string])[] = [
  ['`Selected: ', '`Đã chọn: '],
  ['("Selected",', '("Đã chọn",'],
  // Names for a canvas whose block has no caption.
  ['||"3D scene")', '||"Cảnh 3D")'],
  ['||"3D model")', '||"Mô hình 3D")'],
  ['||"Globe")', '||"Quả địa cầu")'],
  ['||"Network")', '||"Mạng lưới")'],
  ['||"Particle effect")', '||"Hiệu ứng hạt")'],
  ['||"3D point cloud")', '||"Đám mây điểm 3D")'],
  ['||"3D scatter")', '||"Biểu đồ phân tán 3D")'],
  ['||"Shader effect")', '||"Hiệu ứng đổ bóng")'],
  ['||"3D text")', '||"Chữ 3D")'],
  // The compass letters of the globe's hover tag.
  ['?"N":"S"', '?"B":"N"'],
  ['?"E":"W"', '?"Đ":"T"'],
  [
    '"This model needs a decoder the page does not include."',
    '"Mô hình này cần bộ giải mã mà trang không kèm theo."',
  ],
  ['"The model could not be loaded."', '"Không tải được mô hình."'],
  // Playback buttons and their names.
  ['?"Play":"Pause"', '?"Phát":"Tạm dừng"'],
  [
    '?"Play the morph timeline":"Pause the morph timeline"',
    '?"Phát chuỗi biến hình":"Tạm dừng chuỗi biến hình"',
  ],
  [
    '?"Play particle motion":"Pause particle motion"',
    '?"Phát chuyển động hạt":"Tạm dừng chuyển động hạt"',
  ],
  [
    '?"Play effect motion":"Pause effect motion"',
    '?"Phát chuyển động hiệu ứng":"Tạm dừng chuyển động hiệu ứng"',
  ],
  ['?"Play the flyover":"Pause the flyover"', '?"Phát cảnh bay":"Tạm dừng cảnh bay"'],
  ['?"Play text motion":"Pause text motion"', '?"Phát chuyển động chữ":"Tạm dừng chuyển động chữ"'],
  [
    '"Speed has no effect while reduced motion is on"',
    '"Tốc độ không đổi gì khi đang giảm chuyển động"',
  ],
  ['`Shape: ', '`Hình: '],
  ['.length} links`', '.length} liên kết`'],
  ['"Reset view"', '"Đặt lại góc nhìn"'],
  // Timeline position, spoken.
  ['`Milestone ', '`Mốc '],
  [new RegExp(String.raw`(\+1\}) of (\$\{${ID}\}: )`, 'g'), '$1 trên $2'],
  // The "Show N more rows" button of a folded table.
  [
    new RegExp(String.raw`\`Show ${CALL} more \$\{${ID}===1\?"row":"rows"\}\``, 'g'),
    '`Hiện thêm ${$1} dòng`',
  ],
  // The point cloud's section control, status line and picked point.
  ['"Cut above"', '"Cắt phía trên"'],
  ['`Hide points above this ', '`Ẩn các điểm cao hơn mức này trên trục '],
  ['"Outside the clip box"', '"Ngoài hộp cắt"'],
  [
    new RegExp(String.raw`\`All ${CALL} points in the clip box drawn\``, 'g'),
    '`Đã vẽ toàn bộ ${$1} điểm trong hộp cắt`',
  ],
  [
    new RegExp(
      String.raw`\`Drawing an even ${CALL} of the ${CALL} points in the clip box \(level of detail(\$\{${ID}<${ID}\?)" for this device":""\}\)\``,
      'g',
    ),
    '`Đang vẽ mẫu đều ${$1} trong số ${$2} điểm của hộp cắt (mức chi tiết$3" cho thiết bị này":""})`',
  ],
  [' outside the box are hidden`', ' điểm ngoài hộp đã bị ẩn`'],
  [
    new RegExp(String.raw`\`the section hides ${CALL} above \$\{`, 'g'),
    '`mặt cắt ẩn ${$1} điểm phía trên ${',
  ],
  // The scatter brush and its status line.
  ['.textContent="Brush"', '.textContent="Chọn vùng"'],
  [
    '"Drag on the plot to select a region (or hold Shift)"',
    '"Kéo trên đồ thị để chọn một vùng (hoặc giữ Shift)"',
  ],
  [
    new RegExp(
      String.raw`\`(\$\{${ID}\.size${LOCALE}) of (\$\{${ID}${LOCALE}) visible points brushed\. Press Escape or click an empty spot to clear\.\``,
      'g',
    ),
    '`Đã chọn $1 trên $2 điểm đang hiện. Nhấn Escape hoặc bấm vào chỗ trống để bỏ chọn.`',
  ],
  [
    new RegExp(
      String.raw`\`(\$\{${ID}${LOCALE}) (\$\{${ID}\}) points shown of (\$\{\(${ID}-${ID}\.size\)${LOCALE}) plotted\.\``,
      'g',
    ),
    '`Đang hiện $1 điểm $2 trên $3 điểm đã vẽ.`',
  ],
];

export function localizeThreeRuntime(bundle: string, marks: NumberMarks): string {
  if (marks === ENGLISH_MARKS) return bundle;
  // Words first: the figure swaps below then reach the sentences too.
  let code = bundle;
  if (marks.language === 'vi')
    for (const [english, vietnamese] of VIETNAMESE_RUNTIME_WORDS)
      code = code.replaceAll(english, vietnamese);
  const group = JSON.stringify(marks.group);
  const decimal = JSON.stringify(marks.decimal);
  const swap = `.replace(/[,.]/g,(c)=>c===","?${group}:${decimal})`;
  const point = `.replace(".",${decimal})`;
  return (
    code
      // The shader slider readout.
      .replace(/=>String\(Number\([\w$]+\.toFixed\(2\)\)\)/g, (shown) => `${shown}${point}`)
      // The "Show N more rows" count of a folded table.
      .replace(
        /(\.replace\(\/\\B\(\?=\(\\d\{3\}\)\+\(\?!\\d\)\)\/g,)","\)/g,
        (_, head) => `${head}${group})`,
      )
      // Point counts in the scatter and point-cloud status lines.
      .replaceAll('.toLocaleString("en-US")', () => `.toLocaleString("en-US")${swap}`)
      // The point-cloud section height.
      .replace(/\.toFixed\((\w+)\)\}(?=\$\{)/g, (_, digits) => `.toFixed(${digits})${point}}`)
      // The point-cloud tick decimals that height is rounded to.
      .replace(/\.split\("\."\)\[1\]/g, () => `.split(${decimal})[1]`)
      // A point's values in the point-cloud tooltip and selection.
      .replace(
        /\[\w+\[\w+\],\w+\[\w+\],\w+\[\w+\],\.\.\.\w+\?\[\w+\[\w+\]\]:\[\]\]/g,
        (values) => `${values}.map((n)=>String(n)${point})`,
      )
      // The coordinates in the globe's hover tag.
      .replace(/\.toFixed\(2\)\}(?=°)/g, () => `.toFixed(2)${point}}`)
  );
}
