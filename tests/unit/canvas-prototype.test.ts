import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareFrame } from '../../src/canvas/io/export-frame.js';
import { frameHtml } from '../../src/canvas/io/export-html.js';
import { compilePrototype } from '../../src/canvas/prototype/compile.js';
import { run } from '../../src/cli.js';
import {
  applyCommands,
  type Command,
  type DesignDocument,
  dependencyGraph,
  findCycles,
  type PrototypeLink,
  parseDesign,
  resetCommands,
  serializeDesign,
} from '../../src/design/index.js';
import { cardCalls, type Workspace, workspace } from './canvas-agent-fixture.js';

const fixture = readFileSync('fixtures/canvas/prototype/fieldnotes.akdesign', 'utf8');
function design(): DesignDocument {
  const parsed = parseDesign(fixture);
  if (!parsed.ok) throw new Error('invalid fixture');
  return parsed.document;
}
function clipped(rotation: number, x: number): DesignDocument {
  return {
    format: 'akdesign',
    version: 1,
    id: 'doc',
    children: ['screen'],
    nodes: {
      screen: {
        id: 'screen',
        type: 'artboard',
        clip: true,
        width: 384,
        height: 480,
        x: 435,
        y: -350,
        rotation,
        children: ['sample'],
      },
      sample: {
        id: 'sample',
        type: 'text',
        x,
        y: 220,
        width: 100,
        height: 32,
        text: 'OUTSIDE_LABEL',
        textStyle: { fontSize: 14 },
      },
    },
  };
}
const enter = (d: DesignDocument) => {
  const link = d.nodes.enter?.links?.[0];
  if (!link) throw new Error('missing guest action');
  return link;
};
const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const replace = (link: PrototypeLink) => set('enter', { links: [link] });

