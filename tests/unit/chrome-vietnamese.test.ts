import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createModelResolver } from '../../src/assets/model-assets.js';
import {
  localizeThreeRuntime,
  VIETNAMESE_RUNTIME_WORDS,
} from '../../src/blocks/three/runtime-marks.js';
import { THREE_RUNTIME } from '../../src/blocks/three/three-runtime.generated.js';
import { numberMarks } from '../../src/data/number-marks.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { DECK_RUNTIME } from '../../src/deck/html/runtime.js';
import { controller } from '../../src/deck/phone/controller.js';
import { hostControls } from '../../src/deck/phone/host.js';
import { compileConsole } from '../../src/deck/presenter/compile-presenter.js';
import { presenterRuntime } from '../../src/deck/presenter/presenter-runtime.js';
import { DIAGRAM_MOTION_RUNTIME } from '../../src/motion/diagram-motion.js';
import { localizeChromeRuntime } from '../../src/render/chrome-runtime.js';
import { chromeFor } from '../../src/render/chrome-strings.js';
import { DIAGRAM_VIEWER_RUNTIME } from '../../src/render/diagram-viewer.js';
import { LIVE_MEDIA_RUNTIME } from '../../src/render/live-media-runtime.js';
import { compile } from '../../src/render/render.js';
import { gridDiagramAdapter } from './support/grid-diagram-adapter.js';

/** The text a reader or a screen reader gets, without the sheets and the scripts. */
const markup = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gu, '');

const modelResolver = createModelResolver(
  fileURLToPath(new URL('../../fixtures/3d', import.meta.url)),
);

const page = (locale: string, blocks: unknown[], extra: Record<string, unknown> = {}) =>
  compile(
    { akRender: '1', meta: { title: 'Trang', locale }, ...extra, blocks },
    { modelResolver, diagramAdapter: gridDiagramAdapter() },
  ).html;

const FLOW = {
  components: [
    { id: 'a', label: 'Nhận' },
    { id: 'b', label: 'Gửi' },
  ],
  connections: [{ from: 'a', to: 'b' }],
};

const ramp = (length: number) => {
  const values = Array.from({ length }, (_, i) => i);
  return { x: values, y: values, z: values };
};

