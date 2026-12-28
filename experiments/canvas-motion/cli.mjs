#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { check, snapshot } from './layers.mjs';
import { project, studio } from './studio.mjs';

async function main([command, file, ...args]) {
  const valid = command === 'studio' ? 0 : command === 'freeze' ? 2 : command === 'video' ? 1 : -1;
  check(
    file && args.length === valid,
    'Usage: node cli.mjs studio FILE | freeze FILE MS NEW.svg | video FILE NEW.mp4|NEW.webm',
  );
  if (command === 'studio') {
    const session = await studio(file);
    console.log('Motion Studio', session.url);
    const stop = () => session.close();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return;
  }
  const model = project(readFileSync(file, 'utf8'));
  if (command === 'freeze') {
    check(args[1].endsWith('.svg'), 'Choose a new .svg file');
    const svg = snapshot(model, Number(args[0]));
    writeFileSync(args[1], svg, { flag: 'wx' });
  } else {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    const { renderVideo } = await import('./video.mjs');
    console.log(JSON.stringify(await renderVideo(model, args[0], controller.signal)));
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
