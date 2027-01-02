/**
 * In-place live updates (#104) in a real browser, against the local loopback
 * live server: a simulated agent commits revisions while a viewer watches.
 * Checks that changed blocks are reconciled inside the open frame (no reload,
 * no network request from the frame, scroll position, focus and widget state
 * kept), that widgets mount and unmount without stacking listeners or 3D
 * contexts, that new assets, remount-only widgets and refused patches fall
 * back to a whole frame that keeps the reader's view, and records the cost of
 * both paths on a 70-block page.
 */

import { expect, type Frame, type Page, test } from '@playwright/test';
import { type LocalLiveServer, startLocalLiveServer } from '../../src/live/live-local-server.js';

let server: LocalLiveServer;

test.beforeEach(async () => {
  server = await startLocalLiveServer();
});

test.afterEach(async () => {
  await server.close();
});

type Op = { op: 'add' | 'replace' | 'remove'; path: string; value?: unknown };

const text = (id: string, words: string) => ({ type: 'text', id, text: words });
const para = (index: number) =>
  text(
    `p${index}`,
    `Paragraph ${index}. The team reviewed the quarter, compared it with the plan and wrote down what changed, why it changed and what happens next.`,
  );
const STATS = (users: string) => ({
  type: 'stats',
  id: 'kpis',
  items: [
    { label: 'Revenue', value: '$1.2M' },
    { label: 'Users', value: users },
  ],
});
const TABS = (extra: string) => ({
  type: 'tabs',
  id: 'modes',
  items: [
    { id: 'tab-a', title: 'Basic', text: `Basic view ${extra}` },
    { id: 'tab-b', title: 'Advanced', text: `Advanced view ${extra}` },
    { id: 'tab-c', title: 'Raw', text: `Raw view ${extra}` },
  ],
});
const CHART = {
  type: 'chart',
  id: 'trend',
  title: 'Weekly active users',
  kind: 'line',
  labels: ['W1', 'W2', 'W3', 'W4'],
  series: [{ label: 'Web', values: [120, 160, 150, 210] }],
};

const ACCORDION = {
  type: 'accordion',
  id: 'faq',
  title: 'Details',
  items: [
    {
      title: 'Why native controls?',
      text: 'The platform already handles the keyboard.',
    },
    {
      title: 'Why a closed list?',
      text: 'A closed vocabulary can be validated.',
    },
  ],
};
const CAROUSEL = {
  type: 'carousel',
  id: 'steps',
  ariaLabel: 'Guided steps',
  items: [
    { title: 'Step one', text: 'Buttons, keyboard and swipe.' },
    { title: 'Step two', text: 'Focus follows the slide.' },
    { title: 'Step three', text: 'There is no autoplay.' },
  ],
};
const SLIDER = {
  type: 'slider',
  id: 'confidence',
  label: 'Confidence',
  min: 0,
  max: 100,
  step: 5,
  value: 80,
  on: { change: { action: 'set-value', path: 'state.confidence' } },
};
const SEARCH = {
  type: 'search',
  id: 'finder',
  label: 'Filter plans',
  placeholder: 'Filter by name',
  on: { filter: { action: 'filter', target: 'plans', match: 'text' } },
};
const PLANS = (extra: string) => ({
  type: 'list',
  id: 'plans',
  title: 'Plans',
  items: [
    { text: `Starter ${extra}` },
    { text: `Team plan ${extra}` },
    { text: `Enterprise ${extra}` },
  ],
});

async function start(input: Record<string, unknown> = {}) {
  const outcome = await server.registry.start('local', {
    title: 'Live',
    theme: 'swiss-clean',
    ...input,
  });
  if (!('previewUrl' in outcome)) throw new Error('no preview');
  return outcome;
}

let keys = 0;
function apply(sessionId: string, ops: Op[]): number {
  const snapshot = server.registry.snapshot('local', sessionId);
  if (!('revision' in snapshot)) throw new Error('no session');
  keys += 1;
  const outcome = server.registry.update('local', {
    sessionId,
    baseRevision: snapshot.revision,
    ops,
    idempotencyKey: `k${keys}`,
  });
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return outcome.revision;
}
/** Add blocks at the end, in as few commits as the 64-operation limit allows. */
function add(sessionId: string, blocks: unknown[]): number {
  let revision = 0;
  for (let at = 0; at < blocks.length; at += 64) {
    revision = apply(
      sessionId,
      blocks.slice(at, at + 64).map((value) => ({ op: 'add', path: '/blocks/-', value })),
    );
  }
  return revision;
}

/**
 * How long a `@gl` test waits for a revision or a scene. On software GL a CI
 * runner shared with other shards takes well over the 5 s default to load the
 * 3D runtime, compile a scene's shaders and answer the shell, before the
 * revision label can change; the wait still ends at the first match.
 */
const GL_WAIT_MS = 30_000;

