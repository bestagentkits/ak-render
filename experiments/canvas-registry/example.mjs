import assert from 'node:assert/strict';
import { expandNode } from '../../dist/design/index.js';
import { board, family, json, laboratory, palette, shop } from './fixture/lab.mjs';

const lab = laboratory();
const { run, denied, publish, apply } = lab;
const member = (...args) => run('nam', ...args);
const words = (path) =>
  [...new Set(JSON.stringify(expandNode(json(path), 'family')).match(/"text":"[^"]*"/gu))].map(
    (txt) => JSON.parse(`{${txt}}`).text,
  );
try {
  lab.setup();
  const v1 = publish(shop(1));
  const v2 = publish(shop(2));
  const ink = publish(palette(), 'community');
  const find = lab.discover('nam');
  const catalog = (who) =>
    lab
      .discover(who)()
      .map((item) => item.ref);
  const outsider = catalog('hue');
  const reader = catalog('nam');
  assert.deepEqual(outsider, [ink.ref]);
  assert.deepEqual(reader, [ink.ref, v2.ref, v1.ref]);

  member('install', v1.ref, v1.digest);
  const first = apply('nam', v1.ref, board, 'added');
  const familyCard = lab.save('family.akdesign', family(first.output));
  member('install', v2.ref, v2.digest);
  const ungranted = denied('nam', 'install', ink.ref, ink.digest);
  member('grant', ink.ref, ink.digest, 'shape.recolor');
  member('install', ink.ref, ink.digest);

  lab.offline();
  const second = apply('nam', v2.ref, familyCard, 'updated');
  const painted = apply(
    'nam',
    ink.ref,
    second.output,
    'painted',
    'shape.recolor',
    'accent',
    '#128879',
  );
  const undeclared = denied('nam', 'summary', ink.ref, painted.output);
  member('rollback', v1.ref, v1.digest);
  const back = apply('nam', v1.ref, painted.output, 'restored');
  assert.deepEqual(words(back.output), words(familyCard));
  assert.equal(json(back.output).nodes.accent.fills[0].color, '#128879');
  assert.ok(words(second.output).includes('99.000đ'));

  run('lan', 'revoke', v1.ref, v1.digest);
  const revoked = denied('nam', 'preview', v1.ref, board);
  run('owner', 'member', 'studio', 'nam', 'remove');
  assert.deepEqual(
    find().map((item) => item.ref),
    outsider,
  );

  console.log(
    JSON.stringify(
      {
        reader,
        outsider,
        reviewed: [v1, v2, ink],
        offline: {
          added: words(familyCard),
          updated: words(second.output),
          affected: second.preview.affectedInstances,
          recolor: painted.preview,
          rollback: words(back.output),
          output: back.result,
        },
        denied: { ungranted, undeclared, revoked },
        afterRemoval: find().map((item) => item.ref),
      },
      null,
      2,
    ),
  );
} finally {
  lab.close();
}
