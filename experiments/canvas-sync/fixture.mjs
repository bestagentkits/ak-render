// No paths or code are accepted by this fixture builder.
import { readFileSync } from 'node:fs';
import { createDesignSession, emptyDesign, serializeDesign } from '../../dist/design/index.js';
import { inspectSnapshot } from '../canvas-import/import.mjs';
import { check } from '../canvas-import/markup.mjs';
import { scopeToken } from './sync.mjs';

const read = (name) => readFileSync(new URL(`fixture/${name}`, import.meta.url), 'utf8');
export function fixture() {
  const input = {
    namespace: 'rail',
    width: 768,
    format: 'tsx',
    source: read('Route.tsx'),
    css: read('styles.css'),
  };
  const snapshot = inspectSnapshot(createDesignSession(emptyDesign('snapshot')), input);
  const { document, report: origin } = snapshot;
  const id = (key) => origin.layers.find((l) => l.key === key).id;
  const nodes = document.nodes;
  const [bay, slot] = id('bay/label').split('/');
  const overrides = structuredClone(nodes[bay].overrides);
  overrides[slot].text = 'Vịnh Lăng Cô';
  const paint = [{ kind: 'solid', color: '#124749' }];
  const set = (id, props) => ({ type: 'set', id, props });
  const session = createDesignSession(document);
  const changes = [
    set(id('title'), {
      text: 'Tàu qua Hải Vân',
      textStyle: { ...nodes[id('title')].textStyle, color: '#124749' },
    }),
    set(id('stations'), { layout: { ...nodes[id('stations')].layout, gap: 20 } }),
    set(nodes[bay].component, { fills: paint }),
    set(bay, { overrides }),
  ];
  const result = session.apply(changes, { baseHash: session.hash, allowLockChanges: false });
  check(result.ok, result.message);
  const targets = [
    { key: 'title', field: 'text' },
    { key: 'title', field: 'color' },
    { key: 'stations', field: 'gap' },
    { key: 'bay/label', field: 'text' },
    ...['start', 'bay', 'end'].map((key) => ({ key, field: 'background-color' })),
  ];
  const details = {
    ...input,
    origin,
    base: serializeDesign(document),
    edited: serializeDesign(session.document),
    targets,
  };
  return { ...details, scope: scopeToken(details) };
}
