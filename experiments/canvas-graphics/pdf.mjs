import { deflateSync } from 'node:zlib';
import { shelfOf, shelve } from '../../dist/canvas/image/edit.js';
import { crc32 } from '../../dist/canvas/io/zip.js';
import { apply, isNodeId, multiply, nodeOf } from '../../dist/design/index.js';
import { requireInput as check, pathBox } from './geometry.mjs';
import { commit } from './graphics.mjs';
import { Literal, readPdf, Tokens } from './pdf-reader.mjs';

function chunk(type, data) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(type, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), data.length + 8);
  return result;
}
function png({ width, height, payload }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = width * 3;
  const rgb = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++)
    payload.copy(rgb, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rgb)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const paint = (color) => ({ kind: 'solid', color });
function rgb(channels) {
  check(
    channels.every((n) => n >= 0 && n <= 1),
    'Invalid PDF color',
  );
  return `#${channels
    .map((n) =>
      Math.round(n * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

function draw(page, add, picture) {
  const stream = new Tokens(page.content);
  const stack = [];
  let state = {
    matrix: [1, 0, 0, -1, 0, page.height],
    width: 1,
    fill: '#000000',
    stroke: '#000000',
  };
  let text;
  const args = [];
  const parts = [];
  const point = (x, y) => apply(state.matrix, { x, y });
  let count = 0;
  const numbers = (n) => {
    check(args.length === n && args.every(Number.isFinite), 'Wrong PDF operator operands');
    return args;
  };
  const line = (p) => {
    check(++count <= 10000, 'Too many PDF path points');
    const part = parts.at(-1);
    check(part && !part.closed, 'No open PDF path');
    part.points.push(p);
  };
  const start = (p) => {
    parts.push({ closed: false, points: [] });
    line(p);
  };
  const close = () => {
    check(parts.at(-1)?.points.length >= 2 && !parts.at(-1).closed, 'Expected an open PDF path');
    parts.at(-1).closed = true;
  };
  const rectangle = (x, y, w, h) => {
    start(point(x, y));
    line(point(x + w, y));
    line(point(x + w, y + h));
    line(point(x, y + h));
    close();
  };
  const upright = () => {
    const [a, b, c, d] = state.matrix;
    check(
      a > 0 && b === 0 && c === 0 && d < 0,
      'Skewed, flipped or rotated text and images are unsupported',
    );
    return [a, -d];
  };
  const finish = (op) => {
    const fill = op !== 'S';
    const stroke = op !== 'f' && op !== 'f*';
    check(parts.length && parts.every((part) => part.points.length >= 2), 'Empty PDF path');
    const style = {};
    if (fill) style.fills = [paint(state.fill)];
    if (stroke) {
      const [a, b, c, d] = state.matrix;
      const scale = Math.hypot(a, b);
      check(
        Math.abs(scale - Math.hypot(c, d)) < 1e-8 && Math.abs(a * c + b * d) < 1e-8 && scale > 0,
        'Nonuniform PDF stroke',
      );
      style.strokes = [{ paint: paint(state.stroke), width: state.width * scale }];
    }
    add(
      {
        type: 'path',
        ...pathBox(parts),
        fillRule: op.endsWith('*') ? 'evenodd' : 'nonzero',
        ...style,
      },
      'outlined',
      'PDF geometry retained as a path. Stroke joins use native miter limits.',
    );
    parts.length = 0;
  };
  for (let token = stream.next(); token !== undefined; token = stream.next()) {
    if (typeof token !== 'string' || token.startsWith('/')) {
      check(args.length < 6, 'Excess PDF operands');
      args.push(token);
      continue;
    }
    const op = token;
    if (text) {
      if (op === 'Tf') {
        check(
          args.length === 2 && page.fonts.has(args[0]) && Number.isFinite(args[1]) && args[1] > 0,
          'Unsupported font or size',
        );
        text.size = args[1];
      } else if (op === 'Td' || op === 'Tm') {
        check(!text.position, 'Use one text position per literal');
        if (op === 'Tm') {
          const [a, b, c, d] = numbers(6);
          check(
            a === 1 && b === 0 && c === 0 && d === 1,
            'Only translation text matrices are supported',
          );
        } else numbers(2);
        text.position = point(args.at(-2), args.at(-1));
      } else if (op === 'Tj') {
        check(
          args.length === 1 &&
            args[0] instanceof Literal &&
            args[0].text.length &&
            text.size &&
            text.position &&
            !text.used,
          'Expected positioned literal text',
        );
        const [sx, sy] = upright();
        check(sx === sy, 'Nonuniform text scaling');
        const size = text.size * sx;
        const { x, y } = text.position;
        add(
          {
            type: 'text',
            x,
            y: y - size,
            width: Math.max(size, args[0].text.length * size * 1.1),
            height: size * 1.5,
            text: args[0].text,
            textStyle: { fontSize: size, color: state.fill },
          },
          'editable',
          'Printable text retained. Bundled font replaces Helvetica. Baseline and spacing are approximate.',
        );
        text.used = true;
      } else {
        numbers(0);
        check(op === 'ET' && text.used, 'Unsupported or incomplete text object');
        text = undefined;
      }
    } else if (op === 'm') start(point(...numbers(2)));
    else if (op === 'l') line(point(...numbers(2)));
    else if (op === 'c') {
      const [a, b, c, d, e, f] = numbers(6);
      const previous = parts.at(-1)?.points.at(-1);
      check(previous, 'Missing cubic start');
      previous.out = point(a, b);
      line({ ...point(e, f), in: point(c, d) });
    } else if (op === 'h') {
      numbers(0);
      close();
    } else if (op === 're') rectangle(...numbers(4));
    else if (['f', 'f*', 'S', 'B', 'B*'].includes(op)) {
      numbers(0);
      finish(op);
    } else {
      check(!parts.length, 'Unexpected operator inside a path');
      if (op === 'q') {
        numbers(0);
        check(stack.length < 16, 'PDF state depth');
        stack.push({ ...state });
      } else if (op === 'Q') {
        numbers(0);
        check(stack.length, 'Unbalanced PDF state');
        state = stack.pop();
      } else if (op === 'cm') {
        const m = multiply(state.matrix, numbers(6));
        check(
          m.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e6) &&
            Math.abs(m[0] * m[3] - m[1] * m[2]) >= 1e-10,
          'Unsafe PDF transform',
        );
        state.matrix = m;
      } else if (['g', 'G', 'rg', 'RG'].includes(op)) {
        const values = op.length === 1 ? Array(3).fill(numbers(1)[0]) : numbers(3);
        state[op === op.toUpperCase() ? 'stroke' : 'fill'] = rgb(values);
      } else if (op === 'w') {
        const [width] = numbers(1);
        check(width > 0, 'Unsupported zero-width hairline');
        state.width = width;
      } else if (op === 'BT') {
        numbers(0);
        text = {};
      } else if (op === 'Do') {
        const image = page.images.get(args[0]);
        check(args.length === 1 && image, 'Unknown PDF image');
        const [width, height] = upright();
        // The same PNG can be drawn at multiple positions. Test its final
        // top-left corner after the PDF-to-page transform, including the y flip.
        const origin = point(0, 1);
        const aligned = Number.isInteger(origin.x) && Number.isInteger(origin.y);
        const { asset, reason } = picture(image, width, height);
        add(
          { type: 'image', ...origin, width, height, fit: 'fill', asset },
          'rasterized',
          aligned ? reason : `${reason} Fractional placement can cause interpolation even at 1:1.`,
        );
      } else throw new Error(`Unsupported PDF operator ${op}`);
    }
    args.length = 0;
  }
  check(!stack.length && !args.length && !text && !parts.length, 'Incomplete PDF drawing');
}

// A single undoable import, regardless of the number of pages. Keep the input
// PDF outside the design so it cannot leak into a published frame or image.
export function importPdf(session, bytes, prefix = 'pdf', baseHash = session.hash) {
  check(isNodeId(prefix), 'Invalid PDF ID prefix');
  check(session.hash === baseHash, 'Stale PDF revision');
  const doc = session.document;
  const commands = [];
  const layers = [];
  const shelf = shelfOf(doc);
  const images = new Map();
  let pixels = 0;
  // PDF images default to nearest-neighbour interpolation. The native
  // renderer smooths images, so bake exact integer enlargement into the
  // PNG within a separate pixel budget, preserving every source sample.
  function picture(image, width, height) {
    const sx = width / image.width;
    const sy = height / image.height;
    const expand =
      Number.isInteger(sx) &&
      Number.isInteger(sy) &&
      (sx > 1 || sy > 1) &&
      width <= 2048 &&
      height <= 2048 &&
      width * height <= 1024 * 1024;
    const w = expand ? width : image.width;
    const h = expand ? height : image.height;
    pixels += w * h;
    check(pixels <= 4 * 1024 * 1024, 'Too many painted PDF pixels');
    const key = [image.id, w, h].join('-');
    if (!images.has(key)) {
      let payload = image.payload;
      if (expand) {
        payload = Buffer.alloc(w * h * 3);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const src = (Math.floor(y / sy) * image.width + Math.floor(x / sx)) * 3;
            const dest = (y * w + x) * 3;
            for (let i = 0; i < 3; i++) payload[dest + i] = image.payload[src + i];
          }
        }
      }
      const asset = shelve(shelf, png({ width: w, height: h, payload }));
      check(asset.ok, asset.message);
      if (asset.command) commands.push(asset.command);
      images.set(key, asset.id);
    }
    const reason = expand
      ? `RGB pixels enlarged by nearest neighbour to ${w} x ${h} for 1:1 export. Other scales can interpolate.`
      : 'Original RGB pixels in a PNG. Canvas interpolation can soften hard edges when scaled.';
    return { asset: images.get(key), reason };
  }
  const pages = readPdf(bytes);
  let x = 0;
  for (const [index, page] of pages.entries()) {
    const id = `${prefix}-p${index + 1}`;
    const root = {
      id,
      type: 'artboard',
      x,
      y: 0,
      width: page.width,
      height: page.height,
      clip: true,
      children: [],
      fills: [paint('#ffffff')],
    };
    const nodes = [root];
    const add = (node, outcome, reason) => {
      check(layers.length < 512, 'Too many PDF paint objects');
      const key = `${id}-${nodes.length}`;
      root.children.push(key);
      nodes.push({ id: key, ...node });
      layers.push({ id: key, page: index + 1, object: nodes.length - 1, outcome, reason });
    };
    draw(page, add, picture);
    check(nodes.length > 1, 'Empty PDF page');
    for (const node of nodes) check(!nodeOf(doc, node.id), 'Existing PDF result ID');
    commands.push({ type: 'insert', parent: null, nodes });
    x += page.width + 40;
  }
  return commit(session, baseHash, 'importPdf', {
    commands,
    layers,
    pages: pages.length,
    note: 'One design unit per point. Pages clip to the media box on white.',
  });
}