/** Wait for a revision and say how the shell applied it. */
async function shown(page: Page, revision: number, timeout?: number): Promise<string | undefined> {
  await expect(page.locator('#rev')).toHaveText(
    `Revision ${revision}`,
    timeout === undefined ? {} : { timeout },
  );
  return (await page.locator('#stage').getAttribute('data-update')) ?? undefined;
}

async function frameOf(page: Page): Promise<Frame> {
  const handle = await page.locator('#stage iframe').last().elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error('no frame');
  return frame;
}

const keysIn = (frame: Frame) =>
  frame.evaluate(() =>
    [...document.querySelectorAll('#ak-main-content > [data-ak-live-key]')].map((el) =>
      el.getAttribute('data-ak-live-key'),
    ),
  );

/** Net listeners on window and document, counted from before the page's script. */
const COUNT_LISTENERS = () => {
  const w = window as unknown as { __listeners: number };
  w.__listeners = 0;
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (this: EventTarget, ...args) {
    if (this === window || this === document) w.__listeners += 1;
    return add.apply(this, args as Parameters<typeof add>);
  };
  EventTarget.prototype.removeEventListener = function (this: EventTarget, ...args) {
    if (this === window || this === document) w.__listeners -= 1;
    return remove.apply(this, args as Parameters<typeof remove>);
  };
};

test('a new or replaced block appears in the open frame, without a reload or a frame request', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  const frameRequests: string[] = [];
  const fromFrame: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/frame?')) frameRequests.push(request.url());
    if (request.frame() !== page.mainFrame() && !request.isNavigationRequest())
      fromFrame.push(request.url());
  });
  await page.goto(previewUrl);
  expect(await shown(page, add(sessionId, [text('a', 'First block.')]))).toBe('frame');
  const frame = await frameOf(page);
  await frame.evaluate(() => {
    (window as unknown as { __marker: number }).__marker = 1;
  });
  expect(await shown(page, add(sessionId, [text('b', 'Second block.')]))).toBe('patch');
  expect(
    await shown(
      page,
      apply(sessionId, [{ op: 'replace', path: '/blocks/@a/text', value: 'Edited.' }]),
    ),
  ).toBe('patch');
  // Same document: the marker survives, and there is still one frame.
  expect(await frame.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBe(1);
  await expect(page.locator('#stage iframe')).toHaveCount(1);
  expect(frameRequests).toHaveLength(1);
  expect(fromFrame.filter((url) => !url.startsWith('data:'))).toEqual([]);
  expect(await keysIn(frame)).toEqual(['a', 'b']);
  await expect(frame.locator('[data-ak-live-key="a"]')).toContainText('Edited.');
  // Removal and reordering apply in place too.
  expect(
    await shown(
      page,
      apply(sessionId, [
        { op: 'remove', path: '/blocks/@a' },
        { op: 'add', path: '/blocks/0', value: text('c', 'Now first.') },
      ]),
    ),
  ).toBe('patch');
  expect(await keysIn(frame)).toEqual(['c', 'b']);
  await expect(page.locator('#say')).toContainText('Preview updated to revision');
});

test('a first table and a first hero patch in place, and the page title makes way', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  expect(await shown(page, add(sessionId, [text('a', 'First block.')]))).toBe('frame');
  const frame = await frameOf(page);
  const headings = () => frame.locator('#ak-main-content h1');
  await expect(headings()).toHaveText(['Live']);
  const table = { type: 'table', id: 'grid', columns: ['Step'], rows: [['Build']] };
  expect(await shown(page, add(sessionId, [table]))).toBe('patch');
  const hero = { type: 'hero', id: 'intro', title: 'Release review' };
  expect(
    await shown(page, apply(sessionId, [{ op: 'add', path: '/blocks/0', value: hero }])),
  ).toBe('patch');
  await expect(headings()).toHaveText(['Release review']);
  expect(await keysIn(frame)).toEqual(['intro', 'a', 'grid']);
  expect(await shown(page, apply(sessionId, [{ op: 'remove', path: '/blocks/@intro' }]))).toBe(
    'patch',
  );
  await expect(headings()).toHaveText(['Live']);
  // The title stays above the blocks it heads.
  expect(
    await frame.evaluate(() => document.getElementById('ak-main-content')?.children[0]?.className),
  ).toBe('ak-page-title');
});

test('the reader keeps their place while blocks above them change', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    add(
      sessionId,
      Array.from({ length: 30 }, (_, index) => para(index)),
    ),
  );
  const frame = await frameOf(page);
  await frame.evaluate(() => {
    document.querySelector('[data-ak-live-key="p15"]')?.scrollIntoView({ behavior: 'instant' });
    window.scrollBy({ top: -40, behavior: 'instant' });
  });
  const before = await frame.evaluate(() => ({
    y: window.scrollY,
    top: document.querySelector('[data-ak-live-key="p15"]')?.getBoundingClientRect().top ?? 0,
  }));
  expect(before.y).toBeGreaterThan(500);
  // Longer text above the reader, a new block at the top, one below.
  const revision = apply(sessionId, [
    {
      op: 'replace',
      path: '/blocks/@p2/text',
      value: `${'A much longer paragraph. '.repeat(40)}`,
    },
    {
      op: 'add',
      path: '/blocks/0',
      value: text('top', 'A new opening block.'),
    },
    { op: 'add', path: '/blocks/-', value: text('end', 'A closing block.') },
  ]);
  expect(await shown(page, revision)).toBe('patch');
  const after = await frame.evaluate(() => ({
    y: window.scrollY,
    top: document.querySelector('[data-ak-live-key="p15"]')?.getBoundingClientRect().top ?? 0,
  }));
  expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
  expect(after.y).toBeGreaterThan(before.y);
});

