// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into nodes and build hostile documents.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  applyCommands,
  type Command,
  createDesignSession,
  DESIGN_LIMITS,
  type DesignDocument,
  designHash,
  loadDesign,
  parseDesign,
  saveDesign,
  serializeDesign,
  validateDesign,
} from '../../src/design/index.js';
import { DiagnosticBag } from '../../src/diagnostics.js';
import { createMemoryBackend } from '../../src/document/local-history.js';
import { validateUrl } from '../../src/registry/prop-schema.js';
import { parseEmbeddedAssets } from '../../src/spec/embedded-assets.js';
import { card } from './design-fixture.js';

/** Only the signature and the digest are checked, so a few bytes stand in for a file. */
function file(mime: string, magic: number[] | string, extra: Record<string, unknown> = {}) {
  const head = typeof magic === 'string' ? Buffer.from(magic, 'latin1') : Buffer.from(magic);
  const bytes = Buffer.concat([head, Buffer.alloc(12, 7)]);
  return {
    mime,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    data: bytes.toString('base64'),
    ...extra,
  };
}
const FONTS = [
  ['font/ttf', [0, 1, 0, 0]],
  ['font/ttf', 'true'],
  ['font/otf', 'OTTO'],
  ['font/otf', [0, 1, 0, 0]],
  ['font/woff', 'wOFF'],
  ['font/woff2', 'wOF2'],
] as const;
const face = (extra: Record<string, unknown> = {}) =>
  file('font/woff2', 'wOF2', { family: 'Inter', weight: 400, fontStyle: 'normal', ...extra });

const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const setAsset = (id: string, asset: any): Command => ({ type: 'setAsset', id, asset });
const lock = (id: string, aspect: string): Command => ({
  type: 'setLocks',
  id,
  locks: { [aspect]: true },
});
function edited(doc: DesignDocument, ...commands: Command[]): DesignDocument {
  const result = applyCommands(doc, commands);
  if (!result.ok) throw new Error(`${result.message} ${JSON.stringify(result.diagnostics)}`);
  return result.document;
}
const outcome = (doc: DesignDocument, ...commands: Command[]) => {
  const result = applyCommands(doc, commands);
  return result.ok ? 'applied' : result.code;
};
const errors = (mutate: (doc: any) => void) => {
  const doc = structuredClone(card()) as any;
  mutate(doc);
  return validateDesign(doc)
    .filter((d) => d.severity === 'error')
    .map((d) => `${d.code} ${d.path}`);
};
const node = (doc: DesignDocument, id: string) => doc.nodes[id] as any;

describe('font signatures', () => {
  it('accepts every embeddable font container in a design', () => {
    for (const [mime, magic] of FONTS) {
      const asset = file(mime, magic as any, { family: 'F', weight: 400, fontStyle: 'normal' });
      expect(
        errors((d) => {
          d.assets.f = asset;
        }),
        mime,
      ).toEqual([]);
    }
  });

  it('refuses bytes that are not that font', () => {
    for (const [mime, magic] of [
      ['font/ttf', 'OTTO'],
      ['font/woff', 'wOF2'],
      ['font/woff2', 'wOFF'],
      ['font/otf', 'ttcf'],
    ] as const)
      expect(
        errors((d) => {
          d.assets.f = face({ ...file(mime, magic) });
        }),
        mime,
      ).toEqual(['DESIGN_ASSET $.assets.f.mime']);
  });

  it('keeps pages refusing font assets, with the same diagnostic', () => {
    for (const [mime, magic] of FONTS) {
      const { data } = file(mime, magic as any);
      const result = parseEmbeddedAssets({ f: { type: mime, data } });
      expect(result.assets.size, mime).toBe(0);
      expect(result.diagnostics, mime).toHaveLength(1);
      expect(result.diagnostics[0], mime).toMatchObject({ path: '$.assets.f.type' });
      expect(result.diagnostics[0]?.message, mime).toContain(`"${mime}"`);
    }
  });
});

