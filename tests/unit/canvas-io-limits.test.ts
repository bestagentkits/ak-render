import { createHash } from 'node:crypto';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CANVAS_IO_LIMITS } from '../../src/canvas/io/limits.js';
import { readDesignPackage, writeDesignPackage } from '../../src/canvas/io/package.js';
import { designFromText, designToText } from '../../src/canvas/io/text-format.js';
import {
  type Asset,
  type DesignDocument,
  designHash,
  parseDesign,
  serializeDesign,
  validateDesign,
} from '../../src/design/index.js';
import { DESIGN_LIMITS } from '../../src/design/limits.js';
import { scanJson } from '../../src/design/parse.js';
import { rawZip } from './canvas-io-zip-support.js';
import { card } from './design-fixture.js';

const encode = new TextEncoder();
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const head = 'format: akdesign\nversion: 1\nid: d\nchildren: []\n';
const flood = (unit: string, bytes: number) => unit.repeat(Math.floor(bytes / unit.length));
const first = (result: { ok: boolean; diagnostics: { code: string; message: string }[] }) => {
  if (result.ok) throw new Error('accepted');
  return `${result.diagnostics[0]?.code} ${result.diagnostics[0]?.message}`;
};
const took = (work: () => void) => {
  const started = performance.now();
  work();
  return performance.now() - started;
};
// The most a YAML source may hold; a longer one is refused by its length alone.
const heap = () => process.memoryUsage().heapUsed;
const big = DESIGN_LIMITS.sourceLength - 1024;

