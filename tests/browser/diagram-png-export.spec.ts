import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { exportPage } from '../../src/export/page-export.js';
import { compile } from '../../src/render/render.js';
import { gridDiagramAdapter } from '../unit/support/grid-diagram-adapter.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('diagram-png-export');
const outDir = workspace.write('placeholder', '').replace(/[^\\/]+$/u, '');

function page(motion: string | undefined): string {
  return compile(
    `version: 1
meta: { title: Diagram export }
blocks:
  - type: diagram-panel
    id: arch
    title: Request path
    spec:
      components: [{ id: client, label: Client }, { id: api, label: API }, { id: db, label: Database }]
      connections: [{ from: client, to: api, label: HTTPS }, { from: api, to: db, label: SQL }]
${motion === undefined ? '' : `    motion: ${motion}\n`}`,
    { diagramAdapter: gridDiagramAdapter() },
  ).html;
}

async function png(motion: string | undefined, name: string): Promise<Buffer> {
  const out = join(outDir, `${name}.png`);
  const receipt = await exportPage({ html: page(motion), format: 'png', out, scale: 1 });
  expect(receipt.blockedRequests).toBe(0);
  expect(receipt.scenes).toBe(0);
  return readFileSync(out);
}

test.describe('diagram PNG export', () => {
  test.describe.configure({ timeout: 120_000 });

  test('an arrival preset exports the same still drawing as no motion at all', async () => {
    const still = await png(undefined, 'still');
    expect(still.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    for (const motion of ['edge-trace', 'signal-relay', 'node-activation']) {
      expect((await png(motion, motion)).equals(still), motion).toBe(true);
    }
  });

  test('looping and stepped presets export a settled, repeatable snapshot', async () => {
    for (const motion of ['edge-flow', 'sequence-playback']) {
      const first = await png(motion, `${motion}-1`);
      const second = await png(motion, `${motion}-2`);
      expect(first.equals(second), motion).toBe(true);
    }
  });
});