describe('font faces', () => {
  it('requires family, weight and style on a font', () => {
    for (const field of ['family', 'weight', 'fontStyle'])
      expect(
        errors((d) => {
          const asset: Record<string, unknown> = face();
          delete asset[field];
          d.assets.f = asset;
        }),
        field,
      ).toEqual([`DESIGN_INVALID $.assets.f.${field}`]);
  });

  it('validates each field', () => {
    for (const [field, value] of [
      ['family', ''],
      ['family', 'a"b'],
      ['family', 'x'.repeat(81)],
      ['weight', 0],
      ['weight', 1001],
      ['weight', 400.5],
      ['weight', 'bold'],
      ['weight', [400]],
      ['weight', [700, 400]],
      ['weight', [400, 400]],
      ['weight', [1, 2, 3]],
      ['fontStyle', 'oblique'],
    ] as const)
      expect(
        errors((d) => {
          d.assets.f = face({ [field]: value });
        }),
        `${field} ${JSON.stringify(value)}`,
      ).not.toEqual([]);
    expect(
      errors((d) => {
        d.assets.f = face({ weight: [100, 900] });
      }),
    ).toEqual([]);
  });

  it('refuses the fields on anything that is not a font', () => {
    for (const [field, value] of [
      ['family', 'Inter'],
      ['weight', 400],
      ['fontStyle', 'normal'],
    ] as const)
      expect(
        errors((d) => {
          d.assets.img[field] = value;
        }),
      ).toEqual([`DESIGN_INVALID $.assets.img.${field}`]);
  });

  it('refuses two assets for one face, whatever order they are listed in', () => {
    const duplicate = (a: Record<string, unknown>, b: Record<string, unknown>) =>
      errors((d) => {
        d.assets.b = face(b);
        d.assets.a = face(a);
      });
    const refused = ['DESIGN_ASSET $.assets.b'];
    expect(duplicate({}, {})).toEqual(refused);
    expect(duplicate({}, { family: 'INTER' })).toEqual(refused);
    expect(duplicate({ weight: [100, 900] }, { weight: 700 })).toEqual(refused);
    expect(duplicate({ weight: [100, 400] }, { weight: [400, 900] })).toEqual(refused);
    expect(duplicate({}, { weight: 700 })).toEqual([]);
    expect(duplicate({}, { fontStyle: 'italic' })).toEqual([]);
    expect(duplicate({}, { family: 'Inter Tight' })).toEqual([]);
    expect(duplicate({ weight: [100, 399] }, { weight: [400, 900] })).toEqual([]);
  });

  it('writes faces through commands, undoes them and reads them back', async () => {
    const session = createDesignSession(card());
    const before = serializeDesign(session.document);
    expect(session.apply([setAsset('f', face())]).ok).toBe(true);
    expect(session.apply([setAsset('g', face())])).toMatchObject({ code: 'INVALID_DOCUMENT' });
    const after = serializeDesign(session.document);
    const parsed = parseDesign(after);
    expect(parsed.ok && serializeDesign(parsed.document)).toBe(after);

    const backend = createMemoryBackend();
    const saved = await saveDesign(backend, session.document, {
      baseRevision: null,
      actor: { kind: 'person' },
      at: '2026-01-01T00:00:00.000Z',
    });
    expect(saved.ok).toBe(true);
    const loaded = await loadDesign(backend, session.document.id);
    expect(loaded.ok && serializeDesign(loaded.document)).toBe(after);

    session.undo();
    expect(serializeDesign(session.document)).toBe(before);
  });

  it('holds a style lock against a change of the face, not of its display name', () => {
    const doc = edited(
      card(),
      setAsset('f', face({ name: 'inter.woff2' })),
      lock('title', 'style'),
    );
    expect(outcome(doc, setAsset('f', face({ name: 'other.woff2' })))).toBe('applied');
    expect(outcome(doc, setAsset('f', face({ weight: 700 })))).toBe('LOCKED');
    expect(outcome(doc, setAsset('f', face({ fontStyle: 'italic' })))).toBe('LOCKED');
    expect(outcome(doc, setAsset('f', face({ family: 'Other' })))).toBe('LOCKED');
    expect(outcome(doc, setAsset('f', null))).toBe('LOCKED');
  });
});

const run = (start: number, end: number, extra: Record<string, unknown> = {}) => ({
  start,
  end,
  textStyle: {},
  ...extra,
});
const bold = { fontWeight: 700 };
const URL = 'https://example.com/a';

