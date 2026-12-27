/**
 * Synthetic inputs for the design checks: a fifty-page report, an approved
 * brand kit and its pictures. Everything is built here, so a run can be
 * repeated without a fixture file or the network.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import type { DeckDocument } from '../../src/deck/types.js';

const AREAS = ['Orders', 'Delivery', 'Support', 'Billing', 'Quality'];
const TOPICS = ['volume', 'speed', 'cost', 'risk', 'staffing'];

/** Fifty pages of one heading, four points and six paragraphs each. */
export function fiftyPageReport(): string {
  const pages = Array.from({ length: 50 }, (_, i) => {
    const area = AREAS[i % 5] as string;
    const topic = TOPICS[Math.floor(i / 5) % 5] as string;
    const n = i + 1;
    const lead = i % 5 === 0 ? [`# ${area} ${topic}`, ''] : [];
    return [
      ...lead,
      `## Page ${n}: ${area} ${topic}`,
      '',
      `- ${area} ${topic} moved ${10 + (n % 17)} percent in week ${n}.`,
      `- The team closed ${200 + n * 3} cases about ${topic}.`,
      `- One risk stays open for ${area.toLowerCase()}.`,
      `- Next review is on day ${(n % 28) + 1}.`,
      '',
      ...Array.from(
        { length: 6 },
        (_, p) =>
          `Paragraph ${p + 1} of page ${n} explains how ${area.toLowerCase()} ${topic} was measured, who checked the figures and what changed since the last quarter. The sample covered ${1000 + n * 11 + p} records and left out test accounts.`,
      ),
    ].join('\n');
  });
  return ['# Operations year in review', '', ...pages].join('\n\n');
}

export function talkFrom(report: string, minutes = 20): DeckDocument {
  const composed = composeDeckOutline({
    report,
    title: 'Operations year in review',
    durationMinutes: minutes,
    reportRef: 'report.md',
  });
  if (!composed.ok || composed.spec === undefined) {
    throw new Error(JSON.stringify(composed.diagnostics));
  }
  return composed.spec as unknown as DeckDocument;
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = (CRC[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4);
  return out;
}

/** A PNG of one colour. */
export function png(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = [0, ...Array.from({ length: width }, () => [r, g, b]).flat()];
  const pixels = Buffer.from(Array.from({ length: height }, () => row).flat());
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const palette = (values: string[]) => {
  const roles = [
    'background',
    'surface',
    'text',
    'muted',
    'accent',
    'accent-contrast',
    'border',
    'info',
    'success',
    'warning',
    'danger',
  ];
  return roles.map((role, i) => `    ${role}: '${values[i]}'`).join('\n');
};

export const BRAND_KIT = [
  'name: Northwind',
  'approved: true',
  'palette:',
  '  light:',
  palette(
    '#fdfcf8 #f1ede2 #1c2430 #4c586b #7a2e8e #ffffff #d8d0c0 #1f5fbf #1d6b3c #8a5a00 #a52424'.split(
      ' ',
    ),
  ),
  '  dark:',
  palette(
    '#14101c #221c2e #f4f0fa #c4bbd4 #d9a0ea #14101c #3a3250 #8ab4f8 #7fd6a0 #e8c06a #f19a9a'.split(
      ' ',
    ),
  ),
  'heading: AK Geist',
  'body: AK Geist',
  'logos: [logo.png]',
  'references: [reference.png]',
  '',
].join('\n');

/** Write the kit and its pictures into `dir`; returns the kit's path. */
export function writeBrandKit(dir: string, text: string = BRAND_KIT): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'logo.png'), png(220, 56, [122, 46, 142]));
  writeFileSync(join(dir, 'reference.png'), png(32, 18, [10, 200, 90]));
  writeFileSync(join(dir, 'kit.yaml'), text);
  return join(dir, 'kit.yaml');
}