/** Each block with the words the compiler writes for it. Authored words are Vietnamese. */
const BLOCKS: { name: string; block: unknown; english: string[] }[] = [
  {
    name: 'data table',
    block: {
      type: 'data-table',
      columns: [{ key: 'ten', label: 'Tên' }],
      data: Array.from({ length: 12 }, (_, i) => ({ ten: `Mục ${i}` })),
    },
    english: ['Search rows', 'Search table', '12 rows', 'No rows match the search.'],
  },
  {
    name: 'empty data table',
    block: {
      type: 'data-table',
      columns: [{ key: 'ten', label: 'Tên' }],
      data: [{ ten: 'Một' }],
      transform: { filter: [{ field: 'ten', equals: 'Hai' }] },
    },
    english: ['No rows.'],
  },
  {
    name: 'rollup row',
    block: {
      type: 'data-table',
      columns: [
        { key: 'ten', label: 'Tên' },
        { key: 'so', label: 'Số', type: 'number' },
      ],
      data: [{ ten: 'Một', so: 1 }],
      transform: { rollup: { fields: ['so'] } },
    },
    english: ['>Total<'],
  },
  {
    name: 'diagram panel',
    block: { type: 'diagram-panel', spec: FLOW },
    english: ['then to ', 'Text description', 'Find a node', 'Zoom in', 'Zoom out', 'Actual size'],
  },
  {
    name: 'progress',
    block: { type: 'progress', label: 'Đã xong', value: 12, max: 20 },
    english: ['12 of 20'],
  },
  {
    name: 'code review',
    block: {
      type: 'code-review',
      items: [
        { kind: 'good', title: 'Một', text: 'Ổn' },
        { kind: 'concern', title: 'Hai', text: 'Cần xem' },
        { kind: 'question', title: 'Ba', text: 'Vì sao' },
      ],
    },
    english: ['>good<', '>concern<', '>question<'],
  },
  {
    name: 'api endpoint',
    block: {
      type: 'api-endpoint',
      method: 'GET',
      path: '/muc',
      params: [{ name: 'ma', in: 'query', type: 'string', required: true }],
      responses: [{ status: 200, description: 'Xong', code: '{}' }],
    },
    english: ['>required<', '200 response'],
  },
  {
    name: 'schema viewer',
    block: { type: 'schema-viewer', fields: [{ path: 'ma', type: 'string', required: true }] },
    english: ['>required<'],
  },
  {
    name: 'attachment',
    block: { type: 'attachment', src: 'https://example.com/tai-lieu' },
    english: ['>FILE<'],
  },
  {
    name: 'globe',
    block: {
      type: 'globe-3d',
      summary: 'Các điểm',
      markers: Array.from({ length: 30 }, (_, i) => ({
        id: `m${i}`,
        label: `Điểm ${i}`,
        lat: -10 - i,
        lon: -100 + i,
        value: i,
      })),
      arcs: [{ from: 'm0', to: 'm1' }],
    },
    english: ['>Place', 'Latitude', 'Longitude', '>From<', '>To<', 'Distance', ' more row', '° S'],
  },
  {
    name: 'bars',
    block: {
      type: 'bars-3d',
      summary: 'Doanh số',
      mode: 'stacked',
      categories: [{ id: 'q1', label: 'Quý 1' }],
      series: [{ id: 's', label: 'Bán' }],
      values: [[5]],
    },
    english: ['>All<', '"Series"', '>Category<', '>Total<'],
  },
  {
    name: 'network',
    block: {
      type: 'network-3d',
      summary: 'Liên kết',
      directed: true,
      filterBind: 'state.nhom',
      groups: [{ id: 'g', label: 'Lõi' }],
      nodes: [
        { id: 'a', label: 'Nhận', group: 'g' },
        { id: 'b', label: 'Gửi', group: 'g' },
      ],
      edges: [{ from: 'a', to: 'b' }],
    },
    english: [
      '>All<',
      '"Groups"',
      '>Node<',
      '>Group<',
      '>Links<',
      '>Links to<',
      '>Linked from<',
      'Nodes and links',
      '2 nodes, 1 links',
    ],
  },
  {
    name: 'particles',
    block: { type: 'particles-3d', summary: 'Sao', preset: 'galaxy', count: 1500 },
    english: ['Galaxy', 'particles ·', '· seed '],
  },
  {
    name: 'point cloud',
    block: {
      type: 'point-cloud-3d',
      summary: 'Đám mây',
      data: ramp(150),
      axes: { x: { label: 'X', max: 20 }, y: { label: 'Y' }, z: { label: 'Z' } },
    },
    english: [
      'Height: ',
      'outside the clip box',
      'No point selected',
      '>Column<',
      '>Min<',
      '>Max<',
      '>Mean<',
      '>Point<',
      '>clipped<',
      'points, in data order',
    ],
  },
  {
    name: 'short point cloud',
    block: { type: 'point-cloud-3d', summary: 'Đám mây', data: ramp(30) },
    english: ['All 30 points'],
  },
  {
    name: 'scatter',
    block: {
      type: 'scatter-3d',
      summary: 'Các điểm',
      axes: { x: { label: 'A', max: 2 }, y: { label: 'B' }, z: { label: 'C' } },
      data: {
        x: [1, 3],
        y: [1, 2],
        z: [1, 2],
        size: [1, 2],
        value: [1, 2],
      },
    },
    english: [
      '>Point<',
      '>Size<',
      '>Value<',
      '>clipped<',
      'outside the axis bounds',
      'points plotted',
      'Data: 2 points',
    ],
  },
  {
    name: 'shader',
    block: {
      type: 'shader-3d',
      summary: 'Bề mặt',
      preset: 'noise',
      shape: 'sphere',
      post: ['none'],
      controls: ['preset', 'intensity', 'scale', 'progress', 'speed'],
    },
    english: [
      '>Noise<',
      'Sphere',
      'no post-processing',
      '· seed ',
      'Effect preset',
      '>Dissolve<',
      '>Intensity<',
      '>Scale<',
      '>Progress<',
      '>Speed<',
    ],
  },
  {
    name: 'terrain',
    block: {
      type: 'terrain-3d',
      summary: 'Địa hình',
      heights: [
        [0, 10, 20],
        [5, 40, 25],
        [0, 15, 90],
      ],
      annotations: [{ id: 'dinh', label: 'Đỉnh', at: [0.5, 0.5] }],
    },
    english: ['Elevation ', 'contours', ' samples', 'Colour scale', '"Places"'],
  },
  {
    name: 'timeline',
    block: {
      type: 'timeline-3d',
      summary: 'Lộ trình',
      milestones: [
        { id: 'a', label: 'Khởi công' },
        { id: 'b', label: 'Bàn giao' },
      ],
    },
    english: [
      '1 of 2: ',
      'Milestone navigation',
      'Previous milestone',
      'Next milestone',
      '>Prev<',
      '>Next<',
      '>Overview<',
      '"Milestones"',
    ],
  },
  {
    name: 'product',
    block: {
      type: 'product-3d',
      summary: 'Loa',
      parts: [{ id: 'than', shape: 'box' }],
      variants: [
        { id: 'den', label: 'Đen' },
        { id: 'go', label: 'Gỗ' },
      ],
    },
    english: ['>Finish<', '>Finishes<', '"View"', 'Exploded view', 'Reset view'],
  },
  {
    name: 'model',
    block: {
      type: 'model-3d',
      summary: 'Thùng hàng',
      src: 'models/crate.glb',
    },
    english: ['>Animation<', '>Finish<'],
  },
  {
    name: 'morph',
    block: {
      type: 'morph-3d',
      summary: 'Hình khối',
      targets: [
        { id: 'cau', label: 'Cầu', shape: 'sphere' },
        { id: 'hop', label: 'Hộp', shape: 'cube' },
      ],
    },
    english: ['"Shapes"'],
  },
];

