/** Deck replies say what is cut and what is private, and a save cannot drop a lock unasked. */

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { audienceDeck, DECK_FIELD_VISIBILITY, privateParts } from '../../src/deck/audience.js';
import type { DeckDocument } from '../../src/deck/types.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { LOCAL_DOCUMENT_TOOL } from '../../src/mcp/mcp-document-tool.js';
import { handleMcpMessage } from '../../src/mcp-server.js';
import { DOCS_STUDIO_JS } from '../../src/studio/docs/docs-studio-client.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { STUDIO_STRINGS as STRINGS } from '../../src/studio/docs/docs-studio-strings.js';

let root = '';
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-deck-replies-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// biome-ignore lint/suspicious/noExplicitAny: replies are read loosely.
type Any = any;

const mcp = async (name: string, args: Record<string, unknown>) => {
  const answer = (await handleMcpMessage(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { cwd: root, home: root },
  )) as Any;
  const raw = answer.result.content[0].text as string;
  return { failed: answer.result.isError === true, raw };
};
const documentTool = async (args: Record<string, unknown>): Promise<Any> => {
  const documents = { workspace: createDocumentWorkspace({ root, actor: { kind: 'agent' } }) };
  const answer = (await LOCAL_DOCUMENT_TOOL.run(args, { documents } as never)) as Any;
  return JSON.parse(answer.content[0].text);
};
const cli = async (...argv: string[]) => {
  let stderr = '';
  const io = {
    stdout: () => {},
    stderr: (text: string) => {
      stderr += text;
    },
  };
  return { code: await run(argv, io), stderr };
};

const slide = (i: number, objects: object[]) => ({
  id: `s${i}`,
  layout: 'title-content',
  objects,
});
const title = (i: number, text: string) => ({ id: `t${i}`, type: 'text', slot: 'title', text });
const long = 'Too much '.repeat(400);
const talk = (slides: object[]) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Talk' },
  slides,
});

/** 59 slides that only warn (a dead link each), then one cut title. */
const warnsThenCuts = talk([
  ...Array.from({ length: 59 }, (_, i) =>
    slide(i + 1, [
      title(i + 1, 'Fine'),
      { id: `b${i + 1}`, type: 'text', slot: 'body', text: [{ text: 'here', href: '#nowhere' }] },
    ]),
  ),
  slide(60, [title(60, long)]),
]);

describe('a capped reply', () => {
  it.each(['render', 'validate'])('of %s names a cut title after many warnings', async (name) => {
    const args = { spec: warnsThenCuts, allowOverflow: true };
    const reply = await mcp(name, name === 'render' ? { ...args, out: 'a.html' } : args);
    const body = JSON.parse(reply.raw);
    expect(reply.failed).toBe(false);
    expect(body.diagnostics).toHaveLength(20);
    expect(body.diagnostics[0].path).toContain('slides[59]');
    expect(body.moreDiagnostics).toBe(40);
  });

  it('of a document export lists what is cut, with a count', async () => {
    writeFileSync(
      join(root, 'talk.json'),
      JSON.stringify(talk(Array.from({ length: 60 }, (_, i) => slide(i, [title(i, long)])))),
    );
    const reply = await documentTool({
      action: 'export',
      documentId: 'talk.json',
      out: 'a.html',
      confirm: true,
      allowOverflow: true,
    });
    expect(reply.ok).toBe(true);
    expect(reply.warningCount).toBeGreaterThanOrEqual(60);
    expect(reply.warnings.length).toBeGreaterThan(0);
    expect(reply.warnings.length).toBeLessThan(60);
    expect(reply.warnings[0].message).toMatch(/needs [\d.]+ (of|units of height)/u);
  });
});

describe('allowOverflow on a page', () => {
  const page = { version: 1, meta: { title: 'P' }, blocks: [{ type: 'text', text: 'x' }] };

  it('is refused by MCP validate and render as having no effect', async () => {
    for (const [name, args] of [
      ['validate', { spec: page }],
      ['render', { spec: page, out: 'a.html' }],
    ] as const) {
      const reply = await mcp(name, { ...args, allowOverflow: true });
      expect(reply.failed).toBe(true);
      expect(reply.raw).toContain('has no effect on a page');
    }
  });

  it('is refused by the command line and a document export', async () => {
    const file = join(root, 'p.json');
    writeFileSync(file, JSON.stringify(page));
    for (const argv of [
      ['validate', file],
      [file, '--out', join(root, 'a.html')],
    ]) {
      const said = await cli(...argv, '--allow-overflow');
      expect(said.code).toBe(2);
      expect(said.stderr).toContain('--allow-overflow has no effect on a page');
    }
    const reply = await documentTool({
      action: 'export',
      documentId: 'p.json',
      out: 'a.html',
      confirm: true,
      allowOverflow: true,
    });
    expect(reply).toMatchObject({ ok: false });
    expect(reply.message).toContain('has no effect on a page');
  });
});

