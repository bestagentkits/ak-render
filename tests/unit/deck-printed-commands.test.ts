/** Every command a refusal or a panel prints for a deck is run here as printed. */

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { run } from '../../src/cli.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { LOCAL_TOOLS } from '../../src/mcp/mcp-local-tools.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { STUDIO_STRINGS as STRINGS } from '../../src/studio/docs/docs-studio-strings.js';

// biome-ignore lint/suspicious/noExplicitAny: replies are read loosely.
type Any = any;

const NAME = "Bài nói chuyện 'quý 3' của Lan";
const deck = {
  kind: 'deck',
  version: 1,
  meta: { title: 'Kế hoạch "quý 3" của Lan' },
  slides: [
    {
      id: 'where-we-are',
      layout: 'title-content',
      objects: [{ id: 'where-we-are-title', type: 'text', slot: 'title', text: 'One' }],
    },
  ],
};

let base: string;
let root: string;
let file: string;
let studio: DocsStudio | undefined;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'ak-render-printed-'));
  root = join(base, 'my talks');
  mkdirSync(root);
  file = join(root, `${NAME}.yaml`);
  writeFileSync(file, stringify(deck));
});
afterEach(async () => {
  await studio?.close();
  studio = undefined;
  rmSync(base, { recursive: true, force: true });
});

async function cli(words: string[], input?: string) {
  let out = '';
  let err = '';
  const code = await run(words, {
    ...(input === undefined ? {} : { stdin: () => input }),
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
  });
  return { code, out, err };
}

/** Run a printed command: a real shell splits it into words. */
async function paste(command: string) {
  const split = execFileSync('sh', ['-c', `printf '%s\\0' ${command}`], { encoding: 'utf8' });
  const [program, ...words] = split.split('\0').slice(0, -1);
  expect(program).toBe('ak-render');
  return cli(words);
}

async function succeeds(command: string) {
  const done = await paste(command);
  expect({ command, code: done.code, err: done.err }).toMatchObject({ code: 0 });
  return done;
}

