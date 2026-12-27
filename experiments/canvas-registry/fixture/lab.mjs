// Trusted example and tests only. Drive the real CLI in a separate process
// for each step and never pass a profile's contents on the command line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesignSession, parseDesign, serializeDesign } from '../../../dist/design/index.js';
import { forCaller } from '../discovery.mjs';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
export const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const board = here('board.akdesign');
export const palette = () => json(here('extension.json'));
export function shop(n) {
  const source = `fixtures/canvas/libraries/shop/shop-${n}.aklib.json`;
  return {
    ...json(here(`../../../${source}`)),
    id: 'studio.shop',
    provenance: { author: 'Example Shop', source },
  };
}

export function family(input) {
  const parsed = parseDesign(readFileSync(input, 'utf8'));
  assert.ok(parsed.ok);
  const session = createDesignSession(parsed.document);
  const node = {
    type: 'instance',
    id: 'family',
    component: 'studio.shop:card',
    width: 240,
    height: 160,
    x: 40,
    y: 40,
    overrides: { 'studio.shop:title': { text: 'Gói gia đình' } },
  };
  assert.ok(session.apply([{ type: 'insert', parent: 'board', nodes: [node] }]).ok);
  return serializeDesign(session.document);
}

export function laboratory() {
  const dir = mkdtempSync(join(tmpdir(), 'ak-market-'));
  const at = (name) => join(dir, name);
  const store = at('catalog');
  const profile = (id) => at(`profile-${id}`);
  const save = (name, value) => {
    const path = at(name);
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    return path;
  };

  function invoke(who, args) {
    return spawnSync(process.execPath, [here('../cli.mjs'), store, profile(who), ...args], {
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });
  }
  function run(who, ...args) {
    const call = invoke(who, args);
    assert.equal(call.status, 0, `${who} ${args[0]} ${call.stderr}`);
    return JSON.parse(call.stdout);
  }
  function denied(who, ...args) {
    const call = invoke(who, args);
    assert.equal(call.status, 1, `${who} ${args[0]} must fail`);
    assert.equal(call.stdout, '');
    return JSON.parse(call.stderr).error;
  }

  function publish(
    item,
    visibility = 'private',
    who = 'mai',
    reviewer = visibility === 'private' ? 'lan' : 'hue',
  ) {
    const file = save('package.json', item);
    const { ref, digest } = run(who, 'submit', visibility, reviewer, file);
    assert.equal(run(reviewer, 'inspect', ref).digest, digest);
    return run(reviewer, 'approve', ref, digest);
  }

  function setup() {
    run('owner', 'init', 'owner');
    for (const id of ['mai', 'lan', 'nam', 'hue'])
      run('owner', 'person', id, id === 'hue' ? 'curator' : 'user', profile(id));
    run('owner', 'org', 'studio');
    for (const [id, role] of [
      ['mai', 'publisher'],
      ['lan', 'reviewer'],
      ['nam', 'reader'],
    ])
      run('owner', 'member', 'studio', id, role);
  }

  function apply(who, ref, input, name, ...args) {
    const before = run(who, 'preview', ref, input, ...args);
    const output = at(`${name}.akdesign`);
    assert.equal(
      run(who, 'apply', ref, input, before.receipt, output, ...args).result,
      before.result,
    );
    return { output, ...before };
  }
  return {
    at,
    store,
    save,
    setup,
    run,
    denied,
    publish,
    apply,
    discover: (who) => forCaller(store, profile(who)),
    offline: () => renameSync(join(store, 'packages'), at('detached')),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
