/** Real local Studio over a controlled Cloud transport. Worker integration,
 * permissions, idempotency and concurrent writes are in canvas-cloud.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { canvasCloud } from '../../src/canvas/studio/studio-cloud.js';
import { startCanvasCloudStudio } from '../../src/canvas/studio/studio-server.js';
import type { CloudLayerReview } from '../../src/cloud/cloud-documents-client.js';
import { FIXTURE, ready, row, state } from './canvas-studio-support.js';

async function launch(page: Page, role = 'editor') {
  const id = `doc_${'a'.repeat(26)}`;
  const token = randomUUID();
  const path = `/v1/documents/${id}`;
  const stamp = '2026-11-26T14:00:00Z';
  const reviews: CloudLayerReview[] = [];
  const history = [JSON.parse(readFileSync(FIXTURE, 'utf8'))];
  const remote = { offline: false, revoked: false, role, saves: 0 };
  const spec = () => history.at(-1);
  const record = (revision: number) => ({
    revision,
    at: stamp,
    actor: { via: 'user' },
    changedBlocks: [revision === 1 ? 'card' : 'title'],
    changedFrame: false,
  });
  const answer = (revision = history.length) =>
    Response.json({
      ok: true,
      document: { documentId: id, canvas: true, headRevision: history.length },
      spec: history[revision - 1],
      revision: record(revision),
      role: remote.role,
      canExport: remote.role === 'editor',
    });
  const cloud = canvasCloud(
    {
      baseUrl: 'https://cloud.example.test',
      token,
      fetch: async (url, init) => {
        if (remote.offline) throw new Error('offline');
        const { pathname, searchParams } = new URL(url);
        if (remote.revoked || !pathname.startsWith(path) || searchParams.get('canvas') !== '1')
          return Response.json({ ok: false, code: 'DOC_NOT_FOUND' }, { status: 404 });
        const endpoint = pathname.slice(path.length);
        if (endpoint === '') return answer(Number(searchParams.get('revision')) || history.length);
        if (endpoint === '/presence')
          return Response.json({
            ok: true,
            online: 2,
            comments: reviews.length,
            headRevision: history.length,
            role: remote.role,
            canExport: remote.role === 'editor',
          });
        if (init.method === 'GET' && endpoint === '/reviews')
          return Response.json({ ok: true, reviews });
        if (init.method === 'GET' && endpoint === '/revisions')
          return Response.json({
            ok: true,
            revisions: history.map((_, i) => record(i + 1)).reverse(),
          });
        const request = JSON.parse(String(init.body));
        if (request.baseRevision !== history.length)
          return Response.json(
            {
              ok: false,
              code: 'DOC_CONFLICT',
              currentRevision: history.length,
              changedBlocks: ['title'],
            },
            { status: 409 },
          );
        if (endpoint === '/reviews') {
          reviews.push({
            revision: history.length,
            at: stamp,
            author: 'Bob',
            text: request.text,
            layerId: request.layerId,
          });
          return Response.json({ ok: true });
        }
        if (remote.role !== 'editor')
          return Response.json({ ok: false, code: 'DOC_FORBIDDEN' }, { status: 403 });
        remote.saves++;
        if (endpoint === '/restore') history.push(history[request.revision - 1]);
        else if (endpoint === '/revisions') history.push(request.spec);
        else throw new Error('unknown operation');
        return answer();
      },
    },
    id,
  );
  const studio = await startCanvasCloudStudio(cloud);
  const error: string[] = [];
  let foreign = false,
    leaked = false;
  page.on('request', (req) => {
    if (
      !req.url().startsWith(studio.url) &&
      !req.url().startsWith('data:') &&
      !req.url().startsWith('blob:')
    )
      foreign = true;
    if (req.url().includes(token) || JSON.stringify(req.headers()).includes(token)) leaked = true;
  });
  page.on('pageerror', (err) => error.push(err.message));
  page.on('console', (msg) => {
    if (msg.text().includes(token)) leaked = true;
  });
  const button = page.locator('[data-action=cloud]');
  const modal = page.locator('dialog.cloud-panel');
  const finish = async () => {
    leaked = leaked || (await page.content()).includes(token);
    await page.close();
    await studio.close();
    expect(error).toEqual([]);
    expect(foreign || leaked).toBe(false);
  };
  await page.goto(studio.url);
  await ready(page);
  return { remote, reviews, button, modal, history, spec, finish };
}

async function nudge(page: Page) {
  await row(page, 'title').click();
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
}

test('edit locally, discuss a layer and keep divergent offline work until a human reloads', async ({
  page,
}, info) => {
  const { button, modal, remote, reviews, spec, history, finish } = await launch(page);
  try {
    await expect(button).toContainText('r1 · Editor');
    await nudge(page);
    await expect(state(page)).toHaveText('Unsaved changes');
    await page.keyboard.press('Control+s');
    await expect(button).toContainText('r2');
    expect(spec().nodes.title.x).toBe(41);
    await button.click();
    await expect(modal).toContainText('2 active recently');
    const literal = 'Adjust this <strong>heading</strong> before review.';
    await modal.getByRole('textbox').fill(literal);
    await modal.getByText('Post comment').click();
    await expect(modal).toContainText('1 comment');
    await expect(modal).not.toContainText('false');
    await expect(modal.getByText(literal)).toBeVisible();
    expect(reviews[0]).toMatchObject({ revision: 2, layerId: 'title', text: literal });
    await expect(modal.getByRole('button', { name: 'Restore' })).toBeEnabled();
    await page.screenshot({ path: info.outputPath('cloud.png') });
    const snapshot = page.waitForEvent('download');
    await modal.getByRole('button', { name: 'Snapshot' }).last().click();
    expect(JSON.parse(readFileSync(await (await snapshot).path(), 'utf8')).nodes.title.x).toBe(40);
    await modal.getByText('Close').click();
    remote.offline = true;
    await nudge(page);
    await page.keyboard.press('Control+s');
    const notice = page.locator('.notice.bad');
    await expect(notice.getByText('Retry')).toBeVisible();
    const elsewhere = structuredClone(spec());
    elsewhere.nodes.title.x = 200;
    history.push(elsewhere);
    remote.offline = false;
    await notice.getByText('Retry').click();
    await expect(notice).toContainText('Cloud has a different revision');
    await button.click();
    await expect(modal).toContainText('Changed layers · title');
    await modal.getByText('Close').click();
    const downloaded = page.waitForEvent('download');
    await notice.getByText('Download my copy').click();
    expect(JSON.parse(readFileSync(await (await downloaded).path(), 'utf8')).nodes.title.x).toBe(
      42,
    );
    page.once('dialog', (dialog) => void dialog.accept());
    await notice.getByText('Load latest revision').click();
    await expect(button).toContainText('r3');
    const draft = page.locator('.notice.warn');
    await expect(draft).toContainText('has changed since that draft');
    await draft.getByRole('button', { name: 'Restore' }).click();
    await expect(notice).toContainText('Cloud has a different revision');
    await page.keyboard.press('Control+s');
    await expect(state(page)).toHaveText('Cloud revision changed');
    expect(spec().nodes.title.x).toBe(200);
    expect(remote.saves).toBe(1);
  } finally {
    await finish();
  }
});

test('reviewer sees the design and comments, revocation clears remote panels', async ({
  page,
}, info) => {
  const { button, modal, remote, finish } = await launch(page, 'reviewer');
  try {
    await expect(button).toContainText('Reviewer');
    await nudge(page);
    await expect(state(page)).toHaveText('Saved');
    await expect(page.locator('[data-action=save]')).toBeDisabled();
    await button.click();
    await expect(modal).toContainText('No comments yet.');
    await expect(modal).not.toContainText('false');
    await expect(modal.locator('article')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('reviewer.png') });
    await expect(modal.getByRole('textbox')).toBeVisible();
    await expect(modal.getByText('Snapshot')).toHaveCount(0);
    await expect(modal.getByText('Download my copy')).toHaveCount(0);
    remote.revoked = true;
    await modal.getByText('Refresh').click();
    await expect(modal).toContainText('Access ended');
    await expect(modal.getByRole('textbox')).toHaveCount(0);
    await expect(modal.locator('article')).toHaveCount(0);
    await modal.getByText('Close').click();
    await button.click();
    await expect(modal.getByRole('textbox')).toHaveCount(0);
    expect(remote.saves).toBe(0);
  } finally {
    await finish();
  }
});

async function conflictedDraft(page: Page, studio: Awaited<ReturnType<typeof launch>>) {
  await nudge(page);
  await expect(state(page)).toHaveText('Unsaved changes');
  const newer = structuredClone(studio.spec());
  newer.nodes.title.locks = { geometry: true };
  newer.nodes.title.x = 200;
  studio.history.push(newer);
  await page.keyboard.press('Control+s');
  const conflict = page.locator('[data-about=conflict]');
  await expect(conflict).toContainText('Cloud has a different revision');
  page.once('dialog', (dialog) => void dialog.accept());
  await conflict.getByText('Load latest revision').click();
  await expect(studio.button).toContainText('r2');
  const draft = page.locator('[data-about=draft]');
  await expect(draft).toContainText('has changed since that draft');
  return draft;
}

test('a locked revision keeps the draft downloadable without overwriting either version', async ({
  page,
}, info) => {
  const studio = await launch(page);
  const { button, modal, remote, finish, spec } = studio;
  try {
    const draft = await conflictedDraft(page, studio);
    await draft.getByRole('button', { name: 'Restore' }).click();
    await expect(draft).toContainText('A lock prevents restoring this draft.');
    await expect(state(page)).toHaveText('Saved');
    await page.screenshot({ path: info.outputPath('blocked-draft.png') });
    const local = page.waitForEvent('download');
    await draft.getByRole('button', { name: 'Download draft' }).click();
    const copy = await local;
    expect(copy.suggestedFilename()).toMatch(/-draft\.akdesign$/u);
    expect(JSON.parse(readFileSync(await copy.path(), 'utf8')).nodes.title.x).toBe(41);
    await button.click();
    const current = page.waitForEvent('download');
    await modal.getByText('Download my copy').click();
    expect(
      JSON.parse(readFileSync(await (await current).path(), 'utf8')).nodes.title,
    ).toMatchObject({ x: 200, locks: { geometry: true } });
    await modal.getByText('Close').click();
    await draft.getByRole('button', { name: 'Discard' }).click();
    await expect(draft).toHaveCount(0);
    await page.keyboard.press('Control+s');
    expect(remote.saves).toBe(0);
    expect(spec().nodes.title).toMatchObject({ x: 200, locks: { geometry: true } });
  } finally {
    await finish();
  }
});

for (const action of ['Download draft', 'Restore']) {
  test(`recheck Cloud access before using a draft through ${action}`, async ({ page }) => {
    const studio = await launch(page);
    try {
      const draft = await conflictedDraft(page, studio);
      let downloads = 0;
      page.on('download', () => {
        downloads++;
      });
      studio.remote.offline = true;
      await draft.getByRole('button', { name: action }).click();
      await expect(studio.button).toContainText('Offline');
      await expect(draft).toContainText('Reconnect to verify access');
      studio.remote.offline = false;
      if (action === 'Restore') studio.remote.role = 'reviewer';
      else studio.remote.revoked = true;
      await draft.getByRole('button', { name: action }).click();
      await expect(studio.button).toContainText(action === 'Restore' ? 'Reviewer' : 'Access ended');
      await expect(draft).toHaveCount(0);
      await expect(page.locator('[data-action=save]')).toBeDisabled();
      await expect(state(page)).toHaveText('Saved');
      expect(downloads).toBe(0);
      expect(studio.remote.saves).toBe(0);
    } finally {
      await studio.finish();
    }
  });
}