test('a replaced widget remounts once, keeps its selection and focus, and stacks no listeners', async ({
  page,
}) => {
  await page.addInitScript(COUNT_LISTENERS);
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, add(sessionId, [text('a', 'Intro.'), TABS('v0')]));
  const frame = await frameOf(page);
  const tabs = frame.locator('[data-ak-live-key="modes"] [role="tab"]');
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  const baseline = await frame.evaluate(
    () => (window as unknown as { __listeners: number }).__listeners,
  );
  for (let round = 1; round <= 5; round += 1) {
    await tabs.nth(1).focus();
    const revision = apply(sessionId, [
      { op: 'replace', path: '/blocks/@modes', value: TABS(`v${round}`) },
    ]);
    expect(await shown(page, revision)).toBe('patch');
    await expect(frame.locator('[data-ak-live-key="modes"]')).toContainText(
      `Advanced view v${round}`,
    );
    // The reader's tab is still selected and focused in the new block.
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    expect(
      await frame.evaluate(() => document.activeElement?.getAttribute('data-ak-tab-id') ?? ''),
    ).toContain('tab-b');
  }
  const net = await frame.evaluate(
    () => (window as unknown as { __listeners: number }).__listeners,
  );
  expect(net).toBe(baseline);
  // One click selects once: a stacked listener would announce twice or skip.
  await tabs.nth(2).click();
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(
    frame.locator('[data-ak-live-key="modes"] [role="tabpanel"]:not([hidden])'),
  ).toHaveCount(1);
});

test('a changed figure rolls from its old value, and the real text is the new value', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, add(sessionId, [text('a', 'Intro.'), STATS('12,480')]));
  const frame = await frameOf(page);
  await frame.evaluate(() => {
    const w = window as unknown as { __rolled: string[] };
    w.__rolled = [];
    new MutationObserver(() => {
      const shown = document.querySelector('[data-ak-live-key="kpis"] dd span[aria-hidden]');
      if (shown) w.__rolled.push(shown.textContent ?? '');
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  const revision = apply(sessionId, [
    { op: 'replace', path: '/blocks/@kpis', value: STATS('13,020') },
  ]);
  expect(await shown(page, revision)).toBe('patch');
  // Assistive technology reads the new value at once.
  await expect(frame.locator('[data-ak-live-key="kpis"] dd').nth(1).locator('.ak-sr')).toHaveText(
    '13,020',
  );
  await expect
    .poll(() =>
      frame.evaluate(
        () => document.querySelectorAll('[data-ak-live-key="kpis"] dd')[1]?.textContent,
      ),
    )
    .toBe('13,020');
  const rolled = await frame.evaluate(() => (window as unknown as { __rolled: string[] }).__rolled);
  expect(rolled[0]).toBe('12,480');
  expect(rolled.some((value) => value !== '12,480' && value !== '13,020')).toBe(true);
});

test('reduced motion applies the same update at once, with nothing rolling or drawn', async ({
  browser,
}) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, add(sessionId, [STATS('12,480')]));
  const frame = await frameOf(page);
  const revision = apply(sessionId, [
    { op: 'replace', path: '/blocks/@kpis', value: STATS('13,020') },
  ]);
  expect(await shown(page, revision)).toBe('patch');
  expect(
    await frame.evaluate(() => ({
      text: document.querySelectorAll('[data-ak-live-key="kpis"] dd')[1]?.textContent,
      layer: document.querySelectorAll('.ak-live-layer, [data-ak-live-play]').length,
      roll: document.querySelectorAll('dd span[aria-hidden]').length,
    })),
  ).toEqual({ text: '13,020', layer: 0, roll: 0 });
  await context.close();
});