describe('cost of hostile text', () => {
  it.each(['"" ', '] ', '} ', ', ', '*a ', '&a ', '!a ', '? ', ': ', '- ', '"a": ', 'a\n'])(
    'refuses a flood of %j at the size limit quickly',
    (unit) => {
      const source = head + flood(unit, big);
      const time = took(() =>
        expect(first(designFromText(source, 'yaml'))).toMatch(/^DESIGN_(PARSE|BOUNDS) /),
      );
      expect(time).toBeLessThan(30_000);
    },
    60_000,
  );

  // The composer records these without reporting them.
  // Each floods as far as the token limit lets it: a closer is one token.
  const tokens = CANVAS_IO_LIMITS.yamlTokens - 100;
  it.each([
    ['"]" tokens', ']', tokens],
    ['"}" tokens', '}', tokens],
    ['end markers with no document', '...\n', tokens / 4],
  ])(
    'stops at the first of a token limit of %s',
    (_, unit, count) => {
      const source = `a: 1\n${unit.repeat(count)}`;
      const started = heap();
      const time = took(() =>
        expect(first(designFromText(source, 'yaml'))).toMatch(/^DESIGN_PARSE /),
      );
      // Read to the end instead, the "]" and "}" floods took over 14 s.
      expect(time).toBeLessThan(4_000);
      expect(heap() - started).toBeLessThan(200 * 1024 * 1024);
    },
    60_000,
  );

  it('refuses closers followed by as many openers at the first closer', () => {
    const half = CANVAS_IO_LIMITS.yamlTokens / 2 - 10;
    const source = `a: 1\n${']'.repeat(half)}${'['.repeat(half)}`;
    const time = took(() =>
      expect(first(designFromText(source, 'yaml'))).toContain('DESIGN_PARSE'),
    );
    // Without the refusal at the first closer this took 16 s.
    expect(time).toBeLessThan(8_000);
  }, 60_000);

  it('refuses more flow collections than the limit', () => {
    const source = `${head}x: [${'{},'.repeat(CANVAS_IO_LIMITS.yamlFlows)}]\n`;
    const time = took(() =>
      expect(first(designFromText(source, 'yaml'))).toContain('too many [ and {'),
    );
    // The message is the proof; unbounded, this took 6 s to refuse.
    expect(time).toBeLessThan(15_000);
  }, 60_000);

  it('does not send a file with too many [ and { back to the same refusal', () => {
    const source = `${head}x: [${'{},'.repeat(CANVAS_IO_LIMITS.yamlFlows)}]\n`;
    const said = first(designFromText(source, 'yaml'));
    expect(said).not.toContain('export');
    expect(said).toContain('to be read as YAML; give the design as JSON');
    expect(said).not.toContain('indented');
    // Following it: the same value as JSON is not held to this bound.
    const json = JSON.stringify({ x: Array(CANVAS_IO_LIMITS.yamlFlows).fill({}) });
    expect(designFromText(json, 'json').diagnostics.map((d) => d.code)).not.toContain(
      'DESIGN_BOUNDS',
    );
  }, 60_000);

  it.each(['yaml', 'json'] as const)(
    'says how to go on from a %s design that is nested too deeply',
    (format) => {
      const value = JSON.parse(serializeDesign(card())) as Record<string, unknown>;
      const deep = JSON.stringify({ ...value, x: 0 }).replace(
        '"x":0',
        `"x":${'['.repeat(40)}${']'.repeat(40)}`,
      );
      const said = first(designFromText(deep, format));
      // Splitting does not help: no design nests that far, however large.
      expect(said).toBe(
        'DESIGN_BOUNDS the file is nested too deeply; no design nests that far, so take out the deeply nested value',
      );
      // Following it.
      expect(designFromText(JSON.stringify(value), format).ok).toBe(true);
    },
  );

  it.each([
    ['literal', '|'],
    ['folded', '>'],
  ])(
    'counts the lines inside a %s block scalar',
    (_, style) => {
      const source = `${head}x: ${style}\n${'\n'.repeat(CANVAS_IO_LIMITS.yamlTokens)}  y\n`;
      const started = heap();
      const time = took(() =>
        expect(first(designFromText(source, 'yaml'))).toMatch(/^DESIGN_BOUNDS .*JSON/),
      );
      // The message is the proof that the lines were counted.
      expect(time).toBeLessThan(10_000);
      expect(heap() - started).toBeLessThan(200 * 1024 * 1024);
    },
    60_000,
  );

  it('refuses a stray closer inside a flow list', () => {
    expect(first(designFromText(`${head}x: [1]]\n`, 'yaml'))).toContain('DESIGN_PARSE');
  });

  it('refuses JSON holding millions of values before parsing it', () => {
    const source = `[${flood('{},', 45 * 1024 * 1024)}{}]`;
    const time = took(() => expect(first(parseDesign(source))).toContain('too many values'));
    // Parsed instead of counted first, this took 20 s.
    expect(time).toBeLessThan(15_000);
  }, 60_000);

  it('does not count commas and brackets inside strings as values', () => {
    const name = '[,{'.repeat(DESIGN_LIMITS.values);
    const source = JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'd',
      children: [],
      nodes: {},
      name,
    });
    expect(parseDesign(source).diagnostics.map((d) => d.message)).not.toContain(
      'the file holds too many values',
    );
  });
});

const outcome = (result: ReturnType<typeof writeDesignPackage>) =>
  result.ok ? 'written' : `${result.diagnostics[0]?.code} ${result.diagnostics[0]?.message}`;

