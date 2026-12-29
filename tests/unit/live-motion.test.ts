import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '../../src/index.js';
import { LiveSession } from '../../src/live/live-session.js';
import {
  LIVE_MOTION_CSS,
  LIVE_MOTION_KEYFRAMES,
  LIVE_MOTION_LIMITS,
  LIVE_MOTION_PRESETS,
  liveKeys,
  liveSkeletonKind,
} from '../../src/motion/live-motion.js';
import { auditMotionHtml } from '../../src/motion/motion-audit.js';
import { MOTION_KEYFRAMES } from '../../src/motion/recipes.js';
import { DEFAULT_REGISTRY } from '../../src/registry/registry.js';
import { motionDiagnostics, parseCssDeclarations } from '../../src/render/motion.js';

const SPEC = {
  version: 1,
  meta: { title: 'Live' },
  theme: { preset: 'swiss-clean' },
  blocks: [
    { type: 'hero', id: 'intro', title: 'Quarterly review', description: 'Built live.' },
    {
      type: 'chart',
      id: 'trend',
      title: 'Revenue',
      kind: 'line',
      labels: ['Q1', 'Q2', 'Q3'],
      series: [{ label: 'Revenue', values: [3, 5, 8] }],
    },
    { type: 'stats', items: [{ label: 'Users', value: '1,204' }] },
    { type: 'text', id: 'body', text: 'The quarter closed above plan.' },
  ],
};

const FIXTURES = join(__dirname, '../../fixtures/pages');

function blockMarks(html: string): string[] {
  return [...html.matchAll(/data-ak-live-block="(\w+)" data-ak-live-kind="(\w+)"/gu)].map(
    (match) => `${match[1]}:${match[2]}`,
  );
}