test('a feature the frame has never loaded brings a whole frame that keeps the reader in place', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    add(sessionId, [
      TABS('v0'),
      ACCORDION,
      CAROUSEL,
      ...Array.from({ length: 20 }, (_, index) => para(index)),
    ]),
  );
  const first = await frameOf(page);
  // The reader's widget state in blocks the next revision leaves unchanged.
  await first.locator('[data-ak-live-key="modes"] [role="tab"]').nth(1).click();
  await first.locator('[data-ak-live-key="faq"] summary').nth(1).click();
  await first.locator('[data-ak-live-key="steps"] [data-ak-carousel="next"]').click();
  const widgets = (frame: Frame) =>
    frame.evaluate(() => ({
      tab: [...document.querySelectorAll('[data-ak-live-key="modes"] [role="tab"]')].findIndex(
        (tab) => tab.getAttribute('aria-selected') === 'true',
      ),
      open: [...document.querySelectorAll('[data-ak-live-key="faq"] details')].map(
        (details) => (details as HTMLDetailsElement).open,
      ),
      slide: [...document.querySelectorAll('[data-ak-live-key="steps"] [data-ak-slide]')].findIndex(
        (slide) => !(slide as HTMLElement).hidden,
      ),
    }));
  const held = await widgets(first);
  expect(held.tab).toBe(1);
  expect(held.open).toContain(true);
  expect(held.slide).toBe(1);
  await first.evaluate(() =>
    document.querySelector('[data-ak-live-key="p10"]')?.scrollIntoView({ behavior: 'instant' }),
  );
  const top = await first.evaluate(
    () => document.querySelector('[data-ak-live-key="p10"]')?.getBoundingClientRect().top ?? -1,
  );
  // A chart after static text: new feature sheet, so a new frame.
  expect(await shown(page, add(sessionId, [CHART]))).toBe('frame');
  await expect(page.locator('#stage iframe')).toHaveCount(1);
  const next = await frameOf(page);
  expect(next).not.toBe(first);
  const view = await next.evaluate(() => {
    const line = document.querySelector('[data-ak-live-key="trend"] .ak-chart-line');
    return {
      top: document.querySelector('[data-ak-live-key="p10"]')?.getBoundingClientRect().top ?? -1,
      stroke: line ? getComputedStyle(line).stroke : 'missing',
      script: document.querySelectorAll('script').length,
    };
  });
  expect(Math.abs(view.top - top)).toBeLessThanOrEqual(2);
  // Tabs, disclosures and slides of the unchanged blocks survive the new frame.
  expect(await widgets(next)).toEqual(held);
  expect(view.stroke).not.toBe('none');
  expect(view.stroke).not.toBe('missing');
  // The next revision patches the new frame in place again.
  expect(await shown(page, add(sessionId, [text('after', 'After the chart.')]))).toBe('patch');
});

test('a widget without an in-place lifecycle reloads the frame and keeps the edited field', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    add(sessionId, [
      text('a', 'Intro.'),
      {
        type: 'text-input',
        id: 'owner',
        label: 'Owner',
        placeholder: 'Team or person',
      },
    ]),
  );
  const first = await frameOf(page);
  await first.locator('[data-ak-live-key="owner"] input').fill('Platform team');
  const revision = apply(sessionId, [
    { op: 'replace', path: '/blocks/@owner/label', value: 'Owning team' },
  ]);
  expect(await shown(page, revision)).toBe('frame');
  const next = await frameOf(page);
  await expect(next.locator('[data-ak-live-key="owner"]')).toContainText('Owning team');
  await expect(next.locator('[data-ak-live-key="owner"] input')).toHaveValue('Platform team');
});

test('rapid and out-of-order updates end on the latest revision with every block once', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, add(sessionId, [text('a', 'Start.')]));
  let revision = 0;
  for (let index = 0; index < 12; index += 1) {
    revision = add(sessionId, [text(`r${index}`, `Rapid ${index}.`)]);
    if (index % 3 === 0) {
      revision = apply(sessionId, [
        {
          op: 'replace',
          path: '/blocks/@a/text',
          value: `Start, edit ${index}.`,
        },
      ]);
    }
  }
  await shown(page, revision);
  const frame = await frameOf(page);
  expect(await keysIn(frame)).toEqual([
    'a',
    ...Array.from({ length: 12 }, (_, index) => `r${index}`),
  ]);
  await expect(frame.locator('[data-ak-live-key="a"]')).toContainText('Start, edit 9.');
  // A stale patch is refused by the frame and changes nothing.
  const refused = await frame.evaluate(() => {
    const before = document.body.innerHTML.length;
    window.postMessage(
      {
        ak: 'live-shell',
        type: 'patch',
        patch: { order: [], blocks: {}, manifest: 'x' },
      },
      '*',
    );
    return before;
  });
  expect(await frame.evaluate(() => document.body.innerHTML.length)).toBe(refused);
  expect(await keysIn(frame)).toHaveLength(13);
});

test('print and a paused viewer still read the whole patched page', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, add(sessionId, [text('a', 'Intro.')]));
  expect(await shown(page, add(sessionId, [STATS('1,000')]))).toBe('patch');
  const frame = await frameOf(page);
  await page.emulateMedia({ media: 'print' });
  await expect(frame.locator('[data-ak-live-key="kpis"]')).toBeVisible();
  await expect(frame.locator('.ak-live-layer')).toHaveCount(0);
  await page.emulateMedia({ media: 'screen' });
  await page.getByRole('button', { name: 'Pause updates' }).click();
  const held = add(sessionId, [text('b', 'While paused.')]);
  await page.waitForTimeout(300);
  await expect(frame.locator('[data-ak-live-key="b"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Resume updates' }).click();
  expect(await shown(page, held)).toBe('patch');
  await expect(frame.locator('[data-ak-live-key="b"]')).toHaveText('While paused.');
});

