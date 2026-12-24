/** Designs and releases that bring the preview to its less common states. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  type Library,
  packLibrary,
  parseLibrary,
  pinCommand,
} from '../../src/canvas/library/index.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode } from '../../src/design/index.js';
import {
  box,
  design,
  instance,
  library,
  OPTIONS,
  page as onPage,
  run,
  source,
  taken,
} from '../unit/canvas-library-fixture.js';

export interface State {
  /** The design on disk, and the release picked for it. */
  design: DesignDocument;
  next: Library;
}

const face = (folder: string) => {
  const bytes = readFileSync(new URL(`../../assets/fonts/${folder}/latin.woff2`, import.meta.url));
  return {
    mime: 'font/woff2',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    data: bytes.toString('base64'),
    family: 'Library Serif',
    weight: 400,
    fontStyle: 'normal' as const,
  };
};

/** The release brings another file for a face the design has of its own. */
export function fontConflict(): State {
  const next = run(source(), [
    { type: 'setAsset', id: 'face', asset: face('fraunces') },
    { type: 'set', id: 'label', props: { textStyle: { fontFamily: 'Library Serif' } } },
  ]);
  return {
    design: run(onPage(), [{ type: 'setAsset', id: 'mine', asset: face('geist') }]),
    next: library(next, { release: 2 }),
  };
}

/** An instance already keeps as many overrides aside as it may. */
export function orphansFull(): State {
  const many = Array.from({ length: 1000 }, (_, i) => ({
    at: `gone-${i}`,
    override: { text: 'x' },
  }));
  return {
    design: run(onPage(), [
      { type: 'set', id: 'hero', props: { name: 'Khu đầu trang', orphaned: many } },
    ]),
    next: library(run(source(), [{ type: 'delete', id: 'title' }]), { release: 2 }),
  };
}

/** The release no longer has the colour set the design is in. */
export function droppedMode(): State {
  const made = (release: number, mode: string) =>
    library(
      design(
        [
          { id: 'c', type: 'component', ...box(), children: ['s'] },
          {
            id: 's',
            type: 'shape',
            ...box(),
            shape: 'rectangle',
            fills: [{ kind: 'solid', color: { token: 'bg' } }],
          } as DesignNode,
        ],
        ['c'],
        { tokens: { bg: { type: 'color', value: '#ffffff', modes: { [mode]: '#000000' } } } },
      ),
      { release },
    );
  const empty = design(
    [{ id: 'board', type: 'artboard', ...box(0, 0, 400, 300), children: [] }],
    ['board'],
  );
  return {
    design: run(taken(empty, made(1, 'dark')), [
      { type: 'setMode', mode: 'dark' },
      { type: 'insert', parent: 'board', nodes: [instance('i', 'ui:c')] },
    ]),
    next: made(2, 'night'),
  };
}

/** A library that carries another library's component, under that one's terms. */
export function carriedNotices(): State {
  const acme = library(source(), {
    id: 'acme',
    name: 'Acme',
    license: { spdx: 'LicenseRef-Acme', holder: 'Acme' },
  });
  const empty = design([], []);
  const borrowing = run(taken(empty, acme), [
    {
      type: 'insert',
      parent: null,
      nodes: [
        { id: 'hero', type: 'component', name: 'Hero', ...box(), children: ['in'] } as DesignNode,
        instance('in', 'acme:button'),
      ],
    },
  ]);
  const release = (number: number): Library => {
    const packed = packLibrary(borrowing, {
      id: 'ui',
      release: number,
      name: 'Kit',
      license: { spdx: 'MIT', holder: 'Example' },
      components: ['hero'],
    });
    if (!packed.ok) throw new Error(packed.message);
    const parsed = parseLibrary(JSON.stringify(packed.file));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    return parsed.library;
  };
  const board = design(
    [{ id: 'board', type: 'artboard', ...box(0, 0, 400, 300), children: [] }],
    ['board'],
  );
  return {
    design: run(taken(board, release(1)), [
      { type: 'insert', parent: 'board', nodes: [instance('h', 'ui:hero')] },
    ]),
    next: release(2),
  };
}

/**
 * The release needs a number the design keeps out of range, and no longer has a
 * layer that one of the design's own opens.
 */