const inTicks = (text: string) =>
  [...text.matchAll(/`(ak-render [^`]+)`/gu)].map((m) => m[1] as string);

const workspace = (args: Record<string, unknown>) =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(args) as Promise<Any>;

async function panel(): Promise<Any> {
  studio = await startDocsStudio({ root });
  const get = async (path: string) =>
    (await (await fetch(new URL(path, studio?.url))).json()) as Any;
  const { documents } = await get('api/documents');
  return get(`api/document?id=${encodeURIComponent(documents[0].id)}`);
}

describe('commands printed for a deck', () => {
  it('from the Docs Studio panel: outline it, change it and render it', async () => {
    const { commands } = await panel();
    expect(commands).toHaveLength(3);
    for (const command of commands) await succeeds(command);
    expect(readFileSync(join(root, `${NAME}.html`), 'utf8')).toContain('One');
    // The change command stays good: the file kept its title.
    expect(readFileSync(file, 'utf8')).toContain('quý 3');
  });

  it('from a Docs Studio refusal', async () => {
    const info = await panel();
    const refused = await fetch(new URL(`api/view?id=${encodeURIComponent(info.id)}`, studio?.url));
    expect(refused.status).toBe(409);
    const commands = inTicks(((await refused.json()) as Any).message);
    expect(commands).toHaveLength(3);
    for (const command of commands) await succeeds(command);
  });

  it('from the panel of a deck that cannot be drawn: no render command', async () => {
    writeFileSync(file, stringify(STATES.overflowing));
    const { commands } = await panel();
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) await works(command);
  });

  it('from the panel of a broken deck: the check says what is wrong', async () => {
    await workspace({ action: 'list' });
    writeFileSync(file, stringify({ ...deck, slides: 'none' }));
    const info = await panel();
    expect(info.problems[0]).toMatchObject({ path: expect.stringContaining('slides') });
    expect(info.commands).toHaveLength(1);
    const done = await paste(info.commands[0]);
    expect(done.code).not.toBe(0);
    expect(done.err + done.out).toContain('slides');
  });

  it('after `export` cannot draw a deck: the check it names says why', async () => {
    writeFileSync(file, stringify(STATES.overflowing));
    const refused = await cli(['export', file, '--format', 'pdf', '--out', join(root, 'x.pdf')]);
    expect(refused.code).toBe(1);
    const commands = inTicks(refused.err);
    expect(commands).toHaveLength(1);
    await works(commands[0] as string);
  });

  it.each([
    ['motion audit', ['motion', 'audit']],
    ['motion studio', ['motion', 'studio']],
    ['repair', ['repair']],
    ['publish', ['publish']],
  ])('after `%s` refuses one', async (_name, words) => {
    const refused = await cli([...words, file]);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('does not work on a deck');
    const commands = inTicks(refused.err);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) await succeeds(command);
  });

  it.each(['out.html', '../outside.html', `${NAME}.yaml`, 'notes.yaml'])(
    'after `docs export` refuses one, writing %s',
    async (out) => {
      writeFileSync(join(root, 'notes.yaml'), 'mine: 1\n');
      const before = readFileSync(file, 'utf8');
      const refused = await cli([
        'docs',
        'export',
        `${NAME}.yaml`,
        '--out',
        join(root, out),
        '--root',
        root,
      ]);
      expect(refused.code).not.toBe(0);
      const commands = inTicks(refused.err);
      expect(commands).toHaveLength(1);
      await agreed(commands[0] as string);
      expect(readFileSync(file, 'utf8')).toBe(before);
      expect(readFileSync(join(root, 'notes.yaml'), 'utf8')).toBe('mine: 1\n');
    },
  );

  it('after `docs export` refuses a broken one', async () => {
    await workspace({ action: 'list' });
    writeFileSync(file, stringify({ ...deck, slides: 'none' }));
    const refused = await cli([
      'docs',
      'export',
      `${NAME}.yaml`,
      '--out',
      'x.html',
      '--root',
      root,
    ]);
    const [command] = inTicks(refused.err);
    const done = await paste(command as string);
    expect(done.err + done.out).toContain('slides');
  });

  it('in the listing note of a broken deck', async () => {
    await workspace({ action: 'list' });
    writeFileSync(file, stringify({ ...deck, slides: 'none' }));
    const listed = await cli(['document', 'list', '--root', root, '--actor', 'person']);
    // The listing is JSON, which escapes quotes and backslashes; the note on
    // stderr is what a person pastes.
    const commands = inTicks(listed.err);
    expect(commands).toHaveLength(1);
    const done = await paste(commands[0] as string);
    expect(done.code).toBe(0);
    expect(done.err + done.out).toContain('does not validate');
  });

  it('keeps repair, publish and the motion audit of MCP free of commands for pages', () => {
    const tool = LOCAL_TOOLS.find((one) => one.name === 'audit-motion');
    const answer = JSON.stringify(tool?.run({ spec: stringify(deck) } as never, {} as never));
    expect(answer).toContain('audit-ui');
    expect(answer).not.toContain('"isError":false');
  });

  it('after a patch refuses a /blocks path: the path it names applies', async () => {
    const got = await workspace({ action: 'get', documentId: `${NAME}.yaml` });
    const send = (path: string) =>
      workspace({
        action: 'patch',
        documentId: got.document.documentId,
        baseRevision: got.document.headRevision,
        ops: [{ op: 'replace', path, value: 'Two' }],
      });
    const refused = await send('/blocks/@where-we-are-title/text');
    expect(refused.ok).toBe(false);
    const named = /(\/slides\/\S+?\/text)/u.exec(JSON.stringify(refused))?.[1];
    expect(named).toBe('/slides/@where-we-are/objects/@where-we-are-title/text');
    expect(await send(named as string)).toMatchObject({ ok: true });
  });

  it('after a theme a deck cannot use', async () => {
    const refused = await cli([file, '--theme', 'no-such-theme', '--out', join(root, 'x.html')]);
    const commands = inTicks(refused.err + refused.out);
    expect(commands).toHaveLength(1);
    await succeeds(commands[0] as string);
  });

  it('after an export onto a deck is refused: the listing it names', async () => {
    await workspace({ action: 'list' });
    const refused = await cli([
      ...['document', 'export', `${NAME}.yaml`, '--out', `${NAME}.yaml`],
      ...['--root', root, '--actor', 'person'],
    ]);
    expect(refused.code).not.toBe(0);
    const command = /next: (ak-render .+)/u.exec(refused.err + refused.out)?.[1];
    await succeeds(command as string);
  });
});

/** A command that only checks may report problems; any other must succeed. */
async function works(command: string) {
  const done = await paste(command);
  if (!/^ak-render (validate|audit-ui) /u.test(command)) {
    expect({ command, code: done.code, err: done.err }).toMatchObject({ code: 0 });
  }
  // Refusing the command itself would report no problems of the deck.
  expect(done.err).not.toMatch(/does not work on|cannot read|usage:/u);
  return done;
}

/**
 * A command that writes over or hands out asks first: nothing is done until the
 * person's flag is added.
 */
async function agreed(command: string) {
  expect(command).not.toMatch(/--(?:confirm|overwrite|force|yes)/u);
  // A check writes nothing, and fails when the deck has something wrong.
  if (/^ak-render (validate|audit-ui) /u.test(command)) return works(command);
  const asked = await paste(command);
  if (asked.code === 0) return asked;
  const flag = /--(?:confirm|overwrite)/u.exec(asked.err)?.[0];
  expect({ command, err: asked.err }).toMatchObject({
    err: expect.stringMatching(/ask the person/iu),
  });
  return works(`${command} ${flag}`);
}

const STATES = {
  valid: deck,
  broken: { ...deck, slides: [{ layout: 'nope' }] },
  'without slides': { ...deck, slides: [] },
  // It validates, but no page can be made of it: the words do not fit.
  overflowing: {
    ...deck,
    slides: [
      {
        ...deck.slides[0],
        objects: [
          { id: 'where-we-are-title', type: 'text', slot: 'title', text: 'Too much '.repeat(400) },
        ],
      },
    ],
  },
};

describe('every refusal of a deck, in each state, runs as printed', () => {
  const refusals = [
    ['motion audit', ['motion', 'audit']],
    ['motion studio', ['motion', 'studio']],
    ['repair', ['repair']],
    ['publish', ['publish']],
  ] as const;
  const cases = Object.keys(STATES).flatMap((state) =>
    refusals.map(([name, words]) => [state as keyof typeof STATES, name, words] as const),
  );

  it.each(cases)('a %s deck: `%s`', async (state, _name, words) => {
    writeFileSync(file, stringify(STATES[state]));
    const refused = await cli([...words, file]);
    expect(refused.err).toContain('does not work on a deck');
    const commands = inTicks(refused.err);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) await works(command);
  });

  const exported = () =>
    cli(['docs', 'export', `${NAME}.yaml`, '--out', join(root, 'x.html'), '--root', root]);

  it.each(Object.keys(STATES) as (keyof typeof STATES)[])(
    'a %s deck: `docs export`, untracked and tracked',
    async (state) => {
      writeFileSync(file, stringify(STATES[state]));
      for (const tracked of [false, true]) {
        if (tracked) await workspace({ action: 'list' });
        const refused = await exported();
        const commands = inTicks(refused.err);
        expect(commands).toHaveLength(1);
        await agreed(commands[0] as string);
      }
    },
  );

  it('an untracked broken deck under another name: `docs export` names the check', async () => {
    writeFileSync(join(root, 'new broken.yaml'), stringify(STATES.broken));
    const refused = await cli([
      ...['docs', 'export', 'new broken.yaml', '--out', join(root, 'y.html')],
      ...['--root', root],
    ]);
    expect(inTicks(refused.err)[0]).toMatch(/^ak-render validate /u);
  });

  it('a deleted deck: `docs export` brings it back', async () => {
    await workspace({ action: 'list' });
    rmSync(file);
    const refused = await exported();
    const commands = inTicks(refused.err);
    expect(commands).toHaveLength(1);
    await agreed(commands[0] as string);
    expect(existsSync(file)).toBe(true);
  });

  it('a deleted deck: the panel mentions no button it lacks', async () => {
    await workspace({ action: 'list' });
    rmSync(file);
    const info = await panel();
    expect(info.status).toBe('missing');
    for (const command of info.commands) await agreed(command);
    for (const words of Object.values(STRINGS)) {
      expect(words.deckMissing).not.toContain(words.replace);
      expect(words.deckInvalid).not.toContain(words.replace);
    }
  });

  it('a deck outline given to `publish`: compose it first', async () => {
    const input = join(root, "talk 'one'.yaml");
    writeFileSync(
      input,
      stringify({ intent: 'deck-outline', content: { report: '# T\n\n## S\n\nWe ship.\n' } }),
    );
    const refused = await cli(['publish', input]);
    expect(refused.err).toContain('does not work on a deck');
    const [command] = inTicks(refused.err);
    expect(command).toMatch(/^ak-render compose /u);
    await works(command as string);
    const again = inTicks((await cli(['publish', input])).err)[0];
    expect(again).not.toBe(command);
  });

  it('a deck outline on stdin: the composed spec takes a free name', async () => {
    const before = process.cwd();
    process.chdir(root);
    try {
      writeFileSync('deck.yaml', 'mine\n');
      const input = stringify({
        intent: 'deck-outline',
        content: { report: '# T\n\n## S\n\nWe ship.\n' },
      });
      const refused = await cli(['publish', '-'], input);
      expect(refused.err).toContain('piping the same input in');
      expect(inTicks(refused.err)).toEqual(['ak-render compose - --spec-out deck-2.yaml']);
      const done = await cli(['compose', '-', '--spec-out', 'deck-2.yaml'], input);
      expect(done.code).toBe(0);
      expect(readFileSync('deck.yaml', 'utf8')).toBe('mine\n');
    } finally {
      process.chdir(before);
    }
  });

  it('a deck on stdin given to `repair`: check it, save it, then patch the file', async () => {
    const before = process.cwd();
    process.chdir(root);
    try {
      writeFileSync('deck.yaml', 'mine\n');
      const refused = await cli(['repair', '-'], stringify(deck));
      expect(refused.err).toContain('save it to deck-2.yaml');
      const [check, change] = inTicks(refused.err);
      expect(check).toBe('ak-render validate -');
      expect(change).toMatch(/^ak-render patch deck-2\.yaml /u);
      writeFileSync('deck-2.yaml', stringify(deck));
      await works(change as string);
    } finally {
      process.chdir(before);
    }
  });

  it('over MCP, a deck outline given to `publish`: compose first', async () => {
    const publish = LOCAL_TOOLS.find((one) => one.name === 'publish');
    const content = { report: '# T\n\n## S\n\nWe ship.\n' };
    for (const args of [
      { intent: 'deck-outline', content, out: 'x.html' },
      { spec: stringify({ intent: 'deck-outline', content }), out: 'x.html' },
      { spec: { intent: 'deck-outline', content }, out: 'x.html' },
    ]) {
      const reply = JSON.stringify(await publish?.run(args as never, { cwd: root } as never));
      expect(reply).toContain('compose it first with compose');
      expect(reply).not.toContain(root);
    }
    const compose = LOCAL_TOOLS.find((one) => one.name === 'compose');
    const done = await compose?.run(
      { intent: 'deck-outline', content, out: 'x.html' } as never,
      { cwd: root } as never,
    );
    expect(JSON.stringify(done)).toContain('\\"ok\\": true');
  });

  it('over MCP, a deck is named without a local folder', async () => {
    await workspace({ action: 'list' });
    writeFileSync(join(root, 'other.yaml'), stringify(deck).replaceAll('where-we-are', 'other'));
    rmSync(file);
    const replies = [
      await workspace({ action: 'list' }),
      await workspace({ action: 'get', documentId: `${NAME}.yaml` }),
      await workspace({ action: 'export', documentId: 'other.yaml', out: `${NAME}.yaml` }),
    ];
    for (const reply of replies) expect(JSON.stringify(reply)).not.toContain(root);
  });

  it('a held deck name in Docs Studio is told apart from a held page', async () => {
    await workspace({ action: 'list' });
    rmSync(file);
    studio = await startDocsStudio({ root });
    const session = new URL(studio.url).pathname.split('/')[2] as string;
    const created = await fetch(`${studio.url}api/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ak-docs': session },
      body: JSON.stringify({ path: `${NAME}.yaml`, title: 'T' }),
    });
    expect(await created.json()).toMatchObject({ code: 'NAME_HELD', heldDeck: true });
    for (const words of Object.values(STRINGS)) {
      expect(words.errorHeldDeck).not.toContain(words.replace);
    }
  });

  describe.each(['missing', 'invalid'] as const)(
    'a damaged history over a file that is %s: the steps work in order',
    (state) => {
      /** Two revisions, the newest record unreadable, then the file lost or broken. */
      async function damage() {
        await workspace({ action: 'list' });
        writeFileSync(file, stringify({ ...deck, meta: { title: 'Two' } }));
        await workspace({ action: 'list' });
        const [history] = readdirSync(join(root, '.ak-docs'));
        const folder = join(root, '.ak-docs', history as string, 'revisions');
        writeFileSync(join(folder, readdirSync(folder).sort().at(-1) as string), '{broken');
        if (state === 'missing') rmSync(file);
        else writeFileSync(file, stringify({ ...deck, slides: 'none' }));
      }

      /** The first command, what the person then does, and the recovery. */
      async function follow(commands: string[]) {
        expect(commands).toHaveLength(2);
        const [first, recover] = commands as [string, string];
        if (state === 'missing') {
          expect(first).toContain(' export ');
          await works(first);
          const out = readdirSync(root).find((name) => name.includes('readable'));
          writeFileSync(file, `${readFileSync(join(root, out as string), 'utf8')}# copied back\n`);
        } else {
          expect(first).toContain(' validate ');
          await works(first);
          writeFileSync(file, stringify({ ...deck, meta: { title: 'Fixed' } }));
        }
        expect(recover).toContain(' recover ');
        await agreed(recover);
      }

      it('in the Studio panel', async () => {
        await damage();
        const info = await panel();
        expect(info).toMatchObject({ status: 'damaged', file: state });
        await follow(info.commands);
      });

      it('after `docs export`', async () => {
        await damage();
        const refused = await cli([
          'docs',
          'export',
          `${NAME}.yaml`,
          '--out',
          'x.html',
          '--root',
          root,
        ]);
        expect(refused.err).toContain('first');
        await follow(inTicks(refused.err));
      });
    },
  );

  it('over MCP, what compose is told to take is taken', async () => {
    const tool = (name: string) => LOCAL_TOOLS.find((one) => one.name === name);
    const content = { report: '# T\n\n## S\n\nWe ship.\n' };
    const asked = { intent: 'deck-outline', content };
    const reply = JSON.stringify(
      await tool('publish')?.run({ ...asked, out: 'p.html' } as never, { cwd: root } as never),
    );
    const named = [...reply.matchAll(/`(\w+)`/gu)].map((m) => m[1]);
    expect(named).toEqual(['dryRun', 'out', 'returnSpec']);
    for (const extra of [
      { dryRun: true },
      { out: 'a.html' },
      { out: 'b.html', returnSpec: true },
    ]) {
      const done = await tool('compose')?.run(
        { ...asked, ...extra } as never,
        {
          cwd: root,
        } as never,
      );
      expect(JSON.stringify(done)).toContain('\\"ok\\": true');
    }
  });

  it('a deck without slides: the patch refusal gives no made-up path', async () => {
    writeFileSync(file, stringify(STATES['without slides']));
    const refused = await cli([
      ...['patch', file],
      '[{"op":"replace","path":"/blocks/@x/text","value":"a"}]',
    ]);
    expect(refused.err).toContain('/slides/-');
    expect(refused.err).not.toContain('undefined');
  });

  it('says `repair` cannot, naming each command after its own verb', async () => {
    const refused = await cli(['repair', file]);
    expect(refused.err).toMatch(
      /check it with `ak-render validate [^`]+`, then change it with `ak-render patch [^`]+`/u,
    );
  });

  it('answers a directory given to `motion studio` as for a page', async () => {
    const directory = join(base, 'a.yaml');
    mkdirSync(directory);
    const got = await cli(['motion', 'studio', directory]);
    await new Promise((done) => setTimeout(done, 100));
    expect(got.err).not.toContain('cannot read');
  });
});