test('a restored field reaches the widgets that read it in a whole frame', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  const low = {
    type: 'text',
    id: 'low',
    text: 'Low confidence.',
    visibleWhen: { path: 'state.confidence', equals: '20' },
  };
  await shown(
    page,
    apply(sessionId, [
      { op: 'add', path: '/state', value: { confidence: '80' } },
      ...[text('a', 'Intro.'), SLIDER, low].map((value) => ({
        op: 'add' as const,
        path: '/blocks/-',
        value,
      })),
    ]),
  );
  const first = await frameOf(page);
  await expect(first.locator('[data-ak-live-key="low"]')).toBeHidden();
  await first.locator('[data-ak-live-key="confidence"] input').fill('20');
  await expect(first.locator('[data-ak-slider-output]')).toHaveText('20');
  await expect(first.locator('[data-ak-live-key="low"]')).toBeVisible();
  // A chart is a new feature sheet: the shell loads a whole frame.
  expect(await shown(page, add(sessionId, [CHART]))).toBe('frame');
  const next = await frameOf(page);
  await expect(next.locator('[data-ak-live-key="confidence"] input')).toHaveValue('20');
  await expect(next.locator('[data-ak-slider-output]')).toHaveText('20');
  // The bound state follows the restored value: the set-value binding ran.
  await expect(next.locator('[data-ak-live-key="low"]')).toBeVisible();
});

test('an active search keeps filtering a list a revision replaces in place', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, add(sessionId, [SEARCH, PLANS('v0')]));
  const frame = await frameOf(page);
  const visible = frame.locator('[data-ak-live-key="plans"] [data-ak-filter-item]:not([hidden])');
  await frame.locator('[data-ak-live-key="finder"] input').fill('team');
  await expect(visible).toHaveCount(1);
  const revision = apply(sessionId, [
    { op: 'replace', path: '/blocks/@plans', value: PLANS('v1') },
  ]);
  expect(await shown(page, revision)).toBe('patch');
  await expect(frame.locator('[data-ak-live-key="plans"]')).toContainText('Team plan v1');
  await expect(frame.locator('[data-ak-live-key="finder"] input')).toHaveValue('team');
  await expect(visible).toHaveCount(1);
  await expect(visible).toContainText('Team plan v1');
});

test('a sync never runs the author actions again: next and toggle hold across patches and a whole frame', async ({
  page,
}) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  const pace = (label: string) => ({
    type: 'slider',
    id: 'pace',
    label,
    min: 0,
    max: 100,
    step: 5,
    value: 50,
    on: { change: { action: 'next', target: 'steps' } },
  });
  const depth = (label: string) => ({
    type: 'slider',
    id: 'depth',
    label,
    min: 0,
    max: 100,
    step: 5,
    value: 50,
    on: { change: { action: 'toggle', target: 'faq-item-1' } },
  });
  await shown(
    page,
    add(sessionId, [text('a', 'Intro.'), pace('Pace'), depth('Depth'), CAROUSEL, ACCORDION]),
  );
  const first = await frameOf(page);
  const held = (frame: Frame) =>
    frame.evaluate(() => ({
      slide: [...document.querySelectorAll('[data-ak-live-key="steps"] [data-ak-slide]')].findIndex(
        (slide) => !(slide as HTMLElement).hidden,
      ),
      open: [...document.querySelectorAll('[data-ak-live-key="faq"] details')].map(
        (details) => (details as HTMLDetailsElement).open,
      ),
    }));
  // One reader drag on each slider: the carousel moves once, the section opens.
  await first.locator('[data-ak-live-key="pace"] input').fill('20');
  await first.locator('[data-ak-live-key="depth"] input').fill('40');
  const after = { slide: 1, open: [true, true] };
  expect(await held(first)).toEqual(after);
  for (let round = 1; round <= 2; round += 1) {
    const revision = apply(sessionId, [
      { op: 'replace', path: '/blocks/@pace', value: pace(`Pace v${round}`) },
      {
        op: 'replace',
        path: '/blocks/@depth',
        value: depth(`Depth v${round}`),
      },
    ]);
    expect(await shown(page, revision)).toBe('patch');
    await expect(first.locator('[data-ak-live-key="pace"]')).toContainText(`Pace v${round}`);
    await expect(first.locator('[data-ak-live-key="pace"] input')).toHaveValue('20');
    expect(await held(first)).toEqual(after);
  }
  expect(await shown(page, add(sessionId, [CHART]))).toBe('frame');
  const next = await frameOf(page);
  await expect(next.locator('[data-ak-live-key="pace"] input')).toHaveValue('20');
  await expect(next.locator('[data-ak-live-key="depth"] input')).toHaveValue('40');
  expect(await held(next)).toEqual(after);
});

