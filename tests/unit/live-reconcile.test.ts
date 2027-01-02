import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import { haveHashes, LIVE_HAVE_LIMIT, livePatchPayload } from '../../src/live/live-reconcile.js';
import { DEFAULT_REGISTRY } from '../../src/registry/registry.js';
import { CORE_RUNTIME_FEATURES } from '../../src/registry/roster.js';
import { CORE_LIFECYCLES, featureLifecycle } from '../../src/render/live-frame.js';
import { buildRuntime } from '../../src/render/runtime.js';

const FIXTURES = join(__dirname, '../../fixtures/pages');

const BASE = {
  version: 1,
  meta: { title: 'Reconcile' },
  theme: { preset: 'swiss-clean' },
};

const TEXT = { type: 'text', id: 'body', text: 'The quarter closed above plan.' };
const HERO = { type: 'hero', id: 'intro', title: 'Quarterly review', description: 'Built live.' };
const CHART = {
  type: 'chart',
  id: 'trend',
  title: 'Revenue',
  kind: 'line',
  labels: ['Q1', 'Q2', 'Q3'],
  series: [{ label: 'Revenue', values: [3, 5, 8] }],
};

const live = (blocks: unknown[], marks: { enter?: string[]; change?: string[] } = {}) => {
  const page = compile({ ...BASE, blocks }, { livePreview: marks });
  if (page.live === undefined) throw new Error('no live parts');
  return { page, parts: page.live };
};

