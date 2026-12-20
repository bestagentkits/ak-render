import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  compile,
  EMBEDDED_ASSET_LIMITS,
  type JsonValue,
  pruneAssets,
  validate,
} from '../../src/index.js';
import {
  assetDigest,
  checkEmbeddable,
  contentAssetId,
  parseEmbeddedAssets,
} from '../../src/spec/embedded-assets.js';
import { sha256Bytes } from '../../src/spec/sha256.js';

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PDF = Buffer.from('%PDF-1.4\n% test\n', 'latin1').toString('base64');
const WAV = Buffer.concat([
  Buffer.from('RIFF$\u0000\u0000\u0000WAVEfmt ', 'latin1'),
  Buffer.alloc(16),
]).toString('base64');

function spec(blocks: JsonValue[], assets?: Record<string, JsonValue>): JsonValue {
  const out: Record<string, JsonValue> = { version: 1, meta: { title: 'Files', locale: 'en' } };
  if (assets !== undefined) out.assets = assets;
  out.blocks = blocks;
  return out;
}

function errors(input: JsonValue) {
  return validate(input).diagnostics.filter((entry) => entry.severity === 'error');
}

function warnings(input: JsonValue) {
  return validate(input).diagnostics.filter((entry) => entry.severity === 'warning');
}

const image = { type: 'image', src: 'asset:logo', alt: 'Logo' };

/** Base64 as it appears in an attribute (padding is entity-escaped). */
const attr = (data: string) => data.replaceAll('=', '&#61;');

describe('embedded assets', () => {
  it('compiles an embedded image to a data URI with no network', () => {
    const input = spec([image], { logo: { type: 'image/png', data: PNG, name: 'logo.png' } });
    expect(errors(input)).toEqual([]);
    const html = compile(input).html;
    expect(html).toContain(`src="data:image/png;base64,${attr(PNG)}"`);
    expect(html).not.toMatch(/(?:src|href)="https?:/u);
    // An image needs no media-src.
    expect(html).not.toMatch(/media-src data:/u);
  });

  it('opens media-src to data: only when embedded audio or video is used', () => {
    const input = spec(
      [
        {
          type: 'audio',
          src: 'asset:note',
          title: 'Note',
          fallback: { description: 'A spoken note.' },
        },
      ],
      { note: { type: 'audio/wav', data: WAV } },
    );
    expect(errors(input)).toEqual([]);
    expect(compile(input).html).toMatch(/media-src data: /u);
    expect(compile(spec([{ type: 'text', text: 'Plain' }])).html).not.toMatch(/media-src data:/u);
  });

  it('renders an attachment as a download with its name, type and size', () => {
    const input = spec(
      [{ type: 'attachment', src: 'asset:pack', title: 'Board pack', caption: 'For the board' }],
      { pack: { type: 'application/pdf', data: PDF, name: 'board-pack.pdf' } },
    );
    expect(errors(input)).toEqual([]);
    const html = compile(input).html;
    expect(html).toContain('download="board-pack.pdf"');
    expect(html).toContain(`href="data:application/pdf;base64,${attr(PDF)}"`);
    expect(html).toContain('For the board');
  });

  it('names a missing asset and a wrong kind of file at the block', () => {
    const missing = errors(spec([image]));
    expect(missing[0]?.message).toMatch(/"asset:logo" names no file/u);
    const wrong = errors(spec([image], { logo: { type: 'application/pdf', data: PDF } }));
    expect(wrong.some((entry) => /image/u.test(entry.message))).toBe(true);
  });

  it('refuses unsupported types, forged content and bad encodings', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
    const cases: [Record<string, JsonValue>, RegExp][] = [
      [{ type: 'image/svg+xml', data: svg }, /cannot be embedded/u],
      [{ type: 'image/png', data: PDF }, /not image\/png/u],
      [{ type: 'image/png', data: 'data:image/png;base64,AAAA' }, /standard base64/u],
      [{ type: 'image/jpg', data: PNG }, /write the type as "image\/jpeg"/u],
      [{ type: 'image/png', data: PNG, name: '../x.png' }, /without a path/u],
    ];
    for (const [entry, message] of cases) {
      const { assets, diagnostics } = parseEmbeddedAssets({ logo: entry });
      expect(assets.size, JSON.stringify(entry)).toBe(0);
      expect(diagnostics.map((item) => item.message).join(' ')).toMatch(message);
    }
  });

  it('enforces the size and count limits with clear errors', () => {
    const png = Buffer.from(PNG, 'base64');
    expect(
      checkEmbeddable('image/png', png, EMBEDDED_ASSET_LIMITS.perAssetBytes + 1, {
        count: 0,
        bytes: 0,
      }),
    ).toMatchObject({ code: 'too-large' });
    expect(
      checkEmbeddable('image/png', png, 10, {
        count: EMBEDDED_ASSET_LIMITS.maxAssets,
        bytes: 0,
      }),
    ).toMatchObject({ code: 'too-many' });
    expect(
      checkEmbeddable('image/png', png, 10, {
        count: 1,
        bytes: EMBEDDED_ASSET_LIMITS.perSpecBytes,
      }),
    ).toMatchObject({ code: 'total-too-large' });
    const big = Buffer.concat([png, Buffer.alloc(EMBEDDED_ASSET_LIMITS.perAssetBytes)]).toString(
      'base64',
    );
    const { diagnostics } = parseEmbeddedAssets({ logo: { type: 'image/png', data: big } });
    expect(diagnostics[0]).toMatchObject({ code: 'SPEC_BOUNDS_ERROR', path: '$.assets.logo.data' });
    expect(diagnostics[0]?.message).toMatch(/limit for one embedded file is 8\.0 MB/u);
  });

  it('does not count embedded files against the serialized spec limit', () => {
    const many = Buffer.concat([
      Buffer.from(PNG, 'base64'),
      Buffer.alloc(2 * 1024 * 1024),
    ]).toString('base64');
    const input = spec([image], { logo: { type: 'image/png', data: many } });
    expect(errors(input)).toEqual([]);
  });

  it('warns about a file no block uses, and prunes it', () => {
    const input = spec([{ type: 'text', text: 'No image' }], {
      logo: { type: 'image/png', data: PNG },
    });
    expect(warnings(input).some((entry) => /"logo" is not used/u.test(entry.message))).toBe(true);
    expect((pruneAssets(input) as Record<string, JsonValue>).assets).toBeUndefined();
  });

  it('keeps ordinary pages unchanged when no asset is used', () => {
    const plain = spec([{ type: 'image', src: 'logo.png', alt: 'Logo' }]);
    expect(compile(plain).html).toBe(compile(structuredClone(plain)).html);
    expect(compile(plain).html).not.toContain('data:image/png');
  });
});