export function ownNumberOutOfRange(): State {
  const b = box();
  const release = (n: number) =>
    library(
      design(
        [
          { id: 'c', type: 'component', ...b, children: n === 1 ? ['t', 'gone'] : ['t'] },
          {
            id: 't',
            type: 'text',
            ...b,
            text: 'a',
            textStyle:
              n === 1
                ? { fontFamily: 'serif' }
                : { fontFamily: 'serif', fontWeight: { token: 'heavy' } },
          },
          ...(n === 1 ? [{ id: 'gone', type: 'shape', ...b, shape: 'rectangle' }] : []),
        ] as DesignNode[],
        ['c'],
        n === 1 ? {} : { tokens: { heavy: { type: 'number', value: 700 } } },
      ),
      { release: n },
    );
  const board = { id: 'board', type: 'artboard', ...b, width: 800, height: 600, children: [] };
  const empty = design([board as DesignNode], ['board']);
  return {
    design: run(taken(empty, release(1)), [
      { type: 'setToken', name: 'heavy', token: { type: 'number', value: 40000 } },
      {
        type: 'insert',
        parent: 'board',
        nodes: [
          {
            id: 'go',
            type: 'shape',
            ...b,
            shape: 'rectangle',
            links: [{ on: 'click', to: 'ui:gone' }],
          } as DesignNode,
        ],
      },
    ]),
    next: release(2),
  };
}

/** A release of the button library with one thing changed. */
const changed = (command: Command, release = 2) => library(run(source(), [command]), { release });
const recoloured = (release = 2) =>
  changed(
    { type: 'set', id: 'bg', props: { fills: [{ kind: 'solid', color: '#000000' }] } },
    release,
  );
const edited = (design: DesignDocument, command: Command) => run(design, [command]);

