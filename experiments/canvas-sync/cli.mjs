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
import { scanJson } from '../../dist/design/parse.js';
import { limits } from '../canvas-import/import.mjs';
import { check, sha } from '../canvas-import/markup.mjs';
import { fixture } from './fixture.mjs';
import { propose, rollback, scopeToken, stage, verify } from './sync.mjs';

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
function metadata(source) {
  check(!scanJson(source).problem, 'Ambiguous or oversized metadata');
  return JSON.parse(source);
}

const local = (path) =>
  typeof path === 'string' && path.length > 0 && !path.includes('://') && !/^[\\/]{2}/u.test(path);
function read(path, limit) {
  check(local(path) && lstatSync(path).isFile(), 'Choose a regular local file');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    check(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid or oversized file');
    const data = Buffer.alloc(stat.size);
    let cursor = 0;
    while (cursor < data.length) {
      const n = readSync(fd, data, cursor, data.length - cursor, cursor);
      check(n > 0, 'Truncated file');
      cursor += n;
    }
    const end = fstatSync(fd);
    check(stat.mtimeMs === end.mtimeMs && stat.size === end.size, 'Input changed while reading');
    return data;
  } finally {
    closeSync(fd);
  }
}

function save(dir, files) {
  check(local(dir), 'Choose a new local output directory');
  mkdirSync(dir, { mode: 0o700 });
  for (const [name, data] of Object.entries(files))
    writeFileSync(join(dir, name), data, { flag: 'wx', mode: 0o600 });
}

// Only fixed filenames and explicit asset paths. Reject drift again just before writing.
function reader() {
  const checks = [];
  function load(path, max) {
    const data = read(path, max);
    const expected = sha(data);
    checks.push(() => check(sha(read(path, max)) === expected, 'Input changed during review'));
    return data;
  }
  function directory(dir) {
    check(local(dir) && lstatSync(dir).isDirectory(), 'Choose a local directory');
    return (name, max) =>
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(load(join(dir, name), max));
  }
  return {
    load,
    directory,
    recheck: () => {
      for (const fn of checks) fn();
    },
  };
}

const flags = {
  scope: [],
  plan: ['scope'],
  stage: ['scope', 'review', 'out'],
  rollback: ['scope', 'review', 'candidate', 'out'],
  verify: ['scope', 'review', 'candidate', 'evidence'],
};
function main([mode, dir, ...rest]) {
  if (mode === 'fixture' && !rest.length) {
    const data = fixture();
    save(dir, {
      'source.tsx': data.source,
      'styles.css': data.css,
      'base.akdesign': data.base,
      'edited.akdesign': data.edited,
      'targets.json': json(data.targets),
      'origin.json': json(data.origin),
    });
    return { scope: data.scope };
  }
  check(Object.hasOwn(flags, mode), 'Choose fixture, scope, plan, stage, verify or rollback');
  const io = reader();
  const args = new Map();
  const assets = new Map();
  while (rest.length) {
    const flag = rest.shift();
    const value = rest.shift();
    if (flag === '--asset') {
      check(assets.size < 16 && !assets.has(value), 'Duplicate or excessive assets');
      assets.set(value, io.load(rest.shift(), limits.asset));
    } else {
      const key = flag.slice(2);
      check(
        flag.startsWith('--') && flags[mode].includes(key) && value && !args.has(key),
        'Invalid option',
      );
      args.set(key, value);
    }
  }
  check(args.size === flags[mode].length, `Required: ${flags[mode].join(', ')}`);
  const open = io.directory(dir);
  const origin = metadata(open('origin.json', 4 * 1024 * 1024));
  check(['tsx', 'html'].includes(origin.format), 'Unexpected source format');
  const markup = `source.${origin.format}`;
  const files = (read) => ({
    source: read(markup, limits.source),
    css: read('styles.css', limits.css),
  });
  const input = {
    ...files(open),
    assets,
    origin,
    scope: args.get('scope'),
    targets: metadata(open('targets.json', 16384)),
    base: open('base.akdesign', 16 * 1024 * 1024),
    edited: open('edited.akdesign', 16 * 1024 * 1024),
  };
  if (mode === 'scope') return { targets: input.targets, scope: scopeToken(input) };
  if (mode === 'plan') {
    const plan = propose(input);
    io.recheck();
    return plan;
  }
  const review = args.get('review');
  if (mode === 'stage') {
    const result = stage(input, review);
    io.recheck();
    save(args.get('out'), {
      [markup]: result.candidate.source,
      'styles.css': result.candidate.css,
      'origin.json': json(result.origin),
      'review.json': json(result.plan),
    });
    return { review, status: 'pending-evidence', required: result.plan.required };
  }
  const folder = io.directory(args.get('candidate'));
  const candidate = files(folder);
  const staged = stage(input, review);
  check(
    folder('review.json', 1024 * 1024) === json(staged.plan) &&
      folder('origin.json', 4 * 1024 * 1024) === json(staged.origin),
    'Candidate metadata drift',
  );
  if (mode === 'rollback') {
    const result = rollback(input, review, candidate);
    io.recheck();
    save(args.get('out'), {
      [markup]: result.source,
      'styles.css': result.css,
      'origin.json': json(origin),
    });
    return { review, status: 'restored-copy' };
  }
  const proof = io.directory(args.get('evidence'));
  const evidence = Object.fromEntries(
    staged.plan.required.map((kind) => [kind, metadata(proof(`${kind}.json`, 256 * 1024))]),
  );
  const receipts = verify(input, review, candidate, evidence);
  io.recheck();
  return receipts;
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
} catch (error) {
  console.error(
    JSON.stringify({
      error:
        error instanceof SyntaxError
          ? 'Invalid JSON'
          : (error.code ?? String(error.message).slice(0, 160)),
    }),
  );
  process.exitCode = 1;
}