describe.each(BLOCKS)('the words of a $name block', ({ block, english }) => {
  it('are English on an English page and none of them on a Vietnamese one', () => {
    const en = markup(page('en', [block]));
    const vi = markup(page('vi', [block]));
    for (const phrase of english) {
      expect(en, `${phrase} is an English page's wording`).toContain(phrase);
      expect(vi, phrase).not.toContain(phrase);
    }
  });
});

describe('the section tab of the drafting skin', () => {
  it('numbers its sections in the page language', () => {
    const blocks = [{ type: 'section', title: 'Một', blocks: [{ type: 'text', text: 'A' }] }];
    const theme = { theme: { preset: 'blueprint' } };
    expect(page('en', blocks, theme)).toContain('content:"SEC. "');
    expect(page('vi', blocks, theme)).toContain('content:"MỤC "');
    expect(page('vi', blocks, theme)).not.toContain('content:"SEC. "');
  });
});

describe('the words the 3D runtime writes', () => {
  // A rebuilt bundle renames its identifiers; every pattern must still find its words.
  it('are each found in the shipped bundle and swapped on a Vietnamese page', () => {
    for (const [english] of VIETNAMESE_RUNTIME_WORDS) {
      const found =
        typeof english === 'string' ? THREE_RUNTIME.includes(english) : english.test(THREE_RUNTIME);
      expect(found, String(english)).toBe(true);
      if (typeof english !== 'string') english.lastIndex = 0;
    }
    const vietnamese = localizeThreeRuntime(THREE_RUNTIME, numberMarks('vi'));
    for (const [english] of VIETNAMESE_RUNTIME_WORDS) {
      if (typeof english === 'string') expect(vietnamese, english).not.toContain(english);
      else expect(vietnamese.match(english), String(english)).toBeNull();
    }
    expect(() => new Function(vietnamese)).not.toThrow();
    // Another language with other marks keeps the English words.
    expect(localizeThreeRuntime(THREE_RUNTIME, numberMarks('de'))).toContain('"Reset view"');
  });
});

const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';

const deck = (lang: string) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Bản trình bày', lang },
  assets: { anh: { type: 'image/png', data: PIXEL } },
  slides: [
    {
      id: 'mot',
      layout: 'chart',
      notes: 'Ghi chú',
      duration: 60,
      objects: [
        { type: 'text', text: 'Một' },
        {
          type: 'chart',
          chart: 'column',
          categories: ['Quý 1'],
          series: [{ name: 'Thu', values: [4] }],
        },
      ],
    },
    {
      id: 'hai',
      layout: 'title-content',
      objects: [
        { type: 'text', text: 'Hai' },
        { type: 'block', block: { type: 'diagram-panel', spec: FLOW } },
      ],
    },
  ],
});

const DECK_ENGLISH = [
  'Presentation controls',
  'Previous (Left arrow)',
  'Next (Right arrow or Space)',
  'Jump to a slide',
  'Overview (O)',
  'More controls',
  'Autoplay',
  'Black screen',
  'Light or dark',
  'Fullscreen',
  'Keyboard shortcuts',
  'Next step or slide',
  'First or last slide',
  'Screen is black',
  'Slide number',
  'Slide 1 of 2',
  'Go to ',
  'column chart',
  'Chart data',
  '>Series<',
  'then to ',
];

