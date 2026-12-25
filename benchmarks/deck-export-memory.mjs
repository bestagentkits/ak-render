/**
 * Peak memory of a deck export: `pnpm build && node benchmarks/deck-export-memory.mjs`.
 * Generates decks of 30 and 100 slides (a 1600 x 900
 * picture on every fourth, charts, tables, reveal steps and notes), exports each to PDF and
 * PNG with the built command line and samples the proportional set size of the
 * whole process tree (Node and Chromium) from /proc. Linux only.
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** A 1600 x 900 picture of its own for each `seed`, so none is shared. */
function picture(seed) {
  const [width, height] = [1600, 900];
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      rows[at] = (x / 7 + seed * 37) & 0xff;
      rows[at + 1] = (y / 5 + seed * 11) & 0xff;
      rows[at + 2] = ((x + y) / 11 + seed * 5) & 0xff;
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function benchmarkDeck(count) {
  const assets = {};
  const title = (text) => ({ type: 'text', slot: 'title', text });
  const kinds = [
    (n) => ({
      layout: 'chart',
      objects: [
        title(`Adoption, part ${n}`),
        {
          type: 'chart',
          chart: 'column',
          categories: ['Q1', 'Q2', 'Q3', 'Q4'],
          series: [{ name: 'Teams', values: [n, n + 4, n + 9, n + 15] }],
        },
      ],
    }),
    (n) => {
      assets[`p${n}`] = { type: 'image/png', data: picture(n).toString('base64') };
      return {
        layout: 'image-story',
        notes: `Private note ${n}`,
        objects: [
          title(`Picture ${n}`),
          { type: 'image', src: `asset:p${n}`, alt: `Generated picture ${n}` },
        ],
      };
    },
    (n) => ({
      layout: 'title-content',
      objects: [
        title(`Figures ${n}`),
        {
          type: 'table',
          columns: ['Item', 'Now', 'Next'],
          rows: [1, 2, 3, 4].map((r) => [`Row ${r}`, String(n * r), String(n + r)]),
        },
      ],
    }),
    (n) => ({
      layout: 'agenda',
      objects: [
        title(`Steps ${n}`),
        { type: 'text', slot: 'body', step: 1, text: `Revealed on the first click, ${n}` },
      ],
    }),
  ];
  const slides = Array.from({ length: count }, (_, i) => kinds[i % kinds.length](i + 1));
  // A deck holds at most 100 slides, hidden ones included.
  if (count < 100)
    slides.push({ layout: 'agenda', hidden: true, objects: [title('Hidden appendix')] });
  return { kind: 'deck', version: 1, meta: { title: `Memory ${count}` }, assets, slides };
}

/** Proportional set size of `root` and everything under it, in MiB. */
function treeMemory(root) {
  const parents = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/u.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
    } catch {
      // Ended while being read.
    }
  }
  const under = (pid) => pid === root || (parents.has(pid) && under(parents.get(pid)));
  let kib = 0;
  for (const pid of parents.keys()) {
    if (!under(pid)) continue;
    try {
      kib += Number(
        /^Pss:\s+(\d+)/mu.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0,
      );
    } catch {
      // Ended while being read.
    }
  }
  return kib / 1024;
}

function run(args) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let peak = 0;
    let out = '';
    child.stdout.on('data', (data) => {
      out += data;
    });
    child.stderr.on('data', (data) => {
      out += data;
    });
    const timer = setInterval(() => {
      peak = Math.max(peak, treeMemory(child.pid));
    }, 100);
    child.on('close', (code) => {
      clearInterval(timer);
      if (code !== 0) reject(new Error(`export failed (${code}): ${out}`));
      else resolve({ peakMiB: Math.round(peak), seconds: (Date.now() - started) / 1000 });
    });
  });
}

const dir = mkdtempSync(join(tmpdir(), 'ak-deck-mem-'));
try {
  for (const count of [30, 100]) {
    const file = join(dir, `deck-${count}.json`);
    writeFileSync(file, JSON.stringify(benchmarkDeck(count)));
    for (const format of ['pdf', 'png']) {
      const out = join(dir, `d${count}.${format}`);
      const result = await run([
        'export',
        file,
        '--format',
        format,
        '--out',
        out,
        '--timeout',
        '300000',
      ]);
      const written = readdirSync(dir).filter(
        (name) => name.startsWith(`d${count}`) && name.endsWith(`.${format}`),
      );
      const bytes = written.reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);
      console.log(
        JSON.stringify({ slides: count, format, ...result, files: written.length, bytes }),
      );
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
