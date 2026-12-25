/** A next command runs as printed, and an embed says what the drawing will not do. */
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';

let dir: Folder;
beforeEach(() => {
  dir = folder();
  dir.write('page.yaml', PAGE);
  dir.write('design.akdesign', designText());
});
afterEach(() => dir.remove());

const frame = (verb: string, ...args: string[]) => dir.cli('canvas', 'frame', verb, ...args);
const embed = (...more: string[]) =>
  frame(
    'embed',
    dir.at('page.yaml'),
    dir.at('design.akdesign'),
    '--frame',
    'board',
    '--alt',
    'A board',
    ...more,
  );
const state = (...more: string[]) =>
  JSON.parse(frame('status', dir.at('page.yaml'), '--json', ...more).out).frames[0];
const lock = () =>
  dir.write(
    'page.yaml',
    dir.read('page.yaml').replace(/^( *)snapshot:/mu, '$1locks: {content: true}\n$1snapshot:'),
  );
const unlock = () => dir.write('page.yaml', dir.read('page.yaml').replace(/^ *locks:.*\n/mu, ''));

/** The words a shell reads in a command; Windows paths come in double quotes. */
const words = (command: string) =>
  (command.match(/(?:"[^"]*"|'[^']*'|\\'|[^\s'"])+/gu) ?? []).map((word) =>
    word.replace(/"([^"]*)"|'([^']*)'|\\(')/gu, '$1$2$3'),
  );

/** Run each command a sentence offers, with its placeholders filled in. */
function printed(next: string, design = 'design.akdesign') {
  const commands = next
    .split(', or ')
    .flatMap((part) => part.match(/ak-render canvas frame .*$/u)?.[0] ?? []);
  return commands.map((command) => {
    const [program, ...args] = words(
      command
        .replace('<design.akdesign>', dir.at(design))
        .replace('<new.akdesign>', dir.at('new.akdesign')),
    );
    expect(program).toBe('ak-render');
    rmSync(dir.at('new.akdesign'), { force: true });
    return { command, ...dir.cli(...args) };
  });
}

const other = () => {
  dir.write('other.akdesign', designText(full('Half year plan')));
  return dir.at('other.akdesign');
};

describe('a next command after status --source', () => {
  it('takes the design that was compared, not the recorded one', () => {
    expect(embed().err).toBe('');
    const source = other();
    const { next } = state('--source', source);
    const [done] = printed(next);
    expect(done?.err).toBe('');
    expect(done?.out).toContain('Refreshed');
    expect(state('--source', source).status).toBe('current');
  });

  it('keeps it in the sentence about a lock, and in the refusal of a refresh', () => {
    expect(embed().err).toBe('');
    lock();
    const source = other();
    const { next } = state('--source', source);
    expect(next).toContain('remove locks.content');
    const refused = frame('refresh', dir.at('page.yaml'), '--source', source);
    expect(refused.err).toContain('Next: remove locks.content');
    unlock();
    for (const sentence of [next, refused.err.split('Next: ')[1]?.trim() ?? '']) {
      const [done] = printed(sentence);
      expect(done?.err).toBe('');
      expect(state('--source', source).status).toBe('current');
    }
  });

  it('keeps it when the pinned copy cannot be read', () => {
    expect(embed().err).toBe('');
    const spec = parse(dir.read('page.yaml'));
    const [asset] = Object.keys(spec.assets);
    const bad = Buffer.from('{}');
    Object.assign(spec.assets[asset as string], {
      data: bad.toString('base64'),
      sha256: createHash('sha256').update(bad).digest('hex'),
    });
    dir.write('page.yaml', stringify(spec));
    const source = other();
    const { next } = state('--source', source);
    expect(next).not.toContain('<');
    const [done] = printed(next);
    expect(done?.err).toBe('');
    expect(state('--source', source).status).toBe('current');
  });

  it('names the file that was looked for when it is not there', () => {
    expect(embed().err).toBe('');
    const seen = state('--source', dir.at('nowhere.akdesign'));
    expect(seen.message).toContain('nowhere.akdesign');
  });
});

describe('every next command, as printed', () => {
  const arrange: Record<string, () => void> = {
    changed: () => dir.write('design.akdesign', designText(full('Half year plan'))),
    'source-missing': () => rmSync(dir.at('design.akdesign')),
    'source-unreadable': () => dir.write('design.akdesign', '{'),
    'frame-gone': () => dir.write('design.akdesign', designText().replaceAll('"board"', '"plan"')),
    'no recorded source': () =>
      dir.write('page.yaml', dir.read('page.yaml').replace(/^ *document:.*\n/mu, '')),
  };
  for (const [name, make] of Object.entries(arrange))
    it(`runs for ${name}`, () => {
      expect(embed().err).toBe('');
      make();
      const { next } = state();
      const done = printed(next);
      expect(done.length).toBeGreaterThan(0);
      for (const run of done) expect(run.err, run.command).toBe('');
    });
});

describe('an embed that cannot start', () => {
  it('says what to do about a block id that is taken', () => {
    expect(embed('--block', 'revenue').err).toContain('choose another --block');
    expect(embed().err).toBe('');
    const taken = embed('--block', 'design-board').err;
    expect(taken).toContain('ak-render canvas frame refresh');
  });

  it('asks for the Page Spec when given the rendered page', () => {
    dir.write('page.html', '<!doctype html>\n<html><body>a: b: c</body></html>\n');
    const refused = frame('status', dir.at('page.html'));
    expect(refused.err).toContain('rendered page');
    expect(refused.err).toContain('Page Spec');
    expect(refused.err).not.toContain('YAML');
  });

  it('says the command, not a deck itself, is what lacks canvas frames', () => {
    dir.write('deck.yaml', 'kind: deck\nversion: 1\nmeta: {title: A deck}\nslides: []\n');
    expect(frame('status', dir.at('deck.yaml')).err).toContain(
      'is a deck, and `canvas frame` works on Page Specs only',
    );
  });
});

