/**
 * After pnpm build, run node benchmarks/canvas-covering.mjs.
 * Move one granted frame with many children beside an equally large grid
 * of ungranted rectangles. Also check one small edit beside many overlapping
 * layers. Measure only the covering check on resolved scenes.
 */
import { deepStrictEqual } from 'node:assert';
import { checkCovers } from '../dist/canvas/agent/covering.js';
import { resolveScene } from '../dist/canvas/render/resolved.js';
import { createFontRegistry } from '../dist/canvas/text/fonts.js';
import { parseDesign } from '../dist/design/parse.js';

const fonts = createFontRegistry();
const runs = 5;
const median = (values) => +values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(1);

for (const [count, dense] of [
  [100, false],
  [1000, false],
  [2500, false],
  [100, true],
  [1000, true],
  [2500, true],
]) {
  const bounds = { x: 0, y: 0, width: 2000, height: 20 * Math.ceil(count / 50) };
  const nodes = {};
  function grid(prefix, offset) {
    return Array.from({ length: dense && offset ? 1 : count }, (_, i) => {
      const id = prefix + i;
      nodes[id] = {
        id,
        type: 'shape',
        shape: 'rectangle',
        x: dense ? offset : (i % 50) * 40 + offset,
        y: dense ? 0 : Math.floor(i / 50) * 20,
        width: 10,
        height: 10,
        fills: [{ kind: 'solid', color: '#336699' }],
      };
      return id;
    });
  }
  nodes.board = {
    id: 'board',
    type: 'artboard',
    ...bounds,
    children: [...grid('outside', 0), 'selection'],
  };
  nodes.selection = { id: 'selection', type: 'frame', ...bounds, children: grid('inside', 20) };
  const { document: before } = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'test',
      name: 'Grid',
      children: ['board'],
      nodes,
    }),
  );
  const after = structuredClone(before);
  after.nodes.selection.x = 1;
  const scenes = { was: resolveScene(before, fonts), now: resolveScene(after, fonts) };
  const grant = {
    id: 'grant',
    file: 'grid.akdesign',
    documentId: before.id,
    objectIds: ['selection'],
    classes: ['geometry'],
    sharedDefinitions: [],
  };
  const check = () => checkCovers(before, grant, { made: new Set(), sources: new Map() }, scenes);
  const elapsed = [];
  const cpu = [];
  for (let i = 0; i <= runs; i++) {
    const start = process.cpuUsage();
    const at = performance.now();
    const answer = check();
    const ms = performance.now() - at;
    const { user, system } = process.cpuUsage(start);
    deepStrictEqual(answer, { rejected: [], hidden: [], named: [], covered: [] });
    if (i > 0) {
      elapsed.push(ms);
      cpu.push((user + system) / 1000);
    }
  }
  console.log({
    node: process.version,
    dense,
    moved: dense ? 1 : count,
    outside: count,
    runs,
    medianMs: median(elapsed),
    medianCpuMs: median(cpu),
  });
}