const PRESENTER_ENGLISH = [
  'Presenter: ',
  '>Clock<',
  '>Elapsed<',
  '>Remaining<',
  'Talk length (min)',
  'Current slide',
  'Audience screen is black',
  'Presenter controls',
  'Save timing',
  'Clear ink',
  'Slides here',
  'Audience window',
  'Speaker notes',
];

/** Literals that look like words but are code, or Vietnamese words written without marks. */
const NOT_ENGLISH = new Set([
  'use strict',
  'Backspace',
  'End',
  'Enter',
  'Escape',
  'Home',
  'Shift',
  'Tab',
  'Content-Type',
  'Bearer ',
  'Trang ',
  'Video',
]);

/** String literals that read as English words, short labels and joined fragments included. */
function wordy(code: string): string[] {
  const bare = code.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
  return [...bare.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/gu)]
    .map((match) => match[1] ?? match[2] ?? '')
    .filter((text) => /^[\x20-\x7e]*$/u.test(text) && !NOT_ENGLISH.has(text))
    .filter(
      (text) =>
        /^[A-Z][a-z]+\b/u.test(text) || // a label: 'Pause', 'Zoom '
        /(?:^|\s)[A-Za-z]{2,}[,.]? [A-Za-z]{2,}/u.test(text) || // a sentence
        /^ [a-z]{2,}\b/u.test(text), // a fragment joined to a value: ' outgoing, '
    )
    .filter((text) => !/^[a-z0-9.#[\]:()="\\_-]+(?:, [a-z0-9.#[\]:()="\\_-]+)+$/u.test(text));
}

describe('the runtime scripts of a Vietnamese page', () => {
  it.each([
    ['deck player', () => DECK_RUNTIME],
    ['presenter', () => presenterRuntime(hostControls('k', chromeFor('vi')).runtime)],
    ['phone', () => /<script[^>]*>([\s\S]*?)<\/script>/u.exec(controller('n', 'vi'))?.[1] ?? ''],
    ['diagram viewer', () => DIAGRAM_VIEWER_RUNTIME],
    ['diagram motion', () => DIAGRAM_MOTION_RUNTIME],
    ['media', () => LIVE_MEDIA_RUNTIME],
  ])('keeps no English words in the %s', (_name, script) => {
    const code = localizeChromeRuntime(script(), 'vi');
    expect(code.length).toBeGreaterThan(100);
    expect(wordy(code)).toEqual([]);
  });
});

describe('a deck in Vietnamese', () => {
  it('writes none of the English words of its controls, dialogs and charts', () => {
    const en = markup(compileDeck(deck('en')).html);
    const vi = markup(compileDeck(deck('vi')).html);
    for (const phrase of DECK_ENGLISH) {
      expect(en, `${phrase} is an English deck's wording`).toContain(phrase);
      expect(vi, phrase).not.toContain(phrase);
    }
    // The player's own script writes words too; `markup` drops scripts.
    expect(compileDeck(deck('vi')).html).toContain("'Trang ' + (index + 1)");
  });

  it('writes none on the presenter view and its phone pairing panel', () => {
    const view = (lang: string) =>
      markup(compileConsole(deck(lang), {}, hostControls('k', chromeFor(lang))).html);
    const en = view('en');
    const vi = view('vi');
    for (const phrase of [...PRESENTER_ENGLISH, 'Pair phone', 'Show QR code', 'Approve phone']) {
      expect(en, `${phrase} is an English presenter's wording`).toContain(phrase);
      expect(vi, phrase).not.toContain(phrase);
    }
    const script = compileConsole(deck('vi'), {}, hostControls('k', chromeFor('vi'))).html;
    for (const phrase of ['Tạm dừng', 'Hết bài trình chiếu']) expect(script).toContain(phrase);
  });

  it('writes none on the paired phone', () => {
    const en = controller('n');
    const vi = controller('n', 'vi');
    expect(vi).toContain('<html lang="vi">');
    expect(vi).toContain("pause('Đã ngắt kết nối'");
    for (const phrase of ['Slide remote', 'Connecting to the presenter', 'Slide progress']) {
      expect(en, phrase).toContain(phrase);
      expect(vi, phrase).not.toContain(phrase);
    }
  });
});
