/** `ak-render canvas import` and `export` as typed, through the command line's own entry. */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { emptyDesign } from '../../src/design/index.js';

const folder = mkdtempSync(join(tmpdir(), 'ak-canvas-commands-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const design = join(folder, 'card.akdesign');
writeFileSync(design, JSON.stringify(emptyDesign('card', 'Card')));

const ak = async (...args: string[]) => {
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
  return { code, out, err };
};

it('exports a package and imports it back', async () => {
  const pack = join(folder, 'card.akdesign.zip');
  const exported = await ak('export', design, '--out', pack, '--json');
  expect(exported.code).toBe(0);
  expect(JSON.parse(exported.out)).toMatchObject({ output: pack, format: 'package' });
  const back = join(folder, 'back.akdesign');
  const imported = await ak('import', pack, '--out', back);
  expect(imported.code).toBe(0);
  expect(JSON.parse(readFileSync(back, 'utf8'))).toEqual(JSON.parse(readFileSync(design, 'utf8')));
});

it('refuses what it cannot do and writes nothing', async () => {
  const picture = await ak('import', join(folder, 'art.svg'), '--json');
  expect(picture.code).toBe(2);
  expect(picture.out + picture.err).toContain('FORMAT_UNAVAILABLE');
  const yaml = join(folder, 'card.yaml');
  writeFileSync(yaml, 'taken');
  const taken = await ak('export', design, '--format', 'yaml', '--out', yaml);
  expect(taken.code).toBe(1);
  expect(readFileSync(yaml, 'utf8')).toBe('taken');
  const dry = join(folder, 'dry.yaml');
  expect((await ak('export', design, '--out', dry, '--dry-run')).code).toBe(0);
  expect(existsSync(dry)).toBe(false);
});

it('lists both among the canvas commands', async () => {
  const help = await ak();
  expect(help.code).toBe(2);
  expect(help.err).toContain('known: studio, import, export');
  expect(help.err).toMatch(/known: [^\n]*, cloud\b/u);
  expect(help.err).toContain('canvas cloud push <file.akdesign>');
  expect(help.err).toContain('canvas export <design.akdesign|package.zip|design.yaml|design.json>');
});

it('says what to do about an input of any kind that is too large', async () => {
  const advice = async (name: string, bytes: number) => {
    const file = join(folder, name);
    writeFileSync(file, '');
    truncateSync(file, bytes);
    const refused = await ak('export', file, '--out', join(folder, `${name}.out.yaml`));
    rmSync(file);
    expect(refused.err).toContain('is larger than');
    return refused.err;
  };
  const MiB = 1024 * 1024;
  // A package may be over only because of its history, which can be left out.
  const packaged = await advice('big.akdesign.zip', 265 * MiB);
  expect(packaged).toContain('export it again from the design without --include-history');
  expect(packaged).toContain('split the design into several designs');
  for (const name of ['big.akdesign', 'big.yaml'])
    expect(await advice(name, 65 * MiB)).toContain('split it into several designs');
}, 60_000);

it('ends a size or depth refusal of JSON input with a next step', async () => {
  const head = '"format":"akdesign","version":1,"id":"big","children":[],"nodes":{}';
  for (const [name, source] of [
    ['long.akdesign', `{${head},"x":"${'a'.repeat(49 * 1024 * 1024)}"}`],
    ['many.json', `{${head},"x":[${'0,'.repeat(3_000_000)}0]}`],
    ['deep.akdesign', `{${head},"x":${'['.repeat(2_000)}${']'.repeat(2_000)}}`],
  ] as const) {
    const file = join(folder, name);
    writeFileSync(file, source);
    const refused = await ak('export', file, '--out', join(folder, `${name}.out.yaml`));
    rmSync(file);
    expect(refused.err, name).toContain(
      name.startsWith('deep')
        ? 'take out the deeply nested value'
        : 'make the design smaller or split it into several designs',
    );
  }
}, 60_000);

it('documents both commands where the Studio command is listed', () => {
  const read = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
  expect(read('README.md')).toMatch(
    /canvas import[\s\S]*canvas export|canvas export[\s\S]*canvas import/u,
  );
  for (const name of ['README.md', 'llms.txt']) expect(read(name)).toContain('canvas-export.md');
});
