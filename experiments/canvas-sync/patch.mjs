import { check, sha } from '../canvas-import/markup.mjs';

// A literal diff includes only the replaced ranges. Review need not reproduce
// surrounding source, which can contain unrelated private information.
export function replacements(input, requests) {
  const groups = new Map();
  for (const { span, key, field, next } of requests) {
    const file = span.syntax === 'css' ? 'css' : 'source';
    const signature = `${file}:${span.start}:${span.end}`;
    const prior = groups.get(signature);
    if (prior) {
      check(prior.after === next && prior.field === field, 'Conflicting changes to a shared range');
      prior.keys.push(key);
      continue;
    }
    const { start, end, syntax, sha256 } = span;
    const before = input[file].slice(start, end);
    check(
      sha(before) === sha256 && before.length <= 256 && !/[\r\n]/u.test(before),
      'Source literal changed or too long',
    );
    check(before !== next, 'No change to this literal');
    const lines = input[file].slice(0, start).split(/\r\n|\r|\n/u);
    groups.set(signature, {
      file,
      field,
      keys: [key],
      start,
      end,
      syntax,
      line: lines.length,
      column: lines.at(-1).length + 1,
      before,
      after: next,
    });
  }
  const diff = [];
  for (const file of ['source', 'css']) {
    let end = 0;
    let shift = 0;
    const edits = [...groups.values()]
      .filter((p) => p.file === file)
      .sort((a, b) => a.start - b.start);
    for (const p of edits) {
      check(p.start >= end, 'Overlapping edits');
      end = p.end;
      const offset = p.start + shift;
      diff.push({ ...p, offset });
      shift += p.after.length - p.before.length;
    }
  }
  check(
    diff.reduce((sum, x) => sum + x.before.length + x.after.length, 0) <= 4096,
    'Change exceeds the literal budget',
  );
  return diff;
}

export function applyDiff(files, diff, reverse = false) {
  const next = { source: files.source, css: files.css };
  for (const entry of [...diff].reverse()) {
    const { file, before, after, start, offset } = entry;
    const [at, from, to] = reverse ? [offset, after, before] : [start, before, after];
    const value = next[file];
    check(value.slice(at, at + from.length) === from, 'Candidate literal drift');
    next[file] = value.slice(0, at) + to + value.slice(at + from.length);
  }
  return next;
}
