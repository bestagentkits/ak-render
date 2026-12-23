import { describe, expect, it } from 'vitest';
import { importSvg, importSvgCommands } from '../../src/canvas/image/index.js';
import {
  applyCommands,
  DESIGN_LIMITS,
  type DesignDocument,
  validateDesign,
} from '../../src/design/index.js';

const empty = (): DesignDocument => ({
  format: 'akdesign',
  version: 1,
  id: 'd',
  children: [],
  nodes: {},
});
const svg = (body: string, attributes = 'width="100" height="100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;
const timed = (source: string) => {
  const started = performance.now();
  const result = importSvg(source);
  return { result, ms: performance.now() - started };
};
const code = (result: ReturnType<typeof importSvg>) => (result.ok ? 'ok' : result.code);

/** An import that says ok must be one the design accepts. */
function commits(source: string): 'ok' | string {
  const result = importSvgCommands(empty(), source, { x: 0, y: 0 });
  if (!result.ok) return result.code;
  const next = applyCommands(empty(), result.commands);
  if (!next.ok) throw new Error(next.message);
  expect(validateDesign(next.document).filter((d) => d.severity === 'error')).toEqual([]);
  return 'ok';
}

describe('hostile attribute values', () => {
  const big = 1 << 20;
  const values = {
    digits: `${'1'.repeat(big)}x`,
    spaces: `1${' '.repeat(big)}x`,
    url: `url(#a)${' '.repeat(big)}a&#10;b`,
    open: `url(${' '.repeat(big)}`,
  };
  it.each(
    ['width', 'fill', 'stroke-width', 'opacity', 'transform', 'viewBox'].flatMap((name) =>
      Object.keys(values).map((kind) => [name, kind] as const),
    ),
  )('reads %s of 1 MB of %s quickly', (name, kind) => {
    const value = values[kind as keyof typeof values];
    const { ms } = timed(svg(`<rect height="10" stroke="red" ${name}="${value}"/>`));
    // Scanned by the earlier expressions, these 30 values took over 90 s.
    expect(ms).toBeLessThan(10_000);
  });
});

describe('work that <use> multiplies', () => {
  const uses = (n: number) => '<use href="#a"/>'.repeat(n);
  const big = 1 << 20;

  it('counts subpaths that draw nothing', () => {
    const d = `M0 0${'Z'.repeat(big)}`;
    const { result, ms } = timed(svg(`<defs><path id="a" d="${d}"/></defs>${uses(4_000)}`));
    expect(code(result)).toBe('SVG_LIMIT');
    // Uncounted, this ran for more than 90 s.
    expect(ms).toBeLessThan(20_000);
  });

  it('counts every visit of a long style', () => {
    const style = 'fill:red;'.repeat(45_000);
    const { result, ms } = timed(
      svg(`<defs><rect id="a" width="1" height="1" style="${style}"/></defs>${uses(4_000)}`),
    );
    expect(code(result)).toBe('SVG_LIMIT');
    // Uncounted, this took 77 s and was accepted.
    expect(ms).toBeLessThan(20_000);
  });

  it('decodes a reused picture once', () => {
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpUrwAAAABJRU5ErkJggg==';
    const href = `data:image/png;base64,${png}${' '.repeat(3 * big)}`;
    const { ms } = timed(
      svg(`<defs><image id="a" width="1" height="1" href="${href}"/></defs>${uses(4_000)}`),
    );
    // Decoded at every use, this took 5.6 s.
    expect(ms).toBeLessThan(3000);
  });

  it('walks what hangs under a shape once', () => {
    // As much as the file may hold, under a shape that is drawn over and over.
    const inside = '<desc/>'.repeat(3_900);
    const { result, ms } = timed(
      svg(
        `<defs><rect id="a" width="1" height="1">${inside}</rect><g id="b">${uses(50)}</g></defs>${'<use href="#b"/>'.repeat(400)}`,
      ),
    );
    expect(code(result)).toBe('SVG_LIMIT');
    // Walked again at every use, this took 2.5 s.
    expect(ms).toBeLessThan(1_000);
  });
});

describe('every accepted import commits', () => {
  const stops = (n: number) =>
    Array.from({ length: n }, (_, i) => `<stop offset="${i / n}" stop-color="red"/>`).join('');
  const rect = (extra: string) => `<rect width="10" height="10" ${extra}/>`;
  const nest = (): string => {
    let defs = '<g id="g0"><rect width="1" height="1"/></g>';
    for (let level = 1; level <= 7; level += 1) {
      const use = `<use href="#g${level - 1}"/>`;
      defs += `<g id="g${level}">${'<g>'.repeat(10)}${use}${'</g>'.repeat(10)}</g>`;
    }
    return `<defs>${defs}</defs><use href="#g7"/>`;
  };
  const cases: Record<string, string> = {
    'many stops': `<linearGradient id="g">${stops(33)}</linearGradient>${rect('fill="url(#g)"')}`,
    'many dashes': rect(`stroke="red" stroke-dasharray="${'1 '.repeat(18)}"`),
    'many points': `<polyline points="${'0,0 1,1 '.repeat(10_100)}"/>`,
    'far gradient': `<linearGradient id="g" gradientUnits="userSpaceOnUse" x2="2000000">${stops(2)}</linearGradient><rect width="1" height="1" fill="url(#g)"/>`,
    overflow: rect('transform="scale(1e308) scale(1e308)"'),
    'huge gradient transform': `<linearGradient id="g" gradientTransform="scale(1e308) scale(1e308)">${stops(2)}</linearGradient>${rect('fill="url(#g)"')}`,
    'wide stroke': rect('transform="scale(100000)" stroke="red" stroke-width="100"'),
    'deep tree': nest(),
    'far apart':
      '<rect x="-900000" width="10" height="10"/><rect x="900000" width="10" height="10"/>',
  };
  it.each(Object.keys(cases))('%s', (name) => {
    expect(['ok', 'SVG_LIMIT', 'SVG_INVALID']).toContain(commits(svg(cases[name] as string)));
  });

  it('refuses what would pass the limits of the design it goes into', () => {
    const nodes = Object.fromEntries(
      Array.from({ length: DESIGN_LIMITS.treeDepth }, (_, i) => [
        `g${i}`,
        {
          id: `g${i}`,
          type: 'group' as const,
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          children: i + 1 < DESIGN_LIMITS.treeDepth ? [`g${i + 1}`] : [],
        },
      ]),
    );
    const deep = { ...empty(), children: ['g0'], nodes } as unknown as DesignDocument;
    const source = svg(rect(''));
    const parent = `g${DESIGN_LIMITS.treeDepth - 1}`;
    const under = importSvgCommands(deep, source, { x: 0, y: 0, parent });
    expect(under).toMatchObject({ ok: false, code: 'SVG_LIMIT' });
  });

  it('says what it approximated', () => {
    for (const name of ['many stops', 'many dashes', 'far gradient', 'wide stroke']) {
      const result = importSvg(svg(cases[name] as string));
      expect(result.ok && result.report.length, name).toBeGreaterThan(0);
    }
  });

  it('holds for seeded random files', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)] as T;
    const number = () =>
      pick(['0', '1', '7.5', '-3', '100', '1e5', '-2e6', '3e8', '1e308', 'x', '', '50%']);
    const many = (n: number) => Array.from({ length: n }, number).join(' ');
    const attribute = (): string =>
      pick([
        () => `transform="scale(${number() || 1}) rotate(${number() || 1})"`,
        () => `transform="matrix(${many(6)})"`,
        () => `stroke="red" stroke-width="${number()}"`,
        () => `stroke="url(#g)" stroke-dasharray="${many(Math.floor(random() * 30))}"`,
        () => `fill="url(#g)"`,
        () => `opacity="${number()}"`,
        () => `id="${'n'.repeat(Math.floor(random() * 300))}"`,
      ])();
    const attributes = () => {
      const seen = new Map<string, string>();
      for (let i = 0; i < 4; i += 1)
        for (const part of attribute().match(/[\w-]+="[^"]*"/g) ?? [])
          seen.set(part.split('=')[0] as string, part);
      return [...seen.values()].join(' ');
    };
    const shape = (depth: number): string =>
      pick([
        () =>
          `<rect x="${number()}" y="${number()}" width="${number()}" height="${number()}" rx="${number()}" ${attributes()}/>`,
        () => `<circle cx="${number()}" r="${number()}" ${attributes()}/>`,
        () => `<path d="M${many(2)}C${many(6)}A${many(3)} 0 1 ${many(2)}z" ${attributes()}/>`,
        () => `<polygon points="${many(8)}" ${attributes()}/>`,
        () =>
          depth < 3
            ? `<g ${attributes()}>${shape(depth + 1)}${shape(depth + 1)}</g>`
            : `<line x2="${number()}" ${attributes()}/>`,
      ])();
    const gradient = () =>
      `<${pick(['linear', 'radial'])}Gradient id="g" ${pick(['', 'gradientUnits="userSpaceOnUse"'])} x1="${number()}" x2="${number()}" r="${number()}" cx="${number()}" ${pick(['', `gradientTransform="matrix(${many(6)})"`])}>${stops(Math.floor(random() * 60))}</${'x'}>`;
    let accepted = 0;
    for (let round = 0; round < 400; round += 1) {
      const g = gradient();
      const closing = g.startsWith('<linear') ? '</linearGradient>' : '</radialGradient>';
      const body = `${g.replace('</x>', closing)}${shape(0)}${shape(0)}<rect width="3" height="3"/>`;
      const size = pick([
        'width="100" height="100"',
        `viewBox="0 0 ${many(2)}"`,
        'width="1e6" height="1"',
      ]);
      if (commits(svg(body, size)) === 'ok') accepted += 1;
    }
    expect(accepted).toBeGreaterThan(100);
  });

  it('keeps to the pictures a design can hold', () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpUrwAAAABJRU5ErkJggg==',
      'base64',
    );
    const picture = (i: number) => {
      const data = Buffer.concat([png, Buffer.from(String(i))]).toString('base64');
      return `<image width="1" height="1" href="data:image/png;base64,${data}"/>`;
    };
    const body = Array.from({ length: DESIGN_LIMITS.assets + 5 }, (_, i) => picture(i)).join('');
    expect(commits(svg(body))).toBe('ok');
    const result = importSvg(svg(body));
    expect(result.ok && Object.keys(result.assets)).toHaveLength(DESIGN_LIMITS.assets);
    expect(result.ok && result.report.length).toBe(5);
  });
});