describe('cost of a whole package', () => {
  const design = (values: number) =>
    encode.encode(
      `{"format":"akdesign","version":1,"id":"d","children":[],"nodes":{},"x":[${'{},'.repeat(values / 2)}{}]}`,
    );

  it('bounds the values of all designs together before parsing any', () => {
    const size = CANVAS_IO_LIMITS.packageDesignValues - 100;
    const each = design(size);
    const count = Math.ceil(CANVAS_IO_LIMITS.packageValues / size) + 1;
    const names = Array.from(
      { length: count },
      (_, i) => `history/${String(i + 1).padStart(4, '0')}.akdesign`,
    );
    const listed = (path: string) => ({ path, sha256: sha(each), size: each.length, embedded: [] });
    const manifest = {
      format: 'akdesign-package',
      version: 1,
      design: listed('design.akdesign'),
      assets: [],
      history: names.map(listed),
    };
    const bytes = rawZip([
      { name: 'manifest.json', bytes: encode.encode(JSON.stringify(manifest)) },
      { name: 'design.akdesign', bytes: each, deflate: true },
      ...names.map((name) => ({ name, bytes: each, deflate: true })),
    ]);
    const time = took(() =>
      expect(first(readDesignPackage(bytes))).toMatch(
        /hold too many values; export the design again without --include-history/,
      ),
    );
    expect(time).toBeLessThan(10_000);
  }, 60_000);

  const parsed = (values: number) => {
    const result = parseDesign(new TextDecoder().decode(design(values)));
    if (!result.ok) throw new Error('not a design');
    return result.document;
  };
  const kept = (document: DesignDocument, count = 1) =>
    Array.from({ length: count }, (_, n) => ({
      revision: {
        id: `r${n}`,
        documentId: document.id,
        parent: null,
        hash: designHash(document),
        actor: { kind: 'agent' as const },
        at: 'now',
      },
      load: () => document,
    }));
  const withHistory = (document: DesignDocument, count = 1) =>
    writeDesignPackage(document, { includeHistory: true, history: kept(document, count) });

  it('takes many versions, whose values add up past what one design may hold', () => {
    const made = withHistory(parsed(150_000), 30);
    expect(outcome(made)).toBe('written');
    const read = readDesignPackage(made.ok ? made.bytes : new Uint8Array());
    expect(read.ok && read.history.length).toBe(30);
  }, 60_000);

  it('bounds one design, the same with or without earlier versions', () => {
    const { packageDesignValues } = CANVAS_IO_LIMITS;
    expect(outcome(withHistory(parsed(packageDesignValues - 100)))).toBe('written');
    const over = parsed(packageDesignValues + 100);
    expect(outcome(writeDesignPackage(over))).toMatch(
      /^PACKAGE_BOUNDS .*export the design as JSON/,
    );
    // Leaving the versions out would not help this one.
    expect(outcome(withHistory(over))).toMatch(/^PACKAGE_BOUNDS .*export the design as JSON/);
  }, 60_000);

  it('says how to get past the number of versions', () => {
    expect(outcome(withHistory(parsed(2), CANVAS_IO_LIMITS.historyRevisions + 1))).toMatch(
      /without --include-history/,
    );
  });

  it('refuses to write a version that would not be read back', () => {
    const document = parsed(2);
    const broken = { ...document, children: ['ghost'] };
    const made = writeDesignPackage(document, { includeHistory: true, history: kept(broken) });
    expect(outcome(made)).toMatch(/^DESIGN_.* \$\..*ghost/);
  });
});

describe('the value bound outside a package', () => {
  const flood = (entries: number) => ({
    format: 'akdesign',
    version: 1,
    id: 'd',
    children: [],
    nodes: {},
    x: Array.from({ length: entries }, (_, i) => ({ [`k${i}`]: 0 })),
  });

  it('is applied by validation exactly where parsing applies it', () => {
    // Each entry is two values; the rest of the document is counted by the scanner.
    const rest = scanJson(JSON.stringify(flood(1))).values - 2;
    const most = Math.floor((DESIGN_LIMITS.values - rest) / 2);
    for (const entries of [most, most + 1]) {
      const document = flood(entries);
      const parses = parseDesign(JSON.stringify(document)).ok;
      expect(parses).toBe(entries === most);
      expect(validateDesign(document).every((d) => d.severity !== 'error')).toBe(parses);
    }
  }, 60_000);

  it('refuses YAML for too many values before building any', () => {
    const document = flood(CANVAS_IO_LIMITS.yamlTokens / 4 + 1_000) as unknown as DesignDocument;
    const time = took(() =>
      expect(outcome(designToText(document, 'yaml') as never)).toMatch(/export it as JSON/),
    );
    // Written out and not refused, this took 32 s.
    expect(time).toBeLessThan(20_000);
  }, 60_000);
});