/** A board with a letter no bundled font has, and a picture cut by its box. */
function faulty() {
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR42mP8z8DwHwQAAAsAAf/4GeUAAAAASUVORK5CYII=';
  const bytes = Buffer.from(png, 'base64');
  const design = JSON.parse(designText());
  design.nodes.headline.text = 'Plan \u{13000}';
  design.nodes.picture = {
    id: 'picture',
    type: 'image',
    x: 0,
    y: 0,
    width: 40,
    height: 40,
    asset: 'shot',
    fit: 'cover',
  };
  design.nodes.board.children.push('picture');
  design.assets = {
    shot: {
      mime: 'image/png',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
      data: png,
    },
  };
  return JSON.stringify(design);
}

describe('what the drawing will not do', () => {
  it('is said by embed and refresh, on stderr and in the report', () => {
    dir.write('design.akdesign', faulty());
    const dry = embed('--dry-run', '--json');
    const codes = (out: string) =>
      (JSON.parse(out).warnings as Array<{ code: string }>).map((w) => w.code);
    expect(codes(dry.out)).toEqual(expect.arrayContaining(['CROPPED_PICTURE', 'LAYER_CHANGED']));
    const added = embed();
    expect(added.err).toContain('warning: nodes.picture: ');
    expect(added.err).toContain('whole picture');
    expect(added.err).not.toContain('report');
    expect(added.err).toContain('warning: nodes.headline: ');
    const changed = faulty().replace('Plan ', 'Plans ');
    dir.write('design.akdesign', changed);
    expect(codes(frame('refresh', dir.at('page.yaml'), '--dry-run', '--json').out)).toContain(
      'CROPPED_PICTURE',
    );
    expect(frame('refresh', dir.at('page.yaml')).err).toContain('warning: nodes.picture: ');
  });

  it('is nothing for a drawing with nothing to say', () => {
    expect(JSON.parse(embed('--json').out).warnings).toEqual([]);
  });
});

describe('a pinned copy changed by hand', () => {
  const spoil = (change: (asset: { data?: string }) => void) => {
    expect(embed().err).toBe('');
    const page = parse(dir.read('page.yaml'));
    const [id, asset] = Object.entries(page.assets as Record<string, { data?: string }>)[0] as [
      string,
      { data?: string },
    ];
    change(asset);
    if (asset.data === undefined) delete page.assets[id];
    dir.write('page.yaml', stringify(page, { lineWidth: 0 }));
  };
  const damaged = (asset: { data?: string }) => {
    const bytes = Buffer.from(asset.data as string, 'base64');
    bytes[bytes.length - 3] = (bytes[bytes.length - 3] as number) ^ 1;
    asset.data = bytes.toString('base64');
  };

  it.each([
    ['one byte differs', damaged],
    ['the data is not base64', (asset: { data?: string }) => (asset.data = '***')],
    ['the asset is gone', (asset: { data?: string }) => delete asset.data],
  ])('is sent to the frame commands by validate and render: %s', (_name, change) => {
    spoil(change);
    for (const verb of ['validate', 'compile']) {
      const done = dir.cli(verb, dir.at('page.yaml'));
      const said = done.out + done.err;
      expect(done.code).not.toBe(0);
      expect(said).toContain('ak-render canvas frame status');
      expect(said).not.toContain('add it under assets');
      expect(said).not.toContain('set it to the SHA-256');
    }
    const [fixed] = printed(state().next);
    expect(fixed?.err).toBe('');
    expect(dir.cli('validate', dir.at('page.yaml')).code).toBe(0);
  });
});

it('offers a whole embed command for a page with no drawing', () => {
  const said = frame('refresh', dir.at('page.yaml')).err;
  const command = /`(ak-render canvas frame embed[^`]*)`/u.exec(said)?.[1] as string;
  const [, ...args] = words(
    command
      .replace('<design.akdesign>', dir.at('design.akdesign'))
      .replace('<id>', 'board')
      .replace('<text>', 'Board'),
  );
  expect(dir.cli(...args).err).toBe('');
});

describe('a command in backticks', () => {
  const offered = (said: string) => {
    const command = /`(ak-render canvas frame [^`]*)`/u.exec(said)?.[1];
    expect(command, said).toBeDefined();
    const [, ...args] = words(
      (command as string)
        .replace('<spec>', dir.at('page.yaml'))
        .replace('<design.akdesign>', dir.at('design.akdesign')),
    );
    return dir.cli(...args);
  };

  it('pins again a block with no id whose copy cannot be drawn', () => {
    expect(embed().err).toBe('');
    const page = parse(dir.read('page.yaml'));
    const [asset] = Object.values(page.assets) as Record<string, string>[];
    const bad = Buffer.from('{}');
    Object.assign(asset as object, {
      data: bad.toString('base64'),
      sha256: createHash('sha256').update(bad).digest('hex'),
    });
    for (const block of page.blocks) if (block.type === 'canvas-frame') delete block.id;
    dir.write('page.yaml', stringify(page, { lineWidth: 0 }));
    const refused = dir.cli('validate', dir.at('page.yaml'));
    expect(offered(refused.out + refused.err).err).toBe('');
    expect(dir.cli('validate', dir.at('page.yaml')).code).toBe(0);
  });

  it('updates the drawing whose block id an embed would take', () => {
    expect(embed().err).toBe('');
    expect(offered(embed('--block', 'design-board').err).err).toBe('');
  });
});
