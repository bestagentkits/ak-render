import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createLocalAssetCheck } from '../../src/assets/local-asset-check.js';
import { run } from '../../src/cli.js';
import { compile } from '../../src/render/render.js';
import { isLocalAssetReference } from '../../src/spec/local-asset-references.js';
import { validate } from '../../src/spec/validate.js';

const workspace = mkdtempSync(join(tmpdir(), 'ak-render-local-assets-'));
mkdirSync(join(workspace, 'assets', 'folder'), { recursive: true });
writeFileSync(
  join(workspace, 'assets', 'present.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg"/>',
);
writeFileSync(
  join(workspace, 'assets', 'with space.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg"/>',
);

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

/** A page whose first block is an image at `src`, followed by a video with a poster. */
function spec(src: string, poster = 'assets/present.svg'): string {
  return `version: 1
meta:
  title: Local assets
blocks:
  - type: image
    src: ${JSON.stringify(src)}
    alt: Cover
  - type: video
    title: Walkthrough
    src: assets/present.svg
    poster: ${JSON.stringify(poster)}
`;
}

const check = createLocalAssetCheck(workspace);

function missing<T extends { message: string }>(warnings: readonly T[]): T[] {
  return warnings.filter((warning) => warning.message.includes('does not exist relative'));
}

describe('missing local asset warning', () => {
  it('reports a missing local image at its JSON path with a fix', () => {
    const result = compile(spec('assets/gone.svg'), { localAssetCheck: check });
    const [warning, ...rest] = missing(result.warnings);
    expect(rest).toEqual([]);
    expect(warning).toMatchObject({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: '$.blocks[0].src',
      details: { reference: 'assets/gone.svg' },
    });
    expect(warning?.message).toContain('"assets/gone.svg"');
    expect(warning?.details?.fix).toMatch(/relative to the spec/u);
    expect(warning?.nodeId).toBeTypeOf('string');
  });

  it('reports a missing media poster at its own path', () => {
    const result = compile(spec('assets/present.svg', 'assets/no-poster.webp'), {
      localAssetCheck: check,
    });
    expect(missing(result.warnings).map((warning) => warning.path)).toEqual(['$.blocks[1].poster']);
  });

  it('stays silent when every local file exists', () => {
    const result = compile(spec('assets/present.svg'), { localAssetCheck: check });
    expect(missing(result.warnings)).toEqual([]);
  });

  it('never changes the compiled bytes', () => {
    const text = spec('assets/gone.svg');
    expect(compile(text, { localAssetCheck: check }).html).toBe(compile(text).html);
  });

  it('checks nothing without a check, as the hosted renderer compiles', () => {
    expect(missing(compile(spec('assets/gone.svg')).warnings)).toEqual([]);
  });

  it('leaves data URIs, fragments and remote URLs alone', () => {
    for (const reference of ['data:image/svg+xml,%3Csvg%2F%3E', '#cover', '//cdn.example/x.png']) {
      expect(isLocalAssetReference(reference), reference).toBe(false);
    }
    expect(isLocalAssetReference('https://example.com/x.png')).toBe(false);
    expect(isLocalAssetReference('assets/x.png')).toBe(true);
    const result = compile(spec('https://example.com/x.png'), { localAssetCheck: check });
    expect(missing(result.warnings)).toEqual([]);
  });

  it('is reported by validate, which still passes', () => {
    const result = validate(spec('assets/gone.svg'), { localAssetCheck: check });
    expect(result.ok).toBe(true);
    expect(missing(result.diagnostics).map((warning) => warning.path)).toEqual(['$.blocks[0].src']);
    expect(missing(validate(spec('assets/gone.svg')).diagnostics)).toEqual([]);
  });
});

describe('createLocalAssetCheck', () => {
  it('resolves against the spec directory, ignoring a query or fragment', () => {
    expect(check('assets/present.svg')).toBe(true);
    expect(check('./assets/present.svg?v=2#top')).toBe(true);
    expect(check('assets/with%20space.svg')).toBe(true);
    expect(check('assets/gone.svg')).toBe(false);
  });

  it('does not count a directory as a file', () => {
    expect(check('assets/folder')).toBe(false);
  });
});

describe('the CLI', () => {
  function capture() {
    let stdout = '';
    let stderr = '';
    return {
      io: {
        stdout: (text: string) => {
          stdout += text;
        },
        stderr: (text: string) => {
          stderr += text;
        },
      },
      out: () => stdout,
      err: () => stderr,
    };
  }

  const file = join(workspace, 'page.yaml');
  writeFileSync(file, spec('assets/gone.svg'));

  it('warns on compile with the path, against the spec directory', async () => {
    const { io, err } = capture();
    expect(await run(['compile', file, '--out', join(workspace, 'page.html')], io)).toBe(0);
    expect(err()).toContain('warning: $.blocks[0].src: local src "assets/gone.svg" does not exist');
  });

  it('lists the warning in validate --json', async () => {
    const { io, out } = capture();
    expect(await run(['validate', file, '--json'], io)).toBe(0);
    const result = JSON.parse(out()) as { diagnostics: { path: string; message: string }[] };
    expect(missing(result.diagnostics).map((warning) => warning.path)).toEqual(['$.blocks[0].src']);
  });
});

describe('the fixture corpus', () => {
  const pagesDir = fileURLToPath(new URL('../../fixtures/pages', import.meta.url));
  const pagesCheck = createLocalAssetCheck(pagesDir);
  const pages = readdirSync(pagesDir).filter((name) => /\.(ya?ml|json)$/u.test(name));

  it.each(pages)('%s references only local assets that exist beside it', (name) => {
    const result = validate(readFileSync(join(pagesDir, name), 'utf8'), {
      localAssetCheck: pagesCheck,
    });
    expect(missing(result.diagnostics)).toEqual([]);
  });
});