test('the caret of the field being typed in stays where the reader left it', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, add(sessionId, [SEARCH, PLANS('v0')]));
  const first = await frameOf(page);
  const field = first.locator('[data-ak-live-key="finder"] input');
  await field.fill('team');
  await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(2, 2));
  const caret = (frame: Frame) =>
    frame.evaluate(() => {
      const active = document.activeElement as HTMLInputElement | null;
      return {
        search: active?.hasAttribute('data-ak-search') ?? false,
        start: active?.selectionStart,
        end: active?.selectionEnd,
      };
    });
  const revision = apply(sessionId, [
    {
      op: 'replace',
      path: '/blocks/@finder',
      value: { ...SEARCH, label: 'Filter the plans' },
    },
  ]);
  expect(await shown(page, revision)).toBe('patch');
  await expect(first.locator('[data-ak-live-key="finder"]')).toContainText('Filter the plans');
  expect(await caret(first)).toEqual({ search: true, start: 2, end: 2 });
  await page.keyboard.type('X');
  await expect(field).toHaveValue('teXam');
  // The whole-frame path keeps the caret too.
  await field.evaluate((input: HTMLInputElement) => input.setSelectionRange(1, 3, 'backward'));
  expect(await shown(page, add(sessionId, [CHART]))).toBe('frame');
  const next = await frameOf(page);
  await expect(next.locator('[data-ak-live-key="finder"] input')).toHaveValue('teXam');
  expect(await caret(next)).toEqual({ search: true, start: 1, end: 3 });
  expect(
    await next.evaluate(() => (document.activeElement as HTMLInputElement).selectionDirection),
  ).toBe('backward');
  await page.keyboard.type('Y');
  await expect(next.locator('[data-ak-live-key="finder"] input')).toHaveValue('tYam');
});

test('two searches on one list re-apply the one the reader typed in last', async ({ page }) => {
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  const second = { ...SEARCH, id: 'finder-two', label: 'Filter plans again' };
  await shown(page, add(sessionId, [SEARCH, second, PLANS('v0')]));
  const frame = await frameOf(page);
  const visible = (at: Frame) =>
    at.locator('[data-ak-live-key="plans"] [data-ak-filter-item]:not([hidden])');
  await frame.locator('[data-ak-live-key="finder-two"] input').fill('team');
  await frame.locator('[data-ak-live-key="finder"] input').fill('enter');
  await expect(visible(frame)).toHaveCount(1);
  await expect(visible(frame)).toContainText('Enterprise v0');
  const revision = apply(sessionId, [
    { op: 'replace', path: '/blocks/@plans', value: PLANS('v1') },
  ]);
  expect(await shown(page, revision)).toBe('patch');
  await expect(frame.locator('[data-ak-live-key="plans"]')).toContainText('Team plan v1');
  await expect(visible(frame)).toHaveCount(1);
  await expect(visible(frame)).toContainText('Enterprise v1');
  // A whole frame restores both fields and applies the same last search.
  expect(await shown(page, add(sessionId, [CHART]))).toBe('frame');
  const next = await frameOf(page);
  await expect(next.locator('[data-ak-live-key="finder-two"] input')).toHaveValue('team');
  await expect(visible(next)).toHaveCount(1);
  await expect(visible(next)).toContainText('Enterprise v1');
});

test('a restored review answer reaches the saved feedback in a whole frame', async ({ page }) => {
  // The live frame is sandboxed, so it has no storage of its own: an in-memory
  // one per frame shows what the review runtime saved after the restore.
  await page.addInitScript(() => {
    const items = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => (items.has(key) ? items.get(key) : null),
        setItem: (key: string, value: string) => void items.set(key, String(value)),
        removeItem: (key: string) => void items.delete(key),
      },
    });
  });
  const decision = (question: string) => ({
    type: 'decision',
    id: 'rollback',
    question,
    options: [
      { label: 'Flip the routing flag', recommended: true },
      { label: 'Point DNS back to the old gateway' },
    ],
  });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(
    page,
    add(sessionId, [text('a', 'Intro.'), decision('Rollback?'), { type: 'feedback' }]),
  );
  const first = await frameOf(page);
  await first.getByLabel('Point DNS back to the old gateway').check();
  await first.locator('[data-ak-decision-note]').fill('DNS is cached for an hour.');
  await first.locator('[data-ak-feedback-general]').fill('Ship after the mirror week.');
  const saved = (frame: Frame) =>
    frame.evaluate(() => {
      const storage = window.localStorage as unknown as { getItem(key: string): string | null };
      const key = `ak-render-review:${document.querySelector('[data-ak-feedback]')?.getAttribute('data-ak-review-key')}`;
      const store = JSON.parse(storage.getItem(key) || 'null') as {
        general: string;
        decisions: Record<string, { choice: string; note: string }>;
      } | null;
      return store && { general: store.general, rollback: store.decisions.rollback };
    });
  const expected = {
    general: 'Ship after the mirror week.',
    rollback: { choice: 'Point DNS back to the old gateway', note: 'DNS is cached for an hour.' },
  };
  expect(await saved(first)).toEqual(expected);
  // A review block has no in-place lifecycle: the edit brings a whole frame.
  const revision = apply(sessionId, [
    { op: 'replace', path: '/blocks/@rollback', value: decision('How do we roll back?') },
  ]);
  expect(await shown(page, revision)).toBe('frame');
  const next = await frameOf(page);
  await expect(next.locator('[data-ak-live-key="rollback"]')).toContainText('How do we roll back?');
  await expect(next.locator('[data-ak-decision-note]')).toHaveValue('DNS is cached for an hour.');
  await expect(next.getByLabel('Point DNS back to the old gateway')).toBeChecked();
  // The fresh frame starts with nothing saved; the restore syncs the answers into its store.
  await expect.poll(() => saved(next)).toEqual(expected);
});