describe('embedded asset content hash', () => {
  const digest = (base64: string) =>
    createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');

  it('matches node:crypto SHA-256 at block boundaries', () => {
    for (const size of [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 1000, 70_000]) {
      const bytes = new Uint8Array(size).map((_, index) => (index * 31 + size) & 0xff);
      expect(sha256Bytes(bytes), `size ${size}`).toBe(
        createHash('sha256').update(bytes).digest('hex'),
      );
    }
  });

  it('accepts a matching sha256 and exposes it on the parsed asset', () => {
    const { assets, diagnostics } = parseEmbeddedAssets({
      logo: { type: 'image/png', data: PNG, sha256: digest(PNG) },
    });
    expect(diagnostics).toEqual([]);
    expect(assets.get('logo')?.sha256).toBe(digest(PNG));
    expect(
      errors(spec([image], { logo: { type: 'image/png', data: PNG, sha256: digest(PNG) } })),
    ).toEqual([]);
  });

  it('refuses a malformed or mismatched sha256 at its path', () => {
    const malformed = errors(
      spec([image], { logo: { type: 'image/png', data: PNG, sha256: 'ABC' } }),
    );
    expect(malformed.map((entry) => entry.path)).toContain('$.assets.logo.sha256');
    const wrong = errors(
      spec([image], { logo: { type: 'image/png', data: PNG, sha256: digest(PDF) } }),
    );
    expect(wrong.find((entry) => entry.path === '$.assets.logo.sha256')?.message).toMatch(
      /does not match/u,
    );
  });

  it('gives the same file the same id and digest whatever its name', () => {
    const bytes = Buffer.from(PNG, 'base64');
    const sha = assetDigest(new Uint8Array(bytes));
    expect(sha).toBe(digest(PNG));
    expect(contentAssetId('image', sha)).toBe(`image-${sha.slice(0, 16)}`);
  });
});