describe('what earlier versions leave behind', () => {
  const noted = (version: number) => {
    const base = card();
    const [id, asset] = Object.entries(base.assets ?? {})[0] as [string, Asset];
    const note = Array.from({ length: 20_000 }, (_, i) => ({ [`${version}-${i}`]: 0 }));
    return { ...base, name: `v${version}`, assets: { ...base.assets, [id]: { ...asset, note } } };
  };
  const history = Array.from({ length: 10 }, (_, n) => {
    const document = noted(n) as DesignDocument;
    return {
      revision: {
        id: `r${n}`,
        documentId: document.id,
        parent: null,
        hash: designHash(document),
        actor: { kind: 'agent' as const },
        at: 'now',
      },
      load: () => document,
    };
  });
  const read = () => {
    const made = writeDesignPackage(card(), { includeHistory: true, history });
    const result = readDesignPackage(made.ok ? made.bytes : new Uint8Array());
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return result;
  };

  it('builds the assets of a version anew on each load', () => {
    const version = read().history[0];
    const asset = () => Object.values(version?.load().assets ?? {})[0];
    expect(asset()).toEqual(asset());
    expect(asset()).not.toBe(asset());
  }, 60_000);

  it('holds nothing of the unknown fields of their assets', () => {
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc') as () => void;
    const used = () => {
      collect();
      return process.memoryUsage().heapUsed;
    };
    const before = used();
    const result = read();
    // Ten versions with such a field parsed are well over 50 MiB.
    expect(used() - before).toBeLessThan(20 * 1024 * 1024);
    expect(result.history).toHaveLength(10);
  }, 60_000);
});

describe('the bytes of a history', () => {
  it('stop the writer before it loads the versions that cannot fit', () => {
    const big = parseDesign(
      JSON.stringify({
        format: 'akdesign',
        version: 1,
        id: 'd',
        children: [],
        nodes: {},
        x: Array.from({ length: 200 }, () => 'a'.repeat(100_000)),
      }),
    );
    if (!big.ok) throw new Error('not a design');
    let loads = 0;
    const history = Array.from({ length: 40 }, (_, n) => ({
      revision: {
        id: `r${n}`,
        documentId: 'd',
        parent: null,
        hash: designHash(big.document),
        actor: { kind: 'agent' as const },
        at: 'now',
      },
      load: () => {
        loads += 1;
        return big.document;
      },
    }));
    const made = writeDesignPackage(big.document, { includeHistory: true, history });
    expect(outcome(made)).toMatch(/larger than the limit; .*without --include-history/);
    const each = serializeDesign(big.document).length;
    expect(loads).toBe(Math.floor(CANVAS_IO_LIMITS.packageTotalBytes / each));
  }, 60_000);
});

describe('double-quoted text in YAML', () => {
  const head = 'format: akdesign\nversion: 1\nid: d\nchildren: []\nnodes: {}\n';
  const quoted = (characters: number) => `${head}x: "${'a'.repeat(characters - 2)}"\n`;
  const most = CANVAS_IO_LIMITS.yamlQuoted;

  it('is read up to the limit and refused past it, over all scalars together', () => {
    expect(designFromText(quoted(most), 'yaml').ok).toBe(true);
    const refusal = /^DESIGN_BOUNDS .*double-quoted.*JSON/;
    expect(first(designFromText(quoted(most + 1), 'yaml'))).toMatch(refusal);
    const half = `"${'a'.repeat(most / 2)}"`;
    expect(first(designFromText(`${head}x: [${half}, ${half}]\n`, 'yaml'))).toMatch(refusal);
  }, 60_000);

  it('does not count what is not double-quoted', () => {
    const long = 'a'.repeat(most + 1);
    for (const x of [long, `'${long}'`, `|\n  ${long}`])
      expect(designFromText(`${head}x: ${x}\n`, 'yaml').ok).toBe(true);
  }, 60_000);

  it('leaves room for the YAML written here: long text layers and asset bytes', () => {
    const base = card() as DesignDocument & { x?: unknown };
    const document = {
      ...base,
      x: Array.from({ length: 40 }, (_, i) => `# ${i}: "quoted"\n${'word '.repeat(20_000)}`),
      y: Buffer.alloc(9 * 1024 * 1024, 7).toString('base64'),
    } as DesignDocument;
    const made = designToText(document, 'yaml');
    if (!made.ok) throw new Error(JSON.stringify(made.diagnostics));
    const back = designFromText(made.text, 'yaml');
    expect(back.ok && serializeDesign(back.document)).toBe(serializeDesign(document));
  }, 60_000);
});

describe('a file too large to read', () => {
  it('is refused with a way out that does not need it read', () => {
    const over = 'a'.repeat(DESIGN_LIMITS.sourceLength + 1);
    expect(first(designFromText(over, 'yaml'))).toMatch(
      /^DESIGN_BOUNDS .*make the design smaller or split it/,
    );
  });
});