test('a frame swapped before its restore answer still takes the next revision in place', async ({
  page,
}) => {
  // Hold every frame's restore well past the shell's 400 ms swap timeout.
  await page.addInitScript(() => {
    if (window.parent === window) return;
    const add = window.addEventListener;
    window.addEventListener = function (
      this: Window,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === 'message' && typeof listener === 'function') {
        const inner = listener;
        const held = function (this: Window, event: MessageEvent) {
          const data = event.data as { ak?: string; type?: string } | null;
          if (data?.ak === 'live-shell' && data.type === 'restore') {
            setTimeout(() => inner.call(this, event), 1500);
            return;
          }
          inner.call(this, event);
        };
        return add.call(this, type, held as EventListener, options);
      }
      return add.call(this, type, listener, options);
    } as typeof window.addEventListener;
  });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, add(sessionId, [text('a', 'Intro.')]));
  const started = Date.now();
  expect(await shown(page, add(sessionId, [CHART]))).toBe('frame');
  // Swapped on the timeout, not on the (held) restore answer.
  expect(Date.now() - started).toBeLessThan(1500);
  expect(await shown(page, add(sessionId, [text('b', 'After the swap.')]))).toBe('patch');
  await expect((await frameOf(page)).locator('[data-ak-live-key="b"]')).toHaveText(
    'After the swap.',
  );
});

test('a 70-block page with charts and a large table patches in place; costs recorded', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const rows = Array.from({ length: 200 }, (_, index) => [`Region ${index}`, String(index * 3)]);
  const blocks: unknown[] = [];
  for (let index = 0; index < 66; index += 1) {
    blocks.push(index % 11 === 5 ? { ...CHART, id: `c${index}` } : para(index));
  }
  blocks.push({ type: 'table', id: 'big', columns: ['Region', 'Value'], rows });
  blocks.push(STATS('100'), text('tail', 'End.'), text('tail2', 'End two.'));
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  const loadStarted = Date.now();
  await shown(page, add(sessionId, blocks));
  const frameMs = Date.now() - loadStarted;
  const frame = await frameOf(page);
  expect(await keysIn(frame)).toHaveLength(70);
  const patchMs: number[] = [];
  for (let round = 0; round < 10; round += 1) {
    const began = Date.now();
    const revision = apply(sessionId, [
      // Paragraphs only: block 5 is a chart.
      {
        op: 'replace',
        path: `/blocks/@p${round < 5 ? round : round + 1}/text`,
        value: `Revised ${round}.`,
      },
      {
        op: 'replace',
        path: '/blocks/@kpis',
        value: STATS(String(100 + round * 7)),
      },
    ]);
    expect(await shown(page, revision)).toBe('patch');
    patchMs.push(Date.now() - began);
  }
  await expect(frame.locator('[data-ak-live-key="p10"]')).toHaveText('Revised 9.');
  expect(await keysIn(frame)).toHaveLength(70);
  await expect(page.locator('#stage iframe')).toHaveCount(1);
  // The fallback for comparison: a whole motion-off frame of the same page.
  await page.locator('#stage').evaluate((stage) => stage.removeAttribute('data-update'));
  const reloadStarted = Date.now();
  await page.getByRole('button', { name: 'Disable animations' }).click();
  await expect(page.locator('#stage')).toHaveAttribute('data-update', 'frame');
  const reloadMs = Date.now() - reloadStarted;
  const sorted = [...patchMs].sort((a, b) => a - b);
  console.log(
    'live-reconcile-cost',
    JSON.stringify({
      blocks: 70,
      firstFrameMs: frameMs,
      reloadFrameMs: reloadMs,
      patchP50Ms: sorted[Math.floor(sorted.length / 2)],
      patchMaxMs: sorted.at(-1),
    }),
  );
});

