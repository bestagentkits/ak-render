/**
 * A person's save in the Studio and an agent's apply, in two processes, write
 * one design. Neither may be acknowledged and then written over.
 */
import { spawn } from 'node:child_process';
import { existsSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import { createAgentState } from '../../src/canvas/agent/state.js';
import { nodeIo, type StudioIo } from '../../src/canvas/studio/studio-files.js';
import { type CanvasStudio, startCanvasStudio } from '../../src/canvas/studio/studio-server.js';
import { type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace | undefined;
let studio: CanvasStudio | undefined;
afterEach(async () => {
  await studio?.close();
  studio = undefined;
  ws?.close();
});

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const layer = (id: string) => ({
  type: 'insert',
  parent: 'board',
  nodes: [{ id, type: 'shape', shape: 'rectangle', x: 500, y: 20, width: 20, height: 20 }],
});

const save = (to: CanvasStudio, baseRevision: string, id: string, file = 'cards.akdesign') =>
  fetch(`${to.url}api/save`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-ak-studio': new URL(to.url).pathname.split('/')[2] ?? '',
    },
    body: JSON.stringify({ file, baseRevision, commands: [layer(id)] }),
  });

/** A program that previews one change, waits to be told, and applies it. */
async function agentProgram(to: string) {
  await build({
    stdin: {
      contents: `
        import { existsSync, writeFileSync } from 'node:fs';
        import { createCanvasService } from './src/canvas/agent/service.js';
        const [root, home, grantId, go, done, ready] = process.argv.slice(2);
        const run = createCanvasService({ root, home }).run;
        const file = 'cards.akdesign';
        const { revision } = await run({ action: 'inspect', file });
        const shown = await run({ action: 'preview', file, grantId, baseRevision: revision,
          ops: [${JSON.stringify(layer('from-agent'))}] });
        writeFileSync(ready, '');
        while (!existsSync(go)) await new Promise((r) => setTimeout(r, 5));
        const answer = await run({ action: 'apply', file, proposalId: shown.proposalId,
          baseRevision: revision, confirm: true });
        writeFileSync(done, '');
        process.stdout.write(JSON.stringify(answer));`,
      resolveDir: resolve(__dirname, '../..'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: to,
    logLevel: 'silent',
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
}

describe('saves in the Studio and applies by an agent', () => {
  it.each(['cards.akdesign', 'alias.akdesign'])(
    'keeps every write that was acknowledged, saving as %s',
    async (name) => {
      ws = workspace();
      if (name !== 'cards.akdesign') symlinkSync('cards.akdesign', join(ws.root, name));
      const base = join(ws.root, '..');
      const [program, go, done, ready] = ['agent.mjs', 'go', 'done', 'ready'].map((name) =>
        join(base, name),
      ) as [string, string, string, string];
      await agentProgram(program);
      const grantId = ws.grant(['board'], { classes: ['content'] });
      // Between the last check of a save and its write, the agent is let loose.
      let held = false;
      const io: StudioIo = {
        ...nodeIo,
        replace(file, text, check) {
          nodeIo.replace(file, text, () => {
            check();
            if (held) return;
            held = true;
            writeFileSync(go, '');
            for (let turn = 0; turn < 400 && !existsSync(done); turn += 1) pause(5);
          });
        },
      };
      studio = await startCanvasStudio({ root: ws.root, io, home: ws.home });
      const agent = spawn(process.execPath, [program, ws.root, ws.home, grantId, go, done, ready]);
      let said = '';
      agent.stdout.on('data', (part) => {
        said += part;
      });
      const ended = new Promise((finished) => agent.on('close', finished));
      while (!existsSync(ready) && agent.exitCode === null)
        await new Promise((r) => setTimeout(r, 10));
      const reply = await save(studio, ws.revision(), 'from-person', name);
      await ended;
      const acknowledged = [
        ...(reply.ok ? ['from-person'] : []),
        ...(JSON.parse(said).ok ? ['from-agent'] : []),
      ];
      expect(acknowledged.length).toBeGreaterThan(0);
      const kept = Object.keys(ws.read().nodes).filter((id) => id.startsWith('from-'));
      expect(kept.sort()).toEqual(acknowledged.sort());
    },
    60_000,
  );

  it('saves once an agent that holds the file lets it go', async () => {
    ws = workspace();
    studio = await startCanvasStudio({ root: ws.root, home: ws.home });
    let release: () => void = () => {};
    let taken: () => void = () => {};
    const holding = new Promise<void>((r) => {
      taken = r;
    });
    const held = createAgentState(ws.home).exclusive(join(ws.root, 'cards.akdesign'), () => {
      taken();
      return new Promise<void>((r) => {
        release = r;
      });
    });
    await holding;
    let answered = false;
    const reply = save(studio, ws.revision(), 'from-person').then((r) => {
      answered = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(answered).toBe(false);
    release();
    await held;
    expect((await reply).status).toBe(200);
  });

  it('saves as before where no lock can be made', async () => {
    ws = workspace();
    const home = join(ws.home, 'a-file');
    writeFileSync(home, '');
    studio = await startCanvasStudio({ root: ws.root, home });
    expect((await save(studio, ws.revision(), 'from-person')).status).toBe(200);
    rmSync(home);
  });
});