describe('time for thousands of pictures', () => {
  it('stays short', () => {
    const pictures = Array.from({ length: 4_900 }, (_, i) => {
      const data = Buffer.from(
        `iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ${String(i).padStart(8, '0')}`,
        'base64',
      ).toString('base64');
      return `<image width="1" height="1" href="data:image/png;base64,${data}"/>`;
    });
    expect(timed(svg(pictures.join(''))).ms).toBeLessThan(15_000);
  });
});

describe('names taken from a file', () => {
  const nameOf = (body: string) => {
    const result = importSvg(svg(body));
    if (!result.ok) throw new Error(result.message);
    return (result.nodes[1] as { name?: string }).name as string;
  };
  const titled = (title: string) => `<rect width="1" height="1"><title>${title}</title></rect>`;

  it('are cut between characters', () => {
    const name = nameOf(titled(`${'a'.repeat(199)}\u{1F600}`));
    expect(name).toBe('a'.repeat(199));
  });

  it('hold no lone surrogate or control character', () => {
    expect(nameOf(titled('a&#xD800;b&#1;c\udc00'))).toBe('a\ufffdb\ufffdc\ufffd');
  });
});

describe('element names that are also object members', () => {
  const names = ['constructor', '__proto__', 'toString', 'hasOwnProperty'];
  it('are reported with a sentence', () => {
    const body = names.map((n) => `<${n}/>`).join('');
    const result = importSvg(svg(`<rect width="1" height="1"/>${body}<defs>${body}</defs>`));
    if (!result.ok) throw new Error(result.message);
    expect(result.report.length).toBeGreaterThanOrEqual(names.length);
    for (const entry of result.report) expect(typeof entry.reason).toBe('string');
  });
});