test('a replaced 3D scene releases its WebGL context @gl', async ({ page }) => {
  const scene = (label: string) => ({
    type: 'bars-3d',
    id: 'bars',
    title: `Cash ${label}`,
    summary: 'Operating cash by quarter.',
    categories: [
      { id: 'q1', label: 'Q1' },
      { id: 'q2', label: 'Q2' },
    ],
    series: [{ id: 'ops', label: 'Operations' }],
    values: [[42], [38]],
  });
  const { sessionId, previewUrl } = await start();
  await page.goto(previewUrl);
  await shown(page, add(sessionId, [text('a', 'Intro.'), scene('v0')]), GL_WAIT_MS);
  const frame = await frameOf(page);
  const stats = () =>
    frame.evaluate(() => {
      const api = (window as unknown as { akRender3d?: { stats(): { mounts: number } } })
        .akRender3d;
      return api ? api.stats().mounts : -1;
    });
  await expect.poll(stats, { timeout: GL_WAIT_MS }).toBe(1);
  for (let round = 1; round <= 4; round += 1) {
    const revision = apply(sessionId, [
      { op: 'replace', path: '/blocks/@bars', value: scene(`v${round}`) },
    ]);
    expect(await shown(page, revision, GL_WAIT_MS)).toBe('patch');
    await expect(frame.locator('[data-ak-live-key="bars"]')).toContainText(`Cash v${round}`);
    await expect.poll(stats, { timeout: GL_WAIT_MS }).toBe(1);
  }
  expect(await frame.locator('canvas').count()).toBe(1);
});

for (const bound of [false, true]) {
  test(`a carried 3D time step reaches the scene across a patch and a whole frame${bound ? ', through its bound state' : ''} @gl`, async ({
    page,
  }) => {
    const marker = (id: string, lon: number, time: string) => ({
      id,
      label: id,
      lat: 10,
      lon,
      time,
    });
    const globe = (title: string) => ({
      type: 'globe-3d',
      id: 'globe',
      title,
      summary: 'Three offices by the year each opened.',
      ...(bound ? { timeBind: 'state.year' } : {}),
      markers: [marker('one', 0, '2016'), marker('two', 60, '2018'), marker('three', 120, '2020')],
    });
    const { sessionId, previewUrl } = await start();
    await page.goto(previewUrl);
    await shown(
      page,
      apply(sessionId, [
        ...(bound ? [{ op: 'add' as const, path: '/state', value: { year: '' } }] : []),
        ...[
          text('a', 'Intro.'),
          globe('Offices v0'),
          ...(bound
            ? [
                {
                  ...text('early', 'Only the first office.'),
                  visibleWhen: { path: 'state.year', equals: '2016' },
                },
              ]
            : []),
        ].map((value) => ({
          op: 'add' as const,
          path: '/blocks/-',
          value,
        })),
      ]),
      GL_WAIT_MS,
    );
    const scene = (frame: Frame) => frame.locator('[data-ak-live-key="globe"][data-ak-3d="globe"]');
    const slider = (frame: Frame) =>
      frame.locator('[data-ak-live-key="globe"] [data-ak-globe-time]');
    const year = (frame: Frame) =>
      frame.locator('[data-ak-live-key="globe"] .ak-globe-time output');
    const first = await frameOf(page);
    await expect(scene(first)).toHaveAttribute('data-ak-3d-state', 'ready', {
      timeout: GL_WAIT_MS,
    });
    await expect(scene(first)).toHaveAttribute('data-ak-globe-shown', '3');
    // The reader steps back to 2016: one office shows.
    await slider(first).fill('0');
    await expect(scene(first)).toHaveAttribute('data-ak-globe-shown', '1');
    // The agent renames the scene: it remounts in place and keeps the reader's step.
    const revision = apply(sessionId, [
      { op: 'replace', path: '/blocks/@globe/title', value: 'Offices v1' },
    ]);
    expect(await shown(page, revision, GL_WAIT_MS)).toBe('patch');
    await expect(first.locator('[data-ak-live-key="globe"]')).toContainText('Offices v1');
    await expect(scene(first)).toHaveAttribute('data-ak-3d-state', 'ready', {
      timeout: GL_WAIT_MS,
    });
    await expect(slider(first)).toHaveValue('0');
    await expect(scene(first)).toHaveAttribute('data-ak-globe-shown', '1');
    await expect(year(first)).toHaveText('2016');
    // A chart is a new feature sheet: the whole frame restores the step and the scene follows it.
    expect(await shown(page, add(sessionId, [CHART]), GL_WAIT_MS)).toBe('frame');
    const next = await frameOf(page);
    await expect(scene(next)).toHaveAttribute('data-ak-3d-state', 'ready', { timeout: GL_WAIT_MS });
    await expect(slider(next)).toHaveValue('0');
    await expect(scene(next)).toHaveAttribute('data-ak-globe-shown', '1');
    await expect(year(next)).toHaveText('2016');
    // The bound state follows the restored step too.
    if (bound) await expect(next.locator('[data-ak-live-key="early"]')).toBeVisible();
  });
}