describe('commands printed for a name a deleted file still holds', () => {
  const held = `${NAME}.yaml`;

  /** A deck with history whose file is gone, and another to work from. */
  async function deleted() {
    await workspace({ action: 'list' });
    rmSync(file);
    writeFileSync(join(root, 'other.yaml'), stringify(deck).replaceAll('where-we-are', 'other'));
    await workspace({ action: 'list' });
  }

  async function bringBack(said: string, run: (command: string) => Promise<unknown>) {
    const commands = inTicks(said);
    expect({ said, found: commands.length }).toMatchObject({ found: 2 });
    for (const command of commands) await run(command);
    expect(readFileSync(file, 'utf8')).toContain('where-we-are');
  }

  it.each([
    ['docs create', () => ['docs', 'create', held, '--root', root]],
    ['docs export', () => ['docs', 'export', 'page.yaml', '--out', file, '--root', root]],
    [
      'document export',
      () => [
        ...['document', 'export', 'other.yaml', '--out', held],
        ...['--root', root, '--actor', 'person', '--confirm'],
      ],
    ],
  ])('from `%s`: history, then restore, run from any folder', async (name, words) => {
    await deleted();
    // A deck is not exported by `docs`; a page is, and meets the same name.
    if (name === 'docs export') {
      writeFileSync(
        join(root, 'page.yaml'),
        'version: 1\nmeta: { title: P }\nblocks:\n  - { type: text, id: a, text: a }\n',
      );
    }
    const refused = await cli(words());
    expect(refused.code).not.toBe(0);
    expect(existsSync(file)).toBe(false);
    await bringBack(refused.err + refused.out, agreed);
  });

  it('from the MCP tool, which names no folder: run in the documents folder', async () => {
    await deleted();
    const reply = await workspace({ action: 'export', documentId: 'other.yaml', out: held });
    const said = String(reply.message);
    expect(said).not.toContain(root);
    expect(said).toContain('in the documents folder');
    const before = process.cwd();
    process.chdir(root);
    try {
      await bringBack(said, agreed);
    } finally {
      process.chdir(before);
    }
  });
});
