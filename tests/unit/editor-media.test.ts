import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
// @ts-expect-error The editor runtime is plain JavaScript bundled into the page.
import { admitAsset, assetEntry, readAsset } from '../../src/editor/runtime/media.js';
import { EMBEDDED_ASSET_LIMITS } from '../../src/spec/embedded-assets.js';

const MIB = 1024 * 1024;
const PNG_HEAD = Buffer.from('89504e470d0a1a0a', 'hex');

/** A File stand-in that records every read. */
function fakeFile(name: string, type: string, bytes: Uint8Array) {
  const reads: string[] = [];
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
  return {
    reads,
    file: {
      name,
      type,
      size: bytes.length,
      slice: (start: number, end: number) => {
        reads.push(`slice:${start}-${end}`);
        return blob.slice(start, end);
      },
      arrayBuffer: () => {
        reads.push('all');
        return blob.arrayBuffer();
      },
    },
  };
}

function png(size: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG_HEAD);
  bytes[size - 1] = seed;
  return bytes;
}

const none = { count: 0, bytes: 0 };

describe('editor media', () => {
  it('refuses a file over the 8 MiB per-file limit before reading any of it', async () => {
    const { file, reads } = fakeFile('big.png', 'image/png', png(8 * MIB + 1, 1));
    const result = await readAsset(file, ['image'], none);
    expect(result.problem).toEqual({
      code: 'too-large',
      bytes: 8 * MIB + 1,
      limit: EMBEDDED_ASSET_LIMITS.perAssetBytes,
    });
    expect(reads).toEqual([]);
  });

  it('reads a file at the limit and records its SHA-256 and a content id', async () => {
    const bytes = png(1024, 7);
    const { file } = fakeFile('a.png', 'image/png', bytes);
    const { asset } = await readAsset(file, ['image'], none);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    expect(asset).toMatchObject({ id: `image-${sha256.slice(0, 16)}`, sha256, bytes: 1024 });
    expect(assetEntry(asset)).toEqual({
      type: 'image/png',
      data: Buffer.from(bytes).toString('base64'),
      name: 'a.png',
      sha256,
    });
  });

  it('holds the 24 MiB cap when two picks are read against the same state', async () => {
    // 2 files of 8 MiB are already embedded; two 7 MiB files are picked
    // before either reaches the document. Each passes the early check alone.
    const assets: Record<string, { type: string; data: string }> = {};
    for (const seed of [1, 2]) {
      const { file } = fakeFile(`s${seed}.png`, 'image/png', png(8 * MIB, seed));
      const { asset } = await readAsset(file, ['image'], none);
      assets[asset.id] = assetEntry(asset);
    }
    const stale = { count: 2, bytes: 16 * MIB };
    const [first, second] = await Promise.all(
      [3, 4].map((seed) =>
        readAsset(fakeFile(`p${seed}.png`, 'image/png', png(7 * MIB, seed)).file, ['image'], stale),
      ),
    );
    expect(first.problem).toBeUndefined();
    expect(second.problem).toBeUndefined();
    // Admission runs against the live state, one after the other.
    expect(admitAsset(first.asset, assets)).toBeUndefined();
    assets[first.asset.id] = assetEntry(first.asset);
    expect(admitAsset(second.asset, assets)).toMatchObject({
      code: 'total-too-large',
      limit: EMBEDDED_ASSET_LIMITS.perSpecBytes,
    });
    // The same file again adds nothing and is admitted.
    expect(admitAsset(first.asset, assets)).toBeUndefined();
  });

  it('holds the 32-file cap against the live state', () => {
    const assets: Record<string, { type: string; data: string }> = {};
    for (let index = 0; index < EMBEDDED_ASSET_LIMITS.maxAssets; index += 1) {
      assets[`a-${index}`] = { type: 'image/png', data: 'AAAA' };
    }
    expect(admitAsset({ id: 'new', bytes: 3 }, assets)).toEqual({
      code: 'too-many',
      limit: EMBEDDED_ASSET_LIMITS.maxAssets,
    });
  });
});