describe('text links', () => {
  const linked = () => edited(card(), set('title', { runs: [run(0, 6, { href: URL })] }));

  it('accepts what a Page Spec link accepts and refuses what it refuses', () => {
    const spec = (href: string) => validateUrl({ kind: 'url' }, href, '$', new DiagnosticBag());
    const design = (href: string) =>
      errors((d) => {
        d.nodes.title.runs = [run(0, 3, { href })];
      });
    for (const href of [
      URL,
      'http://example.com',
      'mailto:a@example.com',
      'docs/guide.html',
      '#anchor',
      '?q=1',
    ]) {
      expect(spec(href), href).toBe(true);
      expect(design(href), href).toEqual([]);
    }
    for (const href of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,x',
      'vbscript:x',
      'file:///etc/passwd',
      'ftp://example.com',
      'tel:123',
      '//example.com',
      '\u0001javascript:alert(1)',
      'java\tscript:alert(1)',
      '',
    ]) {
      expect(spec(href), href).toBe(false);
      expect(design(href), href).toEqual(['DESIGN_UNSAFE $.nodes.title.runs[0].href']);
    }
  });

  it('also refuses what a browser would read differently, and long or non-text targets', () => {
    for (const href of [
      ' javascript:alert(1)',
      'a b ',
      '\\\\example.com',
      `https://example.com/${'a'.repeat(DESIGN_LIMITS.hrefLength)}`,
      5,
      null,
    ])
      expect(
        errors((d) => {
          d.nodes.title.runs = [run(0, 3, { href })];
        }),
        String(href).slice(0, 40),
      ).toEqual(['DESIGN_UNSAFE $.nodes.title.runs[0].href']);
  });

  it('checks links in instance overrides, on read and through commands', () => {
    const runs = [run(0, 1, { href: 'javascript:x' })];
    expect(outcome(card(), set('use', { overrides: { label: { runs } } }))).toBe(
      'INVALID_DOCUMENT',
    );
    expect(outcome(card(), set('title', { runs }))).toBe('INVALID_DOCUMENT');
    const doc = structuredClone(card()) as any;
    doc.nodes.title.runs = runs;
    expect(parseDesign(JSON.stringify(doc)).ok).toBe(false);
  });

  it('diffs, hashes, duplicates, undoes and round-trips a link', () => {
    const session = createDesignSession(card());
    const hash = session.hash;
    const result = session.apply([set('title', { runs: [run(0, 3, { href: URL })] })]);
    expect(result.ok && result.changes.map((c) => c.key)).toEqual(['title']);
    expect(session.hash).not.toBe(hash);
    const text = serializeDesign(session.document);
    const parsed = parseDesign(text);
    expect(parsed.ok && serializeDesign(parsed.document)).toBe(text);
    const copy = edited(session.document, { type: 'duplicate', id: 'title' });
    expect(node(copy, 'title-c1').runs[0].href).toBe(URL);
    session.undo();
    expect(session.hash).toBe(hash);
  });

  it('is protected by a content lock and not by a style lock', () => {
    const content = edited(linked(), lock('title', 'content'));
    const style = edited(linked(), lock('title', 'style'));
    for (const runs of [
      [run(0, 6, { href: 'https://example.com/b' })],
      [run(0, 5, { href: URL })],
      [run(0, 6)],
    ]) {
      expect(outcome(content, set('title', { runs }))).toBe('LOCKED');
      expect(outcome(style, set('title', { runs }))).toBe('applied');
    }
    // Restyling part of a link splits the run but leaves the link as it was.
    const restyled = set('title', {
      runs: [run(0, 2, { textStyle: bold, href: URL }), run(2, 6, { href: URL })],
    });
    expect(outcome(content, restyled)).toBe('applied');
    expect(outcome(style, restyled)).toBe('LOCKED');
  });

  it('lets a style lock ignore runs that are split only by links', () => {
    const doc = edited(
      card(),
      set('title', { runs: [run(0, 6, { textStyle: bold })] }),
      lock('title', 'style'),
    );
    const split = [
      run(0, 3, { textStyle: bold, href: URL }),
      run(3, 6, { textStyle: bold }),
      run(7, 9, { href: URL }),
    ];
    expect(outcome(doc, set('title', { runs: split }))).toBe('applied');
  });

  it('protects links inside containers and instance overrides', () => {
    const runs = [run(0, 1, { href: URL })];
    const panel = edited(card(), lock('panel', 'content'));
    expect(outcome(panel, set('title', { runs }))).toBe('LOCKED');
    const use = edited(card(), lock('use', 'content'));
    expect(outcome(use, set('use', { overrides: { label: { runs } } }))).toBe('LOCKED');
  });

  it('resets links with the content and styling with the style, each keeping the other', () => {
    const baseline = edited(card(), set('title', { runs: [run(0, 6, { href: URL })] }));
    const changed = edited(
      baseline,
      set('title', { runs: [run(2, 4, { textStyle: bold, href: 'https://example.com/b' })] }),
    );
    const session = createDesignSession(changed);
    session.reset('title', 'content', baseline);
    expect(node(session.document, 'title').runs).toEqual([
      run(0, 2, { href: URL }),
      run(2, 4, { textStyle: bold, href: URL }),
      run(4, 6, { href: URL }),
    ]);
    session.undo();
    session.reset('title', 'style', baseline);
    expect(node(session.document, 'title').runs).toEqual([
      run(2, 4, { href: 'https://example.com/b' }),
    ]);
  });
});

describe('documents without fonts or links', () => {
  it('keep the bytes and the hash they had', () => {
    expect(createHash('sha256').update(serializeDesign(card())).digest('hex')).toBe(
      '200929ec27838dc67579733cd1078772fe44fe7783781f74e540fe9c46845e3d',
    );
    expect(designHash(card())).toBe('d-0zpf9wv1y4oej3');
  });
});