describe('typed prototype navigation', () => {
  it('round trips routes, including loops, outside the dependency graph', () => {
    const doc = design();
    expect(findCycles(dependencyGraph(doc))).toEqual([]);
    expect([...dependencyGraph(doc).keys()]).toEqual(['component:valley']);
    const copy = serializeDesign(doc);
    expect(parseDesign(copy)).toMatchObject({ ok: true, document: doc });
    const built = compilePrototype(doc, 'login');
    expect(built.screens).toEqual([
      { id: 'login', actions: 1 },
      { id: 'home', actions: 2 },
      { id: 'logout', actions: 2 },
    ]);
    expect(built.warnings).toEqual([]);
    expect(compilePrototype(design(), 'login').html === built.html).toBe(true);
    expect(serializeDesign(doc)).toBe(copy);
    // An ordinary single-frame handoff does not pick up the player or visit routes.
    const normal = frameHtml(prepareFrame(doc, 'login', 'html'));
    expect(normal.includes('data-transition')).toBe(false);
    expect(normal.includes('Confirm log out')).toBe(false);
  });

  it('rejects bad triggers, actions, transitions, labels and missing destinations at the native boundary', () => {
    for (const fields of [
      { to: 'absent' },
      { on: 'timer' },
      { action: 'send' },
      { transition: 'pulse' },
      { label: 'x'.repeat(97) },
    ]) {
      const doc = design();
      Object.assign(enter(doc), fields);
      expect(parseDesign(JSON.stringify(doc)).ok).toBe(false);
    }
    const doc = design();
    Object.assign(enter(doc), { to: 'enter' });
    expect(() => compilePrototype(doc, 'login')).toThrow(/top-level/);
    expect(() => compilePrototype(doc, 'absent')).toThrow(/top-level/);
  });

  it('does not publish hidden destinations or silently lose ambiguous or clipped hotspots', () => {
    const doc = design();
    Object.assign(doc.nodes.home as object, { hidden: true });
    expect(() => compilePrototype(doc, 'login')).toThrow(/hidden/);
    Object.assign(doc.nodes.home as object, { hidden: false });
    Object.assign(doc.nodes.enter as object, { x: -10 });
    expect(() => compilePrototype(doc, 'login')).toThrow(/fit/);
    Object.assign(doc.nodes.enter as object, { x: 0, y: 0 });
    expect(() => compilePrototype(doc, 'login')).toThrow(/clipped/);
    Object.assign(doc.nodes.enter as object, {
      x: 28,
      y: 503,
      links: [enter(doc), { on: 'hover', to: 'logout' }],
    });
    expect(() => compilePrototype(doc, 'login')).toThrow(/one trigger/);
    Object.assign(doc.nodes.enter as object, {
      links: [{ on: 'click', to: 'login', action: 'overlay' }],
    });
    expect(() => compilePrototype(doc, 'login')).toThrow(/itself/);
  });

  it('refuses edge contact and offscreen layers in the coordinates of a rotated clip', () => {
    for (const angle of [0, 45, 90])
      for (const x of [384, 454]) {
        const doc = clipped(angle, x);
        expect(() => compilePrototype(doc, 'screen')).toThrow(/offscreen/);
      }
    const doc = clipped(45, 454);
    Object.assign(doc.nodes.sample as object, { hidden: true });
    expect(compilePrototype(doc, 'screen').html).not.toContain('OUTSIDE');
  });

  it('checks the ink of each line even when its box is visible, including rounded corners', () => {
    const doc = clipped(45, 0);
    Object.assign(doc.nodes.screen as object, { radius: 140 });
    Object.assign(doc.nodes.sample as object, { text: 'X', y: 0 });
    expect(() => compilePrototype(doc, 'screen')).toThrow(/clipped text/);
    Object.assign(doc.nodes.sample as object, { x: 120, y: 458, text: 'Public\nPRIVATE' });
    expect(() => compilePrototype(doc, 'screen')).toThrow(/clipped text/);
    Object.assign(doc.nodes.sample as object, { y: 200 });
    expect(compilePrototype(doc, 'screen').html.includes('PRIVATE')).toBe(true);
  });

  it('allows a full-screen hotspot despite viewport rounding but refuses real overhang', () => {
    const doc = clipped(45, 0);
    const panel = doc.nodes.screen;
    if (panel?.type !== 'artboard') throw new Error('missing screen');
    Object.assign(panel, { x: 124, y: 130, children: [], links: [{ on: 'click', to: 'screen' }] });
    delete doc.nodes.sample;
    for (const rotation of [5, 27, 45, 225]) {
      panel.rotation = rotation;
      expect(compilePrototype(doc, 'screen').screens[0]?.actions).toBe(1);
    }
    // Without an ancestor clip, only the viewport can catch this overhang.
    panel.rotation = 0;
    panel.clip = false;
    panel.children = ['sample'];
    doc.nodes.sample = {
      id: 'sample',
      type: 'shape',
      shape: 'rectangle',
      x: 0.005,
      y: 0,
      width: 384,
      height: 480,
      links: [{ on: 'click', to: 'screen' }],
    };
    expect(() => compilePrototype(doc, 'screen')).toThrow(/clipped/);
  });

  it('requires common area across nested clips and the whole box for links', () => {
    const doc = clipped(0, 0);
    Object.assign(doc.nodes.screen as object, { children: ['nested'] });
    doc.nodes.nested = {
      id: 'nested',
      type: 'frame',
      clip: true,
      rotation: 45,
      x: 364,
      y: 140,
      width: 80,
      height: 100,
      children: ['sample'],
    };
    // Each clip overlaps a different part of the rectangle, with no shared area.
    doc.nodes.sample = {
      id: 'sample',
      type: 'shape',
      shape: 'rectangle',
      x: 75,
      y: 90,
      width: 20,
      height: 60,
    };
    expect(() => compilePrototype(doc, 'screen')).toThrow(/offscreen/);
    // The decoration can now be seen, but is only partially inside the clips.
    doc.nodes.sample.x = 35;
    expect(compilePrototype(doc, 'screen').screens[0]?.actions).toBe(0);
    doc.nodes.sample.links = [{ on: 'click', to: 'screen' }];
    expect(() => compilePrototype(doc, 'screen')).toThrow(/clipped|fit/);
    Object.assign(doc.nodes.nested as object, { x: 100, flipX: true });
    expect(() => compilePrototype(doc, 'screen')).toThrow(/clipped/);
    doc.nodes.sample.y = 40;
    expect(compilePrototype(doc, 'screen').screens[0]?.actions).toBe(1);
    // Inner clip boxes are not rounded to the precision of the viewport.
    for (const y of [40.00005, 40.005]) {
      doc.nodes.sample.y = y;
      expect(() => compilePrototype(doc, 'screen')).toThrow(/clipped/);
    }
  });

  it('publishes only reachable screens, visible content and escaped public labels', () => {
    const doc = design();
    Object.assign(doc.nodes.enter as object, {
      name: 'Private draft',
      links: [{ on: 'click', to: 'login', label: '" <script>unsafe</script>' }],
    });
    Object.assign(doc.nodes.stay as object, { text: 'private unreachable note' });
    const { screens, html } = compilePrototype(doc, 'login');
    expect(screens.length).toBe(1);
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(html.includes('&lt;script&gt;unsafe&lt;/script&gt;')).toBe(true);
    expect(
      /private draft|private unreachable note|login-valley|data-ak-|<form\b|fetch\(|localStorage|sessionStorage/i.test(
        html,
      ),
    ).toBe(false);
    expect(html.includes("default-src 'none'")).toBe(true);
  });

  it('checks motion and content locks on changes, ancestor effects, resets and instance overrides', () => {
    for (const aspect of ['content', 'motion']) {
      const doc = design();
      Object.assign(doc.nodes.login as object, { locks: { [aspect]: true } });
      const old = design();
      enter(old).transition = 'instant';
      for (const commands of [
        [replace(enter(old))],
        [set('enter', { links: [] })],
        [replace({ ...enter(doc), to: 'logout' })],
        resetCommands(doc, old, 'login', 'content'),
      ])
        expect(applyCommands(doc, commands)).toMatchObject({ ok: false, code: 'LOCKED' });
      expect(applyCommands(doc, [replace({ ...enter(doc), label: 'Begin' })]).ok).toBe(
        aspect === 'motion',
      );
      const instance = set('login-valley', { overrides: { sun: { links: [enter(old)] } } });
      expect(applyCommands(doc, [instance]).ok).toBe(false);
    }
  });
});

describe('opt-in prototype CLI', () => {
  let ws: Workspace;
  let file: string;
  let target: string;
  beforeEach(() => {
    ws = workspace(design());
    file = join(ws.root, 'cards.akdesign');
    target = join(ws.root, 'preview.html');
    vi.stubEnv('HOME', ws.home);
    vi.stubEnv('USERPROFILE', ws.home);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    ws.close();
  });
  async function cli(...args: string[]) {
    let out = '';
    let err = '';
    const code = await run(['canvas', ...args], {
      stdout: (line) => {
        out += line;
      },
      stderr: (line) => {
        err += line;
      },
    });
    return { code, err, result: out ? JSON.parse(out) : undefined };
  }

  it('writes one new HTML file only on explicit request', async () => {
    const original = ws.text();
    const args = ['prototype', file, '--frame', 'login', '--out', target, '--json'];
    expect(await cli(...args, '--dry-run')).toMatchObject({
      code: 0,
      result: { action: 'prototype', dryRun: true },
    });
    expect(existsSync(target)).toBe(false);
    for (const extra of ['--force', '--port', '--format'])
      expect((await cli(...args, extra, '4')).code).toBe(2);
    expect((await cli('prototype', file, '--out', target)).code).toBe(2);
    expect(existsSync(target)).toBe(false);
    expect(await cli(...args)).toMatchObject({
      code: 0,
      result: { ok: true, dryRun: false, warnings: [] },
    });
    expect(readFileSync(target, 'utf8').includes('aria-label="Log in as guest"')).toBe(true);
    writeFileSync(target, 'keep');
    expect(await cli(...args)).toMatchObject({
      code: 1,
      result: { error: { code: 'OUTPUT_EXISTS' } },
    });
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(ws.text()).toBe(original);
  });

  it('leaves the source alone and creates no file for a label outside a rotated clip', async () => {
    ws.write(clipped(45, 454));
    const original = ws.text();
    expect(
      await cli('prototype', file, '--frame', 'screen', '--out', target, '--json'),
    ).toMatchObject({
      code: 1,
      result: { error: { code: 'PROTOTYPE_UNSUPPORTED' } },
    });
    expect(existsSync(target)).toBe(false);
    expect(ws.text()).toBe(original);
  });

  it('blocks motion edits under an ordinary content grant or an isolated agent task', async () => {
    const original = ws.text();
    const { preview } = cardCalls(() => ws);
    const link = enter(ws.read());
    const grantId = ws.grant(['login'], { classes: ['content'] });
    for (const op of [
      replace({ ...link, transition: 'instant' }),
      replace({ ...link, action: 'overlay' }),
      replace({ ...link, on: 'hover' }),
      set('enter', { links: [{ on: 'click', to: 'home' }, link] }),
      set('enter', { links: [] }),
      set('login', { links: [link] }),
    ]) {
      const answer = await preview([op], { grantId });
      expect(answer).toMatchObject({
        ok: false,
        code: 'DOC_FORBIDDEN',
        rejected: [{ reason: 'not-allowed' }],
      });
    }
    expect((await preview([replace({ ...link, label: 'Start' })], { grantId })).ok).toBe(true);
    const labels = ['--agent', 'copy', '--task', 'intro'];
    const assigned = await cli('grant', file, '--ids', 'login', '--allow', 'content', ...labels);
    expect(assigned.code).toBe(0);
    const propose = async (op: Command) =>
      cli(
        'task',
        'propose',
        file,
        '--grant',
        assigned.result.grant.id,
        ...labels,
        '--revision',
        ws.revision(),
        '--args',
        JSON.stringify({ ops: [op] }),
      );
    expect(await propose(replace({ ...link, transition: 'dissolve' }))).toMatchObject({
      code: 1,
      result: { code: 'DOC_FORBIDDEN', rejected: [{ reason: 'not-allowed' }] },
    });
    expect(await propose(replace({ ...link, label: 'Start' }))).toMatchObject({
      code: 0,
      result: { ok: true },
    });
    expect(ws.text()).toBe(original);
  });

  it('also sees moving interactions inside a changed component', async () => {
    const doc = design();
    const valley = doc.nodes.valley;
    if (valley?.type !== 'component') throw new Error('missing component');
    const child = doc.nodes[(valley.children as string[])[0] as string];
    if (!child) throw new Error('missing child');
    child.links = [enter(doc)];
    doc.children.push('still');
    doc.nodes.still = { ...valley, id: 'still', x: 2300, children: [] };
    ws.write(doc);
    const { preview } = cardCalls(() => ws);
    const grantId = ws.grant(['login'], { classes: ['content'] });
    const result = await preview([set('login-valley', { component: 'still' })], { grantId });
    expect(result).toMatchObject({
      ok: false,
      rejected: expect.arrayContaining([
        expect.objectContaining({
          reason: 'not-allowed',
          message: expect.stringContaining('moving prototype'),
        }),
      ]),
    });
  });
});