describe('the private parts of a deck', () => {
  const frame = { type: 'canvas-frame', source: 'designs/a.yaml', document: {} };
  const full = {
    ...talk([]),
    brand: {},
    captions: {},
    audio: { src: 'asset:song' },
    assets: { song: {}, spare: {} },
    layouts: [{ name: 'mine', summary: 's', slots: [] }],
    slides: [
      {
        id: 'a',
        layout: 'title-content',
        notes: 'n',
        sources: [],
        duration: 1,
        section: 'x',
        narration: {},
        groups: [{ id: 'g', name: 'mine', members: ['t', 'u'] }],
        objects: [
          { ...title(1, 'T'), id: 't', locks: ['content'] },
          { ...title(2, 'U'), id: 'u', hidden: true },
          { id: 'f', type: 'block', block: { type: 'grid', blocks: [frame] } },
        ],
      },
      { id: 'h', layout: 'title-content', hidden: true, objects: [] },
    ],
  } as unknown as DeckDocument;

  it('names everything the audience copy drops', () => {
    expect(privateParts(full)).toEqual(
      expect.arrayContaining([
        'speaker notes',
        'sources',
        'hidden slides',
        'hidden objects',
        'timing and sections',
        'narration',
        'the brand kit',
        'caption settings',
        'the soundtrack',
        'group names',
        'layout summaries',
        'locks',
        'design frame sources',
        'unused assets',
      ]),
    );
  });

  it('names a top-level design frame source', () => {
    const deck = talk([slide(1, [{ id: 'f', type: 'block', block: frame }])]);
    expect(privateParts(deck as unknown as DeckDocument)).toEqual(['design frame sources']);
  });

  it('has words for every private field', () => {
    // `hidden` is named by what it hides.
    const missed: string[] = [];
    for (const [kind, fields] of Object.entries(DECK_FIELD_VISIBILITY)) {
      for (const [field, visibility] of Object.entries(fields)) {
        if (visibility !== 'private' || field === 'hidden') continue;
        const record = { [field]: {} };
        const deck =
          kind === 'deck'
            ? { ...talk([]), ...record }
            : kind === 'slide'
              ? talk([{ ...slide(1, []), ...record }])
              : kind === 'group'
                ? talk([{ ...slide(1, []), groups: [record] }])
                : kind === 'layout'
                  ? { ...talk([]), layouts: [record] }
                  : talk([slide(1, [{ type: kind, ...record }])]);
        if (privateParts(deck as unknown as DeckDocument).length === 0) {
          missed.push(`${kind}.${field}`);
        }
      }
    }
    expect(missed).toEqual([]);
  });

  it('is empty for a deck the audience copy keeps whole', () => {
    const deck = talk([slide(1, [title(1, 'T')])]) as unknown as DeckDocument;
    expect(audienceDeck(deck).slides).toHaveLength(1);
    expect(privateParts(deck)).toEqual([]);
  });
});

describe('a Studio save of a deck', () => {
  const locked = talk([slide(1, [{ ...title(1, 'Two'), locks: ['content', 'geometry'] }])]);
  const older = talk([slide(1, [title(1, 'One')])]);

  it('is refused past a lock, naming it, unless the override is sent', async () => {
    writeFileSync(join(root, 'talk.json'), JSON.stringify(locked));
    const studio = await startDocsStudio({ root });
    try {
      const session = new URL(studio.url).pathname.split('/')[2] as string;
      const got = await documentTool({ action: 'history', documentId: 'talk.json' });
      const list = (await (await fetch(new URL('api/documents', studio.url))).json()) as Any;
      const { id, path } = list.documents[0];
      const save = async (extra: object) =>
        (await (
          await fetch(new URL('api/save', studio.url), {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-ak-docs': session },
            body: JSON.stringify({
              id,
              opened: path,
              spec: older,
              base: got.revisions[0].id,
              ...extra,
            }),
          })
        ).json()) as Any;
      const refused = await save({});
      expect(refused, JSON.stringify(refused)).toMatchObject({
        status: 'locked',
        locks: [{ object: 't1', locks: ['content', 'geometry'] }],
      });
      expect(refused.message).toContain('content and geometry lock of "t1"');
      expect(readFileSync(join(root, 'talk.json'), 'utf8')).toContain('Two');
      expect(await save({ locks: true })).toMatchObject({ status: 'saved' });
    } finally {
      await studio.close();
    }
  });
});

/** One top-level function of the client script, run with stand-ins for what it calls. */
function clientFunction(name: string, stubs: Record<string, unknown>): Any {
  const start = DOCS_STUDIO_JS.indexOf(`function ${name}(`);
  const source = DOCS_STUDIO_JS.slice(start, DOCS_STUDIO_JS.indexOf('\n}\n', start) + 2);
  return new Function(...Object.keys(stubs), `${source}; return ${name};`)(...Object.values(stubs));
}

describe('Docs Studio deck wording', () => {
  const t =
    (lang: 'en' | 'vi') =>
    (key: string, value = '') =>
      ((STRINGS[lang] as Record<string, string>)[key] ?? key).replace('{0}', value);

  it.each(['en', 'vi'] as const)('offers no text download for a sealed deck (%s)', (lang) => {
    let said = '';
    const show = clientFunction('showDeck', {
      t: t(lang),
      showPanel: (_path: string, text: string) => {
        said = text;
      },
    });
    show({ path: 'talk.json', status: 'missing', unwritable: true, commands: ['run'] });
    expect(said).toContain('talk.json');
    expect(said).not.toMatch(/download|tải/iu);
  });

  it('names locks in Vietnamese', () => {
    const names = clientFunction('lockNames', { t: t('vi') });
    const said = names([{ object: 'a', locks: ['content', 'geometry', 'motion'] }]);
    expect(said).not.toMatch(/content|geometry|motion/u);
  });
});