describe('live frame parts', () => {
  it('never reach a final page', () => {
    const final = compile({ ...BASE, blocks: [HERO, TEXT] });
    expect(final.live).toBeUndefined();
    expect(final.html).not.toContain('data-ak-live-');
    expect(final.html).not.toContain('wireLiveReconcile');
    expect(final.html).not.toContain('liveScope');
  });

  it('key every top-level block like live events: author id or #index', () => {
    const { page, parts } = live([HERO, { type: 'text', text: 'No id here.' }, TEXT]);
    expect(parts.blocks.map((block) => block.key)).toEqual(['intro', '#1', 'body']);
    for (const block of parts.blocks) {
      expect(block.html).toMatch(/^\s*<[a-z]/u);
      expect(block.html).toContain(`data-ak-live-key="${block.key}"`);
      expect(block.html).toContain(`data-ak-live-hash="${block.hash}"`);
      expect(page.html).toContain(block.html);
    }
    expect(page.html).toContain(`<html data-ak-live-manifest="${parts.manifest}"`);
  });

  it('hash a block by its content, never by its live mark', () => {
    const held = live([HERO, CHART]).parts;
    const entering = live([HERO, CHART], { enter: ['trend'], change: ['intro'] }).parts;
    expect(entering.blocks.map((block) => block.hash)).toEqual(held.blocks.map((b) => b.hash));
    expect(entering.manifest).toBe(held.manifest);
    expect(entering.blocks[1]?.html).toContain('data-ak-live-block="enter"');
    const edited = live([HERO, { ...CHART, series: [{ label: 'Revenue', values: [3, 6, 9] }] }]);
    expect(edited.parts.blocks[1]?.hash).not.toBe(held.blocks[1]?.hash);
    expect(edited.parts.blocks[0]?.hash).toBe(held.blocks[0]?.hash);
  });

  it('keep the manifest while only blocks change, and change it with new assets', () => {
    const one = live([HERO, TEXT]).parts;
    const more = live([HERO, { ...TEXT, text: 'Different words.' }, { ...TEXT, id: 'more' }]).parts;
    expect(more.manifest).toBe(one.manifest);
    // A chart brings its feature sheet: the open frame cannot take it in place.
    expect(live([HERO, TEXT, CHART]).parts.manifest).not.toBe(one.manifest);
    // So does a new theme.
    const themed = compile(
      { ...BASE, theme: { preset: 'editorial' }, blocks: [HERO, TEXT] },
      { livePreview: {} },
    );
    expect(themed.live?.manifest).not.toBe(one.manifest);
  });

  it('keep the manifest when a value or attribution grows too long for its room', () => {
    const stats = (value: string, label = 'Users') => ({
      type: 'stats',
      id: 'kpis',
      items: [{ label, value }],
    });
    const quote = (cite: string) => ({ type: 'quote', id: 'said', text: 'It held.', cite });
    const short = live([stats('98'), quote('Ada')]).parts;
    expect(live([TEXT]).parts.manifest).toBe(short.manifest);
    const long = live([
      stats('$1,250,000', 'Internationalisation'),
      quote('ada.lovelace@analytical-engine.example.org'),
    ]).parts;
    expect(long.blocks[0]?.html).toContain('data-ak-fit');
    expect(long.blocks[1]?.html).toContain('data-ak-break="cite"');
    expect(long.manifest).toBe(short.manifest);
    // A final page still carries only what its own text needs.
    const final = compile({ ...BASE, blocks: [stats('98'), quote('Ada')] });
    expect(final.html).not.toContain('.ak-stats[data-ak-fit]');
    expect(final.html).not.toContain('.ak-quote cite[data-ak-break]');
  });

  const nav = {
    type: 'publication-header',
    id: 'top',
    name: 'The Chronicle',
    sections: [{ label: 'Models', href: '#models' }],
  };
  const section = { type: 'section', id: 'models', title: 'Models', blocks: [TEXT] };

  it('keep the manifest when a section that a link points at arrives', () => {
    const before = live([nav]).parts;
    const after = live([nav, section]);
    expect(after.parts.manifest).toBe(before.manifest);
    // The header was already on the page, and its link now has a target, so a
    // frame that holds the old one is sent the new one.
    const held = new Set(before.blocks.map((block) => block.hash));
    const patch = livePatchPayload(after.parts, 2, held);
    expect(patch.blocks.top?.html).toContain('href="#ak-sec-models"');
    expect(after.page.html).toContain(patch.blocks.top?.html);
    // The other way round, a section that stood there is not replaced for the
    // mark only paper reads. A frame loaded now has it.
    const alone = live([section]).parts;
    const linked = livePatchPayload(after.parts, 3, new Set(alone.blocks.map((b) => b.hash)));
    expect(linked.blocks.models?.html).toBeUndefined();
    expect(after.page.html).toMatch(/id="ak-sec-models" data-ak-linked/u);
  });

  it('leaves page text that quotes a stamp as written', () => {
    // The stamp the header carries before its link has a target.
    const early = live([nav]).parts.blocks[0]?.hash ?? '';
    const quoted = `data-ak-live-key="top" data-ak-live-hash="${early}"`;
    const { page } = live([nav, { type: 'text', id: 'note', text: quoted }, section]);
    expect(page.html).toContain(`data-ak-live-hash="${early}"`);
  });

  it('keep the manifest when a first table or hero arrives', () => {
    const table = { type: 'table', id: 'grid', columns: ['Step'], rows: [['Build']] };
    const plain = live([TEXT]).parts.manifest;
    expect(live([TEXT, table]).parts.manifest).toBe(plain);
    expect(live([TEXT, HERO]).parts.manifest).toBe(plain);
    // A final page still carries only what its own blocks need.
    const final = compile({ ...BASE, blocks: [TEXT] }).html;
    expect(final).not.toContain('.ak-table-wrap table{min-width:0}');
    expect(final).not.toContain('.ak-hero p{overflow-wrap');
    expect(final).not.toContain('html[data-ak-still] .ak-code pre{');
  });

  it('keep the manifest when a first code panel arrives', () => {
    const code = { type: 'code', id: 'run', language: 'ts', text: 'const runs = 3;' };
    expect(live([TEXT, code]).parts.manifest).toBe(live([TEXT]).parts.manifest);
    // A final page without one still carries neither its colours nor its copy.
    const final = compile({ ...BASE, blocks: [TEXT] }).html;
    expect(final).not.toContain('.ak-tk-k{');
    expect(final).not.toContain('function copyText(');
  });

  it('keep the manifest when a chart moves into a column', () => {
    const grid = (blocks: unknown[]) => ({ type: 'grid', id: 'pair', blocks });
    const words = { type: 'text', id: 'aside', text: 'Beside it.' };
    const moved = { ...CHART, id: 'second', title: 'Churn' };
    const beside = live([CHART, grid([words, { ...words, id: 'other' }])]).parts.manifest;
    expect(live([CHART, grid([words, moved])]).parts.manifest).toBe(beside);
    const final = compile({ ...BASE, blocks: [CHART] }).html;
    expect(final).not.toContain('ak-chart-slim{display:none}');
  });

  it('classify every scripted feature as mounted or remounted', () => {
    const scripted = DEFAULT_REGISTRY.features.filter((feature) => feature.script !== undefined);
    for (const feature of scripted) {
      expect(['mount', 'remount']).toContain(featureLifecycle(feature.name, DEFAULT_REGISTRY));
    }
    expect(featureLifecycle('three', DEFAULT_REGISTRY)).toBe('mount');
    for (const feature of ['data-table', 'review', 'controls', 'filter-bar', 'lightbox']) {
      expect(featureLifecycle(feature, DEFAULT_REGISTRY)).toBe('remount');
    }
  });

  it('classify every core feature, and every core feature with wiring as mounted', () => {
    // The Record is exhaustive at compile time; this keeps it exact at run time.
    expect(Object.keys(CORE_LIFECYCLES).sort()).toEqual([...CORE_RUNTIME_FEATURES].sort());
    const WIRE = /\bwire[A-Z]\w*\(\);/gu;
    const wired = (features: Set<string>) =>
      new Set(buildRuntime({ features, state: {}, hasBindings: false }).match(WIRE) ?? []);
    const baseline = wired(new Set());
    // Page-level wiring that reads the whole document, never one block: the
    // frame re-wires the outline after each patch, and the diagram print handler
    // queries the document when printing.
    const PAGE_LEVEL = new Set(['outline', 'diagram']);
    for (const feature of CORE_RUNTIME_FEATURES) {
      const own = [...wired(new Set([feature]))].filter((call) => !baseline.has(call));
      const life = featureLifecycle(feature, DEFAULT_REGISTRY);
      expect(life, feature).toBe(CORE_LIFECYCLES[feature]);
      if (PAGE_LEVEL.has(feature)) {
        expect(own.length, feature).toBeGreaterThan(0);
        expect(life, feature).toBe('static');
      } else if (own.length > 0) {
        expect(['mount', 'remount'], `${feature} emits ${own.join(' ')}`).toContain(life);
      } else {
        expect(life, `${feature} emits no wiring`).toBe('static');
      }
    }
  });

  it('cut every fixture into keyed blocks that rebuild its page', () => {
    for (const file of readdirSync(FIXTURES).filter((name) => name.endsWith('.yaml'))) {
      const source = readFileSync(join(FIXTURES, file), 'utf8');
      const page = compile(source, { livePreview: {} });
      const parts = page.live;
      expect(parts, file).toBeDefined();
      if (parts === undefined) continue;
      const keys = parts.blocks.map((block) => block.key);
      expect(new Set(keys).size, file).toBe(keys.length);
      let at = 0;
      for (const block of parts.blocks) {
        const found = page.html.indexOf(block.html, at);
        expect(found, `${file} ${block.key}`).toBeGreaterThan(at);
        at = found + block.html.length;
        expect(['static', 'mount', 'remount']).toContain(block.life);
      }
      // A lifecycle motion recipe or a data table never patches in place.
      for (const block of parts.blocks) {
        if (/data-ak-motion="(?:tabs-slide|fade-swap)"|data-ak-data-table/u.test(block.html)) {
          expect(block.life, `${file} ${block.key}`).toBe('remount');
        }
      }
      expect(compile(source).html, file).not.toContain('data-ak-live-manifest');
    }
  });
});

describe('live patch payload', () => {
  it('carries markup only for blocks the viewer does not hold', () => {
    const { parts } = live([HERO, TEXT]);
    const first = parts.blocks[0];
    if (first === undefined) throw new Error('no block');
    const payload = livePatchPayload(parts, 3, new Set([first.hash]));
    expect(payload).toMatchObject({
      revision: 3,
      manifest: parts.manifest,
      order: ['intro', 'body'],
    });
    expect(payload.blocks.intro).toEqual({ hash: first.hash, life: first.life });
    expect(payload.blocks.body?.html).toContain('data-ak-live-key="body"');
  });

  it('bound and sanitize the have list', () => {
    expect([...haveHashes('abc,ABC,a-b,,def')]).toEqual(['abc', 'def']);
    const many = Array.from({ length: LIVE_HAVE_LIMIT + 40 }, (_, index) => `h${index}`).join(',');
    expect(haveHashes(many).size).toBe(LIVE_HAVE_LIMIT);
    expect(haveHashes(null).size).toBe(0);
  });
});
