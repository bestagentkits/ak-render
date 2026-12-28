#!/usr/bin/env node
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  createDesignSession,
  emptyDesign,
  parseDesign,
  serializeDesign,
} from '../../dist/design/index.js';
import { requireInput } from './geometry.mjs';
import { edit } from './graphics.mjs';
import { importPdf } from './pdf.mjs';
import { PDF_BYTES } from './pdf-reader.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
function read(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    requireInput(
      stat.isFile() && stat.size > 0 && stat.size <= limit,
      `Expected a regular file of 1 to ${limit} bytes`,
    );
    const data = Buffer.alloc(stat.size);
    let at = 0;
    while (at < data.length) {
      const n = readSync(fd, data, at, data.length - at, at);
      requireInput(n > 0, 'Source changed during read');
      at += n;
    }
    const after = fstatSync(fd);
    requireInput(
      stat.size === after.size && stat.mtimeMs === after.mtimeMs,
      'Source changed during read',
    );
    return data;
  } finally {
    closeSync(fd);
  }
}

// A new, private directory. No --force, writes to inputs or partial output
// considered valid. report.json is the completion marker.
function save(folder, files) {
  mkdirSync(folder, { mode: 0o700 });
  const created = [];
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = join(folder, name);
      const fd = openSync(path, 'wx', 0o600);
      created.push(path);
      try {
        writeFileSync(fd, data);
      } finally {
        closeSync(fd);
      }
    }
  } catch (err) {
    for (const file of created) unlinkSync(file);
    rmdirSync(folder);
    throw err;
  }
}

async function main(args) {
  const [mode, path, recipe] = args;
  const pdf = mode === 'import-pdf';
  requireInput(
    (pdf && args.length === 3) || (mode === 'edit' && args.length === 4),
    'Usage: node cli.mjs edit design.akdesign operations.json NEW_FOLDER | import-pdf input.pdf NEW_FOLDER',
  );
  const source = read(path, pdf ? PDF_BYTES : 8 * 1024 * 1024);
  const files = {};
  const steps = [];
  let session;
  if (pdf) {
    files['source.pdf'] = source;
    session = createDesignSession(emptyDesign('print-import'));
    steps.push(importPdf(session, source));
  } else {
    files['source.akdesign'] = source;
    const parsed = parseDesign(utf8(source));
    requireInput(parsed.ok, 'Invalid design file');
    session = createDesignSession(parsed.document);
    const plan = read(recipe, 128 * 1024);
    files['operations.json'] = plan;
    const actions = JSON.parse(utf8(plan));
    requireInput(
      Array.isArray(actions) && actions.length >= 1 && actions.length <= 32,
      'Expected 1–32 operations',
    );
    for (const action of actions) steps.push(await edit(session, action));
  }
  const result = serializeDesign(session.document);
  const report = { version: 1, sourceSha256: sha(source), resultSha256: sha(result), steps };
  files['result.akdesign'] = result;
  files['report.json'] = `${JSON.stringify(report, null, 2)}\n`;
  save(args.at(-1), files);
  console.log(
    JSON.stringify({
      ok: true,
      revision: session.hash,
      steps: steps.length,
      resultSha256: report.resultSha256,
    }),
  );
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: String(err.message).slice(0, 320) }));
  process.exitCode = 1;
}
