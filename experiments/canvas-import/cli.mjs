import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createDesignSession, emptyDesign, serializeDesign } from '../../dist/design/index.js';
import { importSnapshot, inspectSnapshot, limits } from './import.mjs';
import { check } from './markup.mjs';

// Only caller-supplied paths reach fs. No source-relative discovery.
function read(path, max) {
  check(
    path && !path.includes('://') && !/^[\\/]{2}/u.test(path) && lstatSync(path).isFile(),
    'Choose a regular local file',
  );
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    check(stat.isFile() && stat.size > 0 && stat.size <= max, 'Invalid or oversized local input');
    const bytes = Buffer.alloc(stat.size);
    let cursor = 0;
    while (cursor < bytes.length) {
      const n = readSync(fd, bytes, cursor, bytes.length - cursor, cursor);
      check(n > 0, 'File changed during read');
      cursor += n;
    }
    const after = fstatSync(fd);
    check(after.size === stat.size && after.mtimeMs === stat.mtimeMs, 'File changed during read');
    return bytes;
  } finally {
    closeSync(fd);
  }
}
const text = (path, max) =>
  new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(read(path, max));
function main([format, namespace, width, markup, style, ...args]) {
  check(
    style && /^\d{3,4}$/u.test(width),
    'Expected html|tsx PROJECT WIDTH MARKUP CSS [--asset ALIAS FILE] [--approve DIGEST NEW_FOLDER]',
  );
  const assets = new Map();
  let review;
  let folder;
  for (let i = 0; i < args.length; i += 3) {
    const [flag, value, path] = args.slice(i, i + 3);
    check(path, 'Incomplete argument');
    if (flag === '--asset') {
      check(assets.size < 16 && !assets.has(value), 'Duplicate or excessive asset aliases');
      assets.set(value, read(path, limits.asset));
    } else {
      check(
        flag === '--approve' && !review && /^[a-f0-9]{64}$/u.test(value),
        'Unexpected argument or digest',
      );
      review = value;
      folder = path;
    }
  }
  const input = {
    namespace,
    format,
    width: Number(width),
    source: text(markup, limits.source),
    css: text(style, limits.css),
    assets,
  };
  const session = createDesignSession(emptyDesign('snapshot'));
  if (!review) return inspectSnapshot(session, input).report;
  const report = importSnapshot(session, input, review);
  check(!folder.includes('://') && !/^[\\/]{2}/u.test(folder), 'Choose a new local directory');
  mkdirSync(folder, { mode: 0o700 });
  const options = { flag: 'wx', mode: 0o600 };
  writeFileSync(join(folder, 'result.akdesign'), serializeDesign(session.document), options);
  // A missing origin file identifies an interrupted export. Never overwrite.
  writeFileSync(join(folder, 'origin.json'), `${JSON.stringify(report, null, 2)}\n`, options);
  return { revision: report.revision, frame: report.frame, resultSha256: report.resultSha256 };
}
try {
  console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
} catch (error) {
  console.error(JSON.stringify({ error: error.code ?? String(error.message).slice(0, 180) }));
  process.exitCode = 1;
}
