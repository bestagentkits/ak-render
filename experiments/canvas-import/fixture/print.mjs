// Original coastal print. Run once to reproduce the fixture from integer RGB samples.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { crc32 } from '../../../dist/canvas/io/zip.js';

const width = 1440,
  height = 420;
const pixels = Buffer.alloc((1 + 3 * width) * height);
const palette = [
  'f8ce92',
  'ea6336',
  'd98758',
  'd66b43',
  '699288',
  '317874',
  '114348',
  'ffd182',
  'fff4cf',
  'a53922',
  '193334',
  'ffe7a7',
].map((hex) => Buffer.from(hex, 'hex'));
function art(x, y) {
  const coast = 243 + 0.00065 * (x - 274) ** 2 + 14 * Math.sin(x / 53) + 6 * Math.sin(x / 16);
  if (x < 860 && y > coast) return 6;
  if (x > 273 && x < 357 && y >= 205 + Math.abs(x - 315) * 0.45) return 10;
  if (Math.abs(x - 315) < 23 + y * 0.032 && y > 110 && y < 277)
    return y > 145 && y < 175 ? 9 : x < 314 ? 8 : 7;
  if (Math.abs(x - 315) < 35 && y >= 105 && y < 116) return 6;
  if (Math.abs(x - 315) < 22 && y > 75 && y < 106) return x % 12 < 3 ? 6 : 11;
  if (y >= 49 + Math.abs(x - 315) * 0.8 && y <= 78) return 9;
  if (Math.abs(x - 315) < 2 && y > 32 && y < 61) return 10;
  if (y > 242) {
    if (y > 375 + 23 * Math.cos(x / 100)) return 5;
    if (Math.abs(x - 937) < 90 + 0.25 * (y - 238) && y % 25 < 6 && (x + 7 * y) % 122 < 78) return 7;
    if (y % 42 < 3 && (x + 7 * y) % 170 < 82) return 4;
    return 5;
  }
  if (y > 136 + 19 * Math.sin(x / 54) + 5 * Math.sin(x / 23) + 0.38 * (1440 - x)) return 6;
  if (y > 89 + 14 * Math.sin(x / 60) + 4 * Math.sin(x / 18) + 0.34 * (1440 - x)) return 4;
  if (y > 78 + 24 * Math.cos(x / 70) + 0.21 * x) return 4;
  if (y > 151 + 30 * Math.sin(x / 140) + 6 * Math.sin(x / 30) + 0.12 * Math.abs(x - 660)) return 2;
  if ((x - 937) ** 2 + (y - 149) ** 2 < 102 ** 2) return 1;
  return 0;
}
for (let y = 0; y < height; y++)
  for (let x = 0; x < width; x++) palette[art(x, y)].copy(pixels, y * (1 + 3 * width) + 1 + x * 3);
function block(tag, bytes) {
  const buf = Buffer.alloc(bytes.length + 12);
  buf.writeUInt32BE(bytes.length);
  buf.write(tag, 4);
  bytes.copy(buf, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
  return buf;
}
const header = Buffer.alloc(13);
header.writeUInt32BE(width);
header.writeUInt32BE(height, 4);
header[8] = 8;
header[9] = 2;
writeFileSync(
  new URL('coast.png', import.meta.url),
  Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    block('IHDR', header),
    block('IDAT', deflateSync(pixels)),
    block('IEND', Buffer.alloc(0)),
  ]),
  { flag: 'wx' },
);
