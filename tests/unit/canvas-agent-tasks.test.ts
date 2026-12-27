/** Two isolated local agents, one human and a shared nested component. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Grant } from '../../src/canvas/agent/grants.js';
import { createAgentState } from '../../src/canvas/agent/state.js';
import { run } from '../../src/cli.js';
import { type Answer, type Workspace, workspace } from './canvas-agent-fixture.js';

const fixture = readFileSync('fixtures/canvas/tasks/two-offers.akdesign', 'utf8');
let ws: Workspace;
let path: string;
beforeEach(() => {
  ws = workspace(JSON.parse(fixture));
  path = join(ws.root, 'cards.akdesign');
  vi.stubEnv('HOME', ws.home);
  vi.stubEnv('USERPROFILE', ws.home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  ws.close();
});

async function cli(...args: string[]): Promise<Answer> {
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
  if (code === 2) return { code, err };
  expect(err).toBe('');
  const answer = JSON.parse(out);
  expect(code).toBe(answer.ok ? 0 : 1);
  return answer;
}

interface Job {
  id: string;
  agent: string;
  name: string;
  base: string;
  side: string;
}
const labels = (side: string) => ['--agent', `agent-${side}`, '--task', `offer-${side}`];
async function assign(side: string, allow = 'content'): Promise<Job> {
  const result = await cli(
    'grant',
    path,
    '--ids',
    `board-${side}`,
    '--allow',
    allow,
    ...labels(side),
  );
  expect(result).toMatchObject({
    ok: true,
    grant: { task: { phase: 'open', artboard: `board-${side}` } },
  });
  const {
    id,
    task: { agent, name, baseRevision },
  } = result.grant;
  return { id, agent, name, base: baseRevision, side };
}
const task = (job: Job, action: string, ...args: string[]) =>
  cli('task', action, path, '--grant', job.id, ...args);
const set = (id: string, props: object) => ({ type: 'set', id, props });
const title = (side: string) => set(`title-${side}`, { text: `New ${side.toUpperCase()}` });
const propose = (job: Job, ...ops: object[]) =>
  task(
    job,
    'propose',
    '--agent',
    job.agent,
    '--task',
    job.name,
    '--revision',
    job.base,
    '--args',
    JSON.stringify({ ops: ops.length ? ops : [title(job.side)] }),
  );
const merge = (job: Job, review: string) => task(job, 'merge', '--review', review, '--yes');
const rollback = (job: Job, revision: string) =>
  task(job, 'rollback', '--revision', revision, '--yes');

describe('opt-in canvas task branches', () => {
  it('isolates concurrent proposals and stops both after an indirect human token edit', async () => {
    const [a, b] = await Promise.all([assign('a'), assign('b')]);
    expect(a.base).toBe(b.base);
    const first = await Promise.all([propose(a), propose(b)]);
    expect(first.map((answer) => answer.task.phase)).toEqual(['proposed', 'proposed']);
    const review = await task(a, 'review');
    expect(review).toMatchObject({
      ok: true,
      head: a.base,
      task: { agent: 'agent-a', name: 'offer-a', phase: 'reviewed' },
      changes: [{ key: 'title-a', before: { text: 'Title A' }, after: { text: 'New A' } }],
    });
    expect(review.dependencies).toEqual(
      expect.arrayContaining([
        'component:badge',
        'component:chip',
        'token:accent',
        'token:brand',
        'token:night',
      ]),
    );
    const listed = await cli('grants', path);
    expect(listed.grants).toHaveLength(2);
    expect(JSON.stringify(listed)).not.toContain('New A');
    expect(createAgentState(ws.home).list('grants')).toEqual([]);
    expect(ws.text()).toBe(fixture);
    const doc = ws.read();
    ws.write({ ...doc, tokens: { ...doc.tokens, brand: { type: 'color', value: '#991b1b' } } });
    const human = ws.text();
    for (const result of [await merge(a, review.review), await task(b, 'review')])
      expect(result).toMatchObject({ ok: false, code: 'DOC_CONFLICT', conflicts: ['token:brand'] });
    expect(ws.text()).toBe(human);
    expect((await task(a, 'cancel', '--yes')).task.phase).toBe('cancelled');
    expect((await task(b, 'cancel', '--yes')).task.phase).toBe('cancelled');
    const fresh = await assign('a');
    expect(fresh.base).not.toBe(a.base);
    await propose(fresh);
    const approved = await task(fresh, 'review');
    const write = await merge(fresh, approved.review);
    expect(write.task).toMatchObject({
      phase: 'merged',
      reviewedHead: fresh.base,
      resultRevision: ws.revision(),
      proposalDigest: expect.any(String),
      createdAt: expect.any(String),
      proposedAt: expect.any(String),
      reviewedAt: expect.any(String),
      mergedAt: expect.any(String),
    });
    expect(ws.read().nodes['title-a']).toMatchObject({ text: 'New A' });
    expect(ws.read().nodes['title-b']).toMatchObject({ text: 'Title B' });
    expect(ws.read().tokens?.brand?.value).toBe('#991b1b');
    expect((await rollback(fresh, write.head)).task.phase).toBe('rolled-back');
    expect(ws.text()).toBe(human);
  });

  it('requires fresh review after a disjoint edit and always preserves the other board', async () => {
    const a = await assign('a');
    const b = await assign('b');
    await Promise.all([propose(a), propose(b)]);
    const [ra, rb] = await Promise.all([task(a, 'review'), task(b, 'review')]);
    expect((await merge(a, ra.review)).ok).toBe(true);
    const onlyA = ws.text();
    expect((await merge(b, rb.review)).code).toBe('DOC_CONFLICT');
    expect(ws.text()).toBe(onlyA);
    const fresh = await task(b, 'review');
    expect(fresh.review).not.toBe(rb.review);
    expect(fresh.task).toMatchObject({ baseRevision: b.base, reviewedHead: ws.revision() });
    expect((await merge(b, rb.review)).code).toBe('DOC_CONFLICT');
    const both = await merge(b, fresh.review);
    expect(ws.read().nodes['title-a']).toMatchObject({ text: 'New A' });
    expect(ws.read().nodes['title-b']).toMatchObject({ text: 'New B' });
    expect((await rollback(a, ra.task.resultRevision)).code).toBe('DOC_CONFLICT');
    expect((await rollback(b, both.head)).ok).toBe(true);
    expect(ws.text()).toBe(onlyA);
  });

  it('denies ordinary preview, the wrong task, another board, shared references and locked overrides', async () => {
    const a = await assign('a');
    for (const more of [{}, { grantId: a.id }])
      expect(
        await ws.run({
          action: 'preview',
          file: 'cards.akdesign',
          baseRevision: a.base,
          ops: [title('a')],
          ...more,
        }),
      ).toMatchObject({ code: 'DOC_FORBIDDEN' });
    expect((await propose({ ...a, id: ws.grant(['board-a']) })).code).toBe('DOC_FORBIDDEN');
    for (const replacement of [{ agent: 'agent-b' }, { name: 'tampered' }])
      expect((await propose({ ...a, ...replacement })).code).toBe('DOC_FORBIDDEN');
    expect((await propose({ ...a, base: 'stale' })).code).toBe('DOC_CONFLICT');
    for (const op of [
      title('b'),
      set('title-a', { x: 70 }),
      set('chip-label', { text: 'Replace' }),
      set('badge-a', { nested: [{ at: 'inner-chip/chip-label', override: { text: 'Override' } }] }),
    ])
      expect(await propose(a, op)).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    for (const op of [
      set('badge-a', { component: 'chip' }),
      set('title-a', { locks: {} }),
      { type: 'setToken', name: 'brand', token: null },
      { ...title('a'), confirm: true },
      set('title-a', { html: 'no' }),
    ])
      expect(await propose(a, op)).toMatchObject({ ok: false, code: 'DOC_BAD_REQUEST' });
    expect((await task(a, 'status')).task.phase).toBe('open');
    expect(ws.text()).toBe(fixture);
  });

  it('does not grant access through a component or advance the task on a lock refusal', async () => {
    const doc = ws.read();
    Object.assign(doc.nodes['title-a'] as object, { locks: { content: true } });
    ws.write(doc);
    const a = await assign('a', 'content,geometry,style');
    expect(await propose(a)).toMatchObject({
      code: 'DOC_FORBIDDEN',
      rejected: [{ reason: 'locked' }],
    });
    expect((await propose(a, set('chip', { x: 1400 }))).code).toBe('DOC_FORBIDDEN');
    expect((await propose(a, set('title-a', { x: 32 }))).ok).toBe(true);
    Object.assign(doc.nodes['title-a'] as object, { locks: { content: true, geometry: true } });
    ws.write(doc);
    expect(await task(a, 'review')).toMatchObject({
      code: 'DOC_CONFLICT',
      conflicts: ['artboard:board-a'],
    });
  });

  it('permanently expires ordinary one-time grants on task merge and rollback', async () => {
    const once = async () =>
      (await cli('grant', path, '--ids', 'board-b', '--allow', 'content', '--once')).grant.id;
    const old = await once();
    const permanent = ws.grant(['board-b'], { classes: ['content'] });
    const state = createAgentState(ws.home);
    const held = (id: string) => state.get<Grant>('grants', id);
    const a = await assign('a');
    expect((await propose(a)).ok).toBe(true);
    const { review } = await task(a, 'review');
    expect(held(old)?.ended).toBeUndefined();
    const merged = await merge(a, review);
    expect(merged.ok).toBe(true);
    // Check raw state before any grant lookup can itself expire it.
    expect(held(old)?.ended).toBe(true);
    const fresh = await once();
    expect((await task(a, 'status')).head).toBe(merged.head);
    expect(held(fresh)?.ended).toBeUndefined();
    expect((await rollback(a, merged.head)).ok).toBe(true);
    expect(held(fresh)?.ended).toBe(true);
    expect(ws.text()).toBe(fixture);
    const listed = (await cli('grants', path)).grants.map((grant: Grant) => grant.id);
    expect(listed).not.toContain(old);
    expect(listed).toContain(permanent);
    const preview = (grantId: string) =>
      ws.run({
        action: 'preview',
        file: 'cards.akdesign',
        baseRevision: a.base,
        ops: [title('b')],
        grantId,
      });
    expect(await preview(old)).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    expect((await preview(permanent)).ok).toBe(true);
  });

  it('expires a one-time grant even if task status is the only observer before a human undo', async () => {
    const old = ws.grant(['board-b'], { once: true });
    const a = await assign('a');
    const initial = ws.read();
    ws.write({ ...initial, name: 'Human edit' });
    expect((await task(a, 'status')).head).not.toBe(a.base);
    ws.write(initial);
    expect((await cli('grants', path)).grants).not.toContainEqual(
      expect.objectContaining({ id: old }),
    );
  });

  it('keeps cancellation terminal and respects revocation even after review', async () => {
    const a = await assign('a');
    await propose(a);
    const review = await task(a, 'review');
    expect((await task(a, 'cancel')).code).toBe('DOC_BAD_REQUEST');
    expect((await task(a, 'cancel', '--yes')).task.phase).toBe('cancelled');
    expect((await task(a, 'cancel', '--yes')).replay).toBe(true);
    for (const result of [await merge(a, review.review), await task(a, 'review'), await propose(a)])
      expect(result.code).toBe('DOC_CONFLICT');
    const b = await assign('b');
    await propose(b);
    const rb = await task(b, 'review');
    expect((await cli('revoke', path, '--grant', b.id)).revoked).toBe(true);
    expect((await merge(b, rb.review)).code).toBe('DOC_FORBIDDEN');
    expect(ws.text()).toBe(fixture);
  });

  it('requires explicit confirmation and never reapplies a consumed approval, even after rollback', async () => {
    const a = await assign('a');
    const batch = [set('title-a', { text: 'Draft' }), title('a')];
    expect((await propose(a, ...batch)).ok).toBe(true);
    expect((await propose(a, ...batch)).replay).toBe(true);
    expect((await propose(a)).code).toBe('DOC_CONFLICT');
    expect((await merge(a, 'invented')).code).toBe('DOC_CONFLICT');
    const { review } = await task(a, 'review');
    expect((await task(a, 'merge', '--review', review)).code).toBe('DOC_BAD_REQUEST');
    expect((await task(a, 'merge', '--args', '{"confirm":true}')).code).toBe(2);
    expect(ws.text()).toBe(fixture);
    const pair = await Promise.all([merge(a, review), merge(a, review)]);
    expect(pair.filter((result) => result.replay)).toHaveLength(1);
    expect(pair.every((result) => result.ok)).toBe(true);
    const merged = ws.revision();
    expect((await task(a, 'rollback', '--revision', merged)).code).toBe('DOC_BAD_REQUEST');
    expect(ws.revision()).toBe(merged);
    expect((await rollback(a, a.base)).code).toBe('DOC_CONFLICT');
    expect((await rollback(a, merged)).ok).toBe(true);
    expect((await rollback(a, merged)).replay).toBe(true);
    expect((await merge(a, review)).code).toBe('DOC_CONFLICT');
    expect((await propose(a, ...batch)).code).toBe('DOC_CONFLICT');
    expect(ws.text()).toBe(fixture);
  });

  it('rejects malformed, oversized and stale assignments, including a cross-file grant', async () => {
    for (const args of [
      ['--agent', 'writer'],
      ['--task', 'offer'],
      [...labels('a'), '--once'],
      [...labels('a'), '--shared', 'chip'],
      ['--agent', '../name', '--task', 'offer'],
    ])
      expect((await cli('grant', path, '--ids', 'board-a', ...args)).code).toBe('DOC_BAD_REQUEST');
    for (const id of ['board-a,board-b', 'title-a', 'chip'])
      expect((await cli('grant', path, '--ids', id, ...labels('a'))).code).toBe('DOC_BAD_REQUEST');
    const dry = await cli('grant', path, '--ids', 'board-a', ...labels('a'), '--dry-run');
    expect(dry.dryRun).toBe(true);
    expect((await cli('grants', path)).grants).toEqual([]);
    const a = await assign('a');
    const copy = join(ws.root, 'copy.akdesign');
    writeFileSync(copy, fixture);
    expect((await cli('task', 'status', copy, '--grant', a.id)).code).toBe('DOC_FORBIDDEN');
    expect((await propose(a, set('title-a', { text: 'X'.repeat(50000) }))).ok).toBe(false);
    ws.write({ ...ws.read(), name: 'Renamed' });
    expect((await propose(a)).code).toBe('DOC_CONFLICT');
    expect((await task(a, 'status')).task.phase).toBe('open');
  });

  it.each(['token:night', 'token:unused', 'component:chip'])(
    'tracks %s through modes, newly introduced refs and nested components',
    async (key) => {
      const a = await assign('a', 'style');
      expect(
        (
          await propose(
            a,
            set('title-a', { textStyle: { fontSize: 24, color: { token: 'unused' } } }),
          )
        ).ok,
      ).toBe(true);
      const doc = ws.read();
      if (key === 'component:chip')
        Object.assign(doc.nodes['chip-label'] as object, { name: 'Changed' });
      else Object.assign(doc.tokens?.[key.slice(6)] as object, { value: '#475569' });
      ws.write(doc);
      expect(await task(a, 'review')).toMatchObject({ code: 'DOC_CONFLICT', conflicts: [key] });
    },
  );

  it('accepts a host JSON file but never reads approval or grant flags from it', async () => {
    const a = await assign('a');
    const file = join(ws.root, 'job.json');
    const send = () =>
      task(a, 'propose', ...labels('a'), '--revision', a.base, '--args-file', file);
    writeFileSync(file, JSON.stringify({ ops: [title('a')], confirm: true, grantId: a.id }));
    expect((await send()).code).toBe('DOC_BAD_REQUEST');
    writeFileSync(file, JSON.stringify({ ops: [title('a')] }));
    expect((await send()).task.phase).toBe('proposed');
    const review = await task(a, 'review');
    expect((await task(a, 'merge', '--review', review.review, '--args-file', file)).code).toBe(2);
    expect((await task(a, 'review', '--grant', a.id)).code).toBe(2);
    expect(ws.text()).toBe(fixture);
  });

  it('does not repeat an interrupted write or let it overwrite an unrelated file change', async () => {
    const a = await assign('a');
    await propose(a);
    const review = await task(a, 'review');
    const state = createAgentState(ws.home);
    const staged = state.get<Grant>('tasks', a.id);
    const pending = { ...staged, task: { ...staged?.task, phase: 'merging' } };
    state.set('tasks', a.id, pending);
    expect((await merge(a, review.review)).code).toBe('DOC_CONFLICT');
    expect(ws.text()).toBe(fixture);
    const doc = ws.read();
    Object.assign(doc.nodes['title-a'] as object, { text: 'New A' });
    ws.write(doc);
    const merged = await merge(a, review.review);
    expect(merged).toMatchObject({ replay: true, task: { phase: 'merged' } });
    ws.write({ ...doc, name: 'Changed again' });
    expect((await rollback(a, merged.head)).code).toBe('DOC_CONFLICT');
    expect(ws.read().name).toBe('Changed again');
  });
});
