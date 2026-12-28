#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { editor, panel } from './build.mjs';
import { check, limit, parse } from './graph.mjs';
import { published } from './handoff.mjs';

try {
  const [command, file, target, ...rest] = process.argv.slice(2);
  const commands = new Map([
    ['edit', editor],
    ['publish', published],
    ['panel', panel],
  ]);
  check(
    commands.has(command) && file && target?.endsWith('.html') && !rest.length,
    'Usage: node cli.mjs edit|publish|panel GRAPH.json NEW.html',
  );
  const stat = statSync(file);
  check(stat.isFile() && stat.size <= limit, 'Choose a local file up to 512 KiB.');
  const doc = parse(readFileSync(file, 'utf8'));
  writeFileSync(target, commands.get(command)(doc), { flag: 'wx', mode: 0o600 });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
