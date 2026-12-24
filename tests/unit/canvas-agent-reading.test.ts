/** What an answer reports as new, and that no part of a list is lost to its limit. */
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../../src/cli.js';
import type { Command } from '../../src/design/commands/types.js';
import { cardCalls, cardDesign, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace;
beforeEach(() => {
  ws = workspace();
  vi.stubEnv('HOME', ws.home);
  vi.stubEnv('USERPROFILE', ws.home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  ws.close();
});

const { preview, variants } = cardCalls(() => ws);
const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const ink = (color: string) => ({ textStyle: { fontSize: 16, color } });

function withTitle(props: object) {
  const document = cardDesign();
  Object.assign(document.nodes.title as object, props);
  ws.write(document);
}

describe('introduced findings', () => {
  const rules = async (op: Command) =>
    ((await preview([op])).audit.introduced as Array<{ rule: string }>).map((f) => f.rule);

  it('leave out a finding that was there and is no worse', async () => {
    withTitle({ text: 'Spring sale '.repeat(12) });
    ws.grant(['card']);
    expect(await rules(set('title', { text: 'Spring sale '.repeat(11) }))).toEqual([]);
  });

  it('leave out contrast that got better and report contrast that got worse', async () => {
    withTitle(ink('#dddddd'));
    ws.grant(['card']);
    expect(await rules(set('title', ink('#999999')))).toEqual([]);
    expect(await rules(set('title', ink('#eeeeee')))).toEqual(['contrast']);
  });

  it('report text that overflows by more than before', async () => {
    withTitle({ text: 'Spring sale '.repeat(8) });
    ws.grant(['card']);
    expect(await rules(set('title', { text: 'Spring sale '.repeat(30) }))).toContain('overflow');
  });
});

async function cli(...args: string[]) {
  let out = '';
  let err = '';
  const code = await run(['canvas', ...args], {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
  });
  return { code, err, answer: out === '' ? undefined : JSON.parse(out) };
}
const file = () => join(ws.root, 'cards.akdesign');

describe('the command line', () => {
  it('passes --limit on to a list', async () => {
    const { answer } = await cli('inspect', file(), '--limit', '2');
    expect(answer.layers).toHaveLength(2);
    expect(answer.nextCursor).toBe('2');
  });

  it('refuses a flag that a command would ignore', async () => {
    for (const args of [
      ['inspect', file(), '--out', 'x'],
      ['preview', file(), '--limit', '2'],
      ['grant', file(), '--ids', 'card', '--format', 'png'],
    ]) {
      const { code, err } = await cli(...args);
      expect([code, err]).toEqual([2, expect.stringContaining(args.at(-2) as string)]);
    }
  });
});

describe('a long diff', () => {
  it('is paged to its last entry, and the preview says how', async () => {
    ws.grant(['card']);
    const answer = await variants(
      Array.from({ length: 8 }, (_, at) => ({
        edits: [{ id: 'title', props: { text: `V${at}` } }],
      })),
    );
    const { diff } = answer;
    expect(diff.total).toBeGreaterThan(diff.entries.length);
    expect(diff.next).toEqual({
      action: 'diff',
      file: 'cards.akdesign',
      proposalId: answer.proposalId,
      cursor: diff.nextCursor,
    });
    const ids = diff.entries.map((entry: { id: string }) => entry.id);
    for (let next = diff.next; next; ) {
      const page = await ws.run(next);
      expect(page).toMatchObject({ ok: true });
      const held = (page as Record<string, any>).diff;
      ids.push(...held.entries.map((entry: { id: string }) => entry.id));
      next = held.next;
    }
    expect(new Set(ids).size).toBe(diff.total);
    const two = await ws.run({ ...diff.next, cursor: '0', limit: 2 });
    expect((two as Record<string, any>).diff.entries).toHaveLength(2);
  });
});