/** A release whose button also takes a colour from the design that shows it. */
function needsColour(): Library {
  const packed = packLibrary(
    run(source(), [
      { type: 'setToken', name: 'accent', token: { type: 'color', value: '#111111' } },
      { type: 'set', id: 'bg', props: { fills: [{ kind: 'solid', color: { token: 'accent' } }] } },
    ]),
    { ...OPTIONS, release: 2 },
  );
  if (!packed.ok) throw new Error(packed.message);
  const { accent: _accent, ...tokens } = packed.file.tokens ?? {};
  const parsed = parseLibrary(
    JSON.stringify({ ...packed.file, tokens, requires: [{ name: 'accent', type: 'color' }] }),
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.library;
}

export interface Blocked extends State {
  name: string;
  /** Picked from "Roll back from a file" and not as an update. */
  back?: boolean;
  said: { en: string; vi: string };
}

/** Each refusal a preview in Studio can come to, with the sentence it is told in. */
/** A design with a linked layer under an id the next release brings. */
export function taking(): DesignDocument {
  return edited(
    edited(onPage(), {
      type: 'insert',
      parent: 'board',
      nodes: [
        { id: 'ui:extra', type: 'shape', name: 'Ghi chú', ...box(), shape: 'rectangle' },
      ] as DesignNode[],
    }),
    {
      type: 'insert',
      parent: 'board',
      nodes: [
        {
          id: 'go',
          type: 'shape',
          ...box(),
          shape: 'rectangle',
          links: [{ on: 'click', to: 'ui:extra' }],
        },
      ] as DesignNode[],
    },
  );
}

/** The release that adds a component under the id `extra`. */
export function adding(): Library {
  return library(
    run(source(), [
      {
        type: 'insert',
        parent: null,
        nodes: [{ id: 'extra', type: 'component', ...box(), children: [] } as DesignNode],
      },
    ]),
    { release: 2 },
  );
}

export function refusals(): Blocked[] {
  const pin = pinCommand(onPage(), 'ui', true) as Command;
  const updated = () => taken(onPage(), recoloured());
  return [
    {
      name: 'a pinned library',
      design: edited(onPage(), pin),
      next: recoloured(),
      said: {
        en: 'This library is pinned, so nothing was changed. Use “Unpin” below to go on.',
        vi: 'Thư viện này đang được ghim nên chưa thay đổi gì. Hãy dùng “Bỏ ghim” bên dưới',
      },
    },
    {
      name: 'an older file',
      design: updated(),
      next: library(),
      said: {
        en: 'This file is version 1, older than version 2 in the design. Use “Roll back to this version”',
        vi: 'Tệp này là phiên bản 1, cũ hơn phiên bản 2 trong thiết kế. Hãy dùng “Quay lại phiên bản này”',
      },
    },
    {
      name: 'other content under the same number',
      design: onPage(),
      next: recoloured(1),
      said: {
        en: 'This file has the same version number and different content.',
        vi: 'Tệp này cùng số phiên bản nhưng nội dung khác.',
      },
    },
    {
      name: 'another file than the one held before',
      design: updated(),
      next: recoloured(1),
      back: true,
      said: {
        en: 'This is not the version 1 the design used before. Close this, then use “Roll back from a file…”',
        vi: 'Đây không phải phiên bản 1 mà thiết kế đã dùng trước đó.',
      },
    },
    {
      name: 'a newer file to go back to',
      design: onPage(),
      next: recoloured(),
      back: true,
      said: {
        en: 'This file is not older than version 1 in the design. Close this and use “Preview an update from a file…”',
        vi: 'Tệp này không cũ hơn phiên bản 1 trong thiết kế.',
      },
    },
    {
      name: 'an edit the release would replace',
      design: edited(onPage(), { type: 'set', id: 'ui:bg', props: { name: 'Nền riêng' } }),
      next: recoloured(),
      said: {
        en: 'This would replace your changes to: ',
        vi: 'Thao tác này sẽ ghi đè các thay đổi của bạn ở: ',
      },
    },
    {
      name: 'a locked layer under an id the library uses',
      design: edited(taking(), { type: 'setLocks', id: 'ui:extra', locks: { style: true } }),
      next: adding(),
      said: {
        en: '“Ghi chú” (style). The lock button in Layers lifts only the position lock',
        vi: '“Ghi chú” (kiểu dáng). Nút khóa trong bảng Lớp chỉ mở khóa vị trí',
      },
    },
    {
      name: 'a token the design has as another type',
      design: edited(onPage(), {
        type: 'setToken',
        name: 'accent',
        token: { type: 'number', value: 4 },
      }),
      next: needsColour(),
      said: {
        en: '“accent” is a number token and has to be a colour token',
        vi: '“accent” là token số và cần là token màu',
      },
    },
    {
      name: 'more colour sets than a design holds',
      design: edited(onPage(), {
        type: 'setToken',
        name: 'mine',
        token: {
          type: 'color',
          value: '#ffffff',
          modes: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`m${i}`, '#000000'])),
        },
      }),
      next: library(
        run(source(), [
          {
            type: 'setToken',
            name: 'brand',
            token: { type: 'color', value: '#0a58ca', modes: { extra: '#000000' } },
          },
        ]),
        { release: 2 },
      ),
      said: {
        en: 'The design would have more than 16 colour sets. Ask your agent to remove some',
        vi: 'Thiết kế sẽ có hơn 16 bộ màu. Hãy nhờ trợ lý AI bỏ bớt',
      },
    },
    {
      name: 'a layer of the design under an id the library uses',
      design: taking(),
      next: adding(),
      said: {
        en: 'This library needs IDs that yours hold: “Ghi chú”. “Give them new IDs” changes only those IDs',
        vi: 'Thư viện này cần các ID mà phần của bạn đang giữ: “Ghi chú”. “Cấp ID mới” chỉ đổi các ID đó',
      },
    },
    {
      name: 'a position lock',
      design: edited(onPage(), { type: 'setLocks', id: 'ui:bg', locks: { geometry: true } }),
      next: changed({ type: 'set', id: 'bg', props: { x: 7 } }),
      said: {
        en: '(position and size). Unlock them in Layers',
        vi: '(vị trí và kích thước). Hãy mở khóa trong bảng Lớp',
      },
    },
    {
      name: 'a lock Studio does not lift',
      design: edited(onPage(), { type: 'setLocks', id: 'ui:bg', locks: { style: true } }),
      next: recoloured(),
      said: {
        en: '(style). The lock button in Layers lifts only the position lock',
        vi: '(kiểu dáng). Nút khóa trong bảng Lớp chỉ mở khóa vị trí',
      },
    },
    {
      name: 'a token the design does not have',
      design: onPage(),
      next: needsColour(),
      said: {
        en: 'This version needs tokens the design does not have: “accent” (colour).',
        vi: 'Phiên bản này cần các token mà thiết kế chưa có: “accent” (màu).',
      },
    },
    {
      name: 'a value of the design the release cannot use',
      design: ownNumberOutOfRange().design,
      next: ownNumberOutOfRange().next,
      said: {
        en: 'The new version cannot use your value of: heavy. Tick “Use the library’s values',
        vi: 'Phiên bản mới không dùng được giá trị của bạn ở: heavy.',
      },
    },
  ];
}