describe('live preview choreography in the compiler', () => {
  it('never reaches a page compiled without livePreview', () => {
    const plain = compile(SPEC);
    expect(compile(SPEC, {}).html).toBe(plain.html);
    for (const marker of [
      'data-ak-live-block',
      'ak-live-layer',
      'wireLiveMotion',
      'wireLiveFonts',
      '--ak-live',
    ]) {
      expect(plain.html).not.toContain(marker);
    }
  });

  it('marks every top-level block by author id or #index, with a kind from its type', () => {
    const { html } = compile(SPEC, {
      livePreview: { enter: ['trend', '#2', 'missing'], change: ['body'] },
    });
    expect(blockMarks(html)).toEqual(['hold:header', 'enter:chart', 'enter:card', 'change:text']);
    // The frame holds its paint until the faces are in, so nothing rewraps.
    expect(html).toContain('wireLiveFonts();');
    expect(html).toContain('wireLiveMotion();');
    // Arrivals inside a live frame belong to the choreography.
    expect(html).toContain("if (!el.closest('[data-ak-live-block]')) observer.observe(el);");
  });

  it('is deterministic for the same marks', () => {
    const marks = { livePreview: { enter: ['trend'], change: [] } };
    expect(compile(SPEC, marks).hash).toBe(compile(SPEC, marks).hash);
    expect(compile(SPEC, marks).hash).not.toBe(compile(SPEC).hash);
  });

  it('guards every animation and reuses the recipe keyframes', () => {
    expect(motionDiagnostics(parseCssDeclarations(LIVE_MOTION_CSS))).toEqual([]);
    expect(LIVE_MOTION_CSS).not.toMatch(/@keyframes/u);
    for (const name of LIVE_MOTION_KEYFRAMES) expect(MOTION_KEYFRAMES[name]).toBeDefined();
    expect(LIVE_MOTION_CSS).not.toMatch(/infinite/u);
    expect(LIVE_MOTION_CSS).toContain('@media print{.ak-live-layer{display:none!important}}');
  });

  it('defines each shared keyframes once beside recipes that use it', () => {
    const text = readFileSync(join(FIXTURES, 'motion-recipes.yaml'), 'utf8');
    const { html } = compile(text, { livePreview: { enter: [], change: [] } });
    for (const name of LIVE_MOTION_KEYFRAMES) {
      expect(html.split(`@keyframes ${name}{`).length - 1).toBe(1);
    }
  });

  it('settles under the theme motion policy: the guard never matches', () => {
    const spec = { ...SPEC, theme: { preset: 'swiss-clean', tokens: { 'motion-policy': 'none' } } };
    const { html } = compile(spec, { livePreview: { enter: ['trend'] } });
    expect(html).toContain('data-motion="none"');
    expect(html).not.toMatch(
      /@media \(prefers-reduced-motion:no-preference\)\{\[data-ak-live-play/u,
    );
  });

  it('compiles every fixture page as a live frame with a clean motion audit', () => {
    let checked = 0;
    for (const file of readdirSync(FIXTURES).filter((name) => name.endsWith('.yaml'))) {
      const text = readFileSync(join(FIXTURES, file), 'utf8');
      let plain: ReturnType<typeof compile>;
      try {
        plain = compile(text);
      } catch {
        continue; // fixtures that need a spec-file context are covered elsewhere
      }
      const keys = plain.ir.nodes
        .filter((node) => node.parentId === plain.ir.rootId)
        .map((_, index) => `#${index}`);
      const live = compile(text, { livePreview: { enter: keys } });
      const audit = auditMotionHtml(live.html);
      const rules = audit.findings.map((finding) => finding.rule);
      const before = new Set(auditMotionHtml(plain.html).findings.map((finding) => finding.rule));
      expect(
        rules.filter((rule) => !before.has(rule)),
        file,
      ).toEqual([]);
      expect(
        audit.findings.filter((finding) => finding.severity === 'error'),
        file,
      ).toEqual([]);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe('live presets and kinds', () => {
  it('maps every registered block type to a kind, never inventing content', () => {
    for (const definition of DEFAULT_REGISTRY.definitions) {
      expect(liveSkeletonKind(definition.type, definition.category)).toMatch(
        /^(header|text|card|list|chart|table|media|video|block)$/u,
      );
    }
    expect(liveSkeletonKind('chart')).toBe('chart');
    expect(liveSkeletonKind('data-table')).toBe('table');
    expect(liveSkeletonKind('video')).toBe('video');
    expect(liveSkeletonKind('grid', 'layout')).toBe('block');
    expect(liveSkeletonKind('unknown-type')).toBe('block');
  });

  it('describes bounded, one-shot presets that only play under full motion', () => {
    expect(LIVE_MOTION_PRESETS.map((preset) => preset.id)).toEqual([
      'skeleton-to-content',
      'frame-trace',
      'line-draw',
      'stagger-reveal',
      'figure-roll',
      'value-tween',
    ]);
    for (const preset of LIVE_MOTION_PRESETS) {
      expect(preset.states).toEqual(['full']);
      expect(preset.reduced.length).toBeGreaterThan(0);
    }
  });

  it('bounds the keys a frame request may name', () => {
    expect(liveKeys(null)).toEqual([]);
    expect(liveKeys('a, b,,a,#2')).toEqual(['a', 'b', '#2']);
    const many = Array.from({ length: 100 }, (_, index) => `k${index}`).join(',');
    expect(liveKeys(many)).toHaveLength(LIVE_MOTION_LIMITS.keysPerFrame);
    expect(liveKeys('x'.repeat(200))).toEqual([]);
  });
});

describe('live session frames', () => {
  function session() {
    const live = LiveSession.start({
      id: 'session-aaaaaaaaaaaa',
      owner: 'alice',
      now: new Date('2026-12-15T10:00:00.000Z'),
      theme: 'swiss-clean',
    });
    const outcome = live.update(
      {
        sessionId: live.id,
        baseRevision: 0,
        ops: SPEC.blocks.map((value) => ({ op: 'add', path: '/blocks/-', value })),
        idempotencyKey: 'all',
      },
      new Date('2026-12-15T10:00:01.000Z'),
    );
    if (!outcome.ok) throw new Error(JSON.stringify(outcome));
    return live;
  }

  it('drops keys outside the outline and keeps the final page exact', () => {
    const live = session();
    const frame = live.livePage({ enter: ['trend', 'nope'], change: ['trend', 'body'] });
    expect(blockMarks(frame?.html ?? '')).toEqual([
      'hold:header',
      'enter:chart',
      'hold:card',
      'change:text',
    ]);
    const final = live.page('final');
    const snapshot = live.snapshot({ includeSpec: true });
    if (!('spec' in snapshot)) throw new Error('no spec');
    expect(final?.html).toBe(compile(snapshot.spec).html);
    expect(final?.html).not.toContain('data-ak-live-block');
  });

  it('replays every block on request and caches frames per revision', () => {
    const live = session();
    const replay = live.livePage({ enter: [], change: [] }, true);
    expect(blockMarks(replay?.html ?? '').every((mark) => mark.startsWith('enter:'))).toBe(true);
    expect(live.livePage({ enter: [], change: [] }, true)).toBe(replay);
  });
});

describe('motion audit: hidden until script', () => {
  const page = (css: string) =>
    `<!doctype html><html><head><meta name="generator" content="@bestagentkits/render 1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><style>${css}</style></head><body></body></html>`;

  it('flags content hidden until the runtime marks it', () => {
    const rules = (css: string) => auditMotionHtml(page(css)).findings.map((f) => f.rule);
    expect(rules('[data-ak-animate]:not([data-ak-inview]){opacity:0}')).toContain(
      'html/hidden-until-script',
    );
    expect(rules('[data-ak-live-block="enter"]{visibility:hidden}')).toContain(
      'html/hidden-until-script',
    );
    expect(rules('[data-ak-animate][data-ak-inview] .x{opacity:0}')).not.toContain(
      'html/hidden-until-script',
    );
    expect(rules('.tooltip{opacity:0}')).not.toContain('html/hidden-until-script');
  });

  it.each([
    '[data-ak-animate]{opacity:0 !important}',
    '[data-ak-animate]{opacity:0!important}',
    '[data-ak-animate]{opacity: 0 ! important}',
    '[data-ak-animate]{opacity:.0}',
    '[data-ak-animate]{opacity:0.0}',
    '[data-ak-animate]{opacity: 0%}',
    '[data-ak-animate]{opacity:0.00% !important}',
    '[data-ak-animate]{opacity:-0}',
    '[data-ak-motion]{opacity:.0}',
    '[data-ak-animate]{visibility:hidden !important}',
  ])('flags every spelling of a hidden value: %s', (css) => {
    const rules = auditMotionHtml(page(css)).findings.map((f) => f.rule);
    expect(rules).toContain('html/hidden-until-script');
  });

  it.each([
    '[data-ak-animate]{opacity:.5}',
    '[data-ak-animate]{opacity:0.5 !important}',
    '[data-ak-animate]{opacity:50%}',
    '[data-ak-animate]{opacity:1}',
    '[data-ak-animate]{opacity:0.01}',
    '[data-ak-animate]{opacity:var(--ak-o)}',
    '[data-ak-animate]{visibility:visible}',
  ])('does not flag a visible value: %s', (css) => {
    const rules = auditMotionHtml(page(css)).findings.map((f) => f.rule);
    expect(rules).not.toContain('html/hidden-until-script');
  });
});
