import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { catalog, compile, themePresetNames } from '../../src/index.js';

const landing = readFileSync('site/landing.yaml', 'utf8');

it('keeps the published block, action and theme counts in sync with the compiler', () => {
  const { blockCount, actions } = catalog();
  const blocks = parse(landing).blocks as Array<{
    id: string;
    blocks: { type: string; items: { title: string; value?: string }[] }[];
  }>;
  const items = blocks
    .find((s) => s.id === 'blocks')
    ?.blocks.find((b) => b.type === 'bento')?.items;
  const count = (title: string) => items?.find((item) => item.title === title)?.value;
  expect(count('Block types in the catalog')).toBe(String(blockCount));
  expect(count('Declarative actions')).toBe(String(actions.length));
  expect(count('Built-in theme presets')).toBe(String(themePresetNames().length));
});

it('links to all four demos and Cloud and keeps every landing anchor reachable', () => {
  const { html } = compile(landing);
  for (const route of ['keynote.html', 'editable.html', 'canvas.html', 'prototype.html']) {
    expect(html).toContain(`href="${route}"`);
  }
  expect(html).toContain('id="ak-sec-cloud"');
  expect(html).toContain('/blob/main/docs/canvas-cloud.md');
  expect(html).not.toContain('/blob/dev/');
  for (const [, id] of html.matchAll(/href="#(ak-sec-[^"]+)"/g)) {
    expect(html).toContain(`id="${id}"`);
  }
});