describe('the way out named for a design that is too large', () => {
  const text = (strings: number, length: number) =>
    Array.from({ length: strings }, () => '\u6f22'.repeat(length));
  const empty = { format: 'akdesign', version: 1, id: 'd', children: [], nodes: {} };
  const design = (more: object) => {
    const result = parseDesign(JSON.stringify({ ...empty, ...more }));
    if (!result.ok) throw new Error('not a design');
    return result.document;
  };
  const message = (result: { ok: boolean; diagnostics?: { message: string }[] }) =>
    result.ok ? 'accepted' : (result.diagnostics?.[0]?.message ?? '');
  const version = (document: DesignDocument) => ({
    revision: {
      id: 'r1',
      documentId: document.id,
      parent: null,
      hash: designHash(document),
      actor: { kind: 'agent' as const },
      at: 'now',
    },
    load: () => document,
  });

  it('is leaving history out when only an earlier version is too large', () => {
    const big = design({ x: text(230, 100_000) });
    const made = writeDesignPackage(design({}), { includeHistory: true, history: [version(big)] });
    expect(message(made)).toBe(
      'the design is too large to package; export the design again without --include-history',
    );
    expect(writeDesignPackage(design({})).ok).toBe(true);
    expect(message(writeDesignPackage(big))).toMatch(/make the design smaller or split it/);
  }, 60_000);

  it('is a package when asset bytes are what make JSON or YAML too large', () => {
    const picture = (fill: number) => {
      const bytes = Buffer.alloc(15_400_000, fill);
      bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      return {
        mime: 'image/png',
        sha256: sha(bytes),
        size: bytes.length,
        data: bytes.toString('base64'),
      };
    };
    const heavy = design({ x: text(90, 100_000), assets: { a: picture(1), b: picture(2) } });
    for (const format of ['json', 'yaml'] as const)
      expect(message(designToText(heavy, format))).toMatch(/; export it as a package$/);
    expect(writeDesignPackage(heavy).ok).toBe(true);
  }, 120_000);

  it('is a smaller design when no format holds it', () => {
    const big = design({ x: text(230, 100_000) });
    for (const format of ['json', 'yaml'] as const)
      expect(message(designToText(big, format))).toMatch(/make the design smaller or split it/);
  }, 60_000);

  it('follows whose values are too many', () => {
    const flood = { ...design({}), x: Array.from({ length: 1_000_001 }, () => ({ k: 0 })) };
    const many = flood as unknown as DesignDocument;
    expect(message(writeDesignPackage(many))).toMatch(/; make the design smaller or split it/);
    const made = writeDesignPackage(design({}), { includeHistory: true, history: [version(many)] });
    expect(message(made)).toMatch(/; export the design again without --include-history$/);
  }, 60_000);

  it('is leaving history out when an earlier version is too large with its assets', () => {
    const bytes = Buffer.alloc(16_000_000);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const asset = { mime: 'image/png', sha256: sha(bytes), size: bytes.length };
    const current = encode.encode(JSON.stringify(empty));
    const earlier = encode.encode(
      JSON.stringify({
        ...empty,
        x: Array.from({ length: 300 }, () => 'a'.repeat(100_000)),
        assets: { a: asset },
      }),
    );
    const listed = (path: string, data: Uint8Array) => ({
      path,
      sha256: sha(data),
      size: data.length,
    });
    const picture = `assets/${asset.sha256}.png`;
    const manifest = {
      format: 'akdesign-package',
      version: 1,
      design: { ...listed('design.akdesign', current), embedded: [] },
      assets: [listed(picture, bytes)],
      history: [{ ...listed('history/0001.akdesign', earlier), embedded: ['a'] }],
    };
    const zip = rawZip([
      { name: 'manifest.json', bytes: encode.encode(JSON.stringify(manifest)) },
      { name: 'design.akdesign', bytes: current },
      { name: 'history/0001.akdesign', bytes: earlier },
      { name: picture, bytes },
    ]);
    expect(message(readDesignPackage(zip))).toBe(
      'the design with its assets is too large; export the design again without --include-history',
    );
  }, 60_000);
});
