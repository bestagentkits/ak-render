import { describe, expect, it } from 'vitest';
import { compile, validate } from '../../src/index.js';
import { pageIndex } from '../../src/render/page-index.js';
import { normalize } from '../../src/spec/normalize.js';

const doc = (blocks: unknown[], locale = 'en') => ({
  version: 1,
  meta: { title: 'Annotated', locale },
  blocks,
});

const note = {
  why: 'It cuts the **cost** in half.',
  caveat: 'Measured by the vendor only.',
  status: ['vendor-reported', 'developing'],
};

const ENTRIES = [
  { type: 'story', id: 'a-story', title: 'A story', summary: 'Summary.', ...note },
  { type: 'card', title: 'A card', text: 'Card text.', ...note },
  { type: 'card-grid', items: [{ title: 'An item', text: 'Item text.', ...note }] },
];

/** The page's body, without its stylesheet and scripts. */
const body = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gu, '');

describe('entry annotations', () => {
  it('writes why, caveat and status on a story, a card and a card-grid item', () => {
    const html = body(compile(doc(ENTRIES)).html);
    expect(html.match(/class="ak-annot ak-status"/gu)).toHaveLength(3);
    expect(html.match(/class="ak-annot ak-why"/gu)).toHaveLength(3);
    expect(html.match(/class="ak-annot ak-caveat"/gu)).toHaveLength(3);
    expect(html).toContain(
      '<div class="ak-annot ak-status"><span data-ak-flag="vendor-reported">Vendor-reported</span> <span data-ak-flag="developing">Developing</span></div>',
    );
    expect(html).toContain(
      '<div class="ak-annot ak-why"><span class="ak-annot-label">Why it matters</span> It cuts the <strong>cost</strong> in half.</div>',
    );
    expect(html).toContain(
      '<div class="ak-annot ak-caveat"><span class="ak-annot-label">Caveat</span> Measured by the vendor only.</div>',
    );
  });

  it('labels them in the page language', () => {
    const html = body(
      compile(
        doc(
          [
            {
              type: 'story',
              title: 'Tin',
              ...note,
              status: ['new', 'updated', 'unconfirmed'],
            },
            { type: 'card', title: 'Thẻ', status: ['rumor', 'corrected', 'beta'] },
            { type: 'card', title: 'Thẻ khác', status: ['deprecated'] },
          ],
          'vi',
        ),
      ).html,
    );
    for (const label of [
      'Vì sao đáng chú ý',
      'Lưu ý',
      'Mới',
      'Đã cập nhật',
      'Chưa xác nhận',
      'Tin đồn',
      'Đã đính chính',
      'Bản beta',
      'Sắp ngừng hỗ trợ',
    ])
      expect(html).toContain(`>${label}<`);
  });

  it('adds its sheet only when an entry uses one of the fields', () => {
    const plain = compile(doc([{ type: 'card', title: 'Plain', text: 'Text.' }]));
    expect(plain.features).not.toContain('annotation');
    expect(plain.html).not.toContain('ak-annot');
    const annotated = compile(doc([{ type: 'card', title: 'Noted', why: 'Because.' }]));
    expect(annotated.features).toContain('annotation');
    expect(annotated.html).toContain('.ak-annot{');
  });

  it('accepts only the listed statuses, at most three, each once', () => {
    const card = (status: string[]) => doc([{ type: 'card', title: 'C', status }]);
    const paths = (status: string[]) => validate(card(status)).diagnostics.map((d) => d.path);
    expect(paths(['hot'])).toEqual(['$.blocks[0].status[0]']);
    expect(paths(['new', 'beta', 'rumor', 'updated'])).toEqual(['$.blocks[0].status']);
    expect(paths(['new', 'new'])).toEqual(['$.blocks[0].status[1]']);
    expect(
      validate(doc([{ type: 'card', title: 'C', why: 'x'.repeat(601) }])).diagnostics.map(
        (d) => d.path,
      ),
    ).toEqual(['$.blocks[0].why']);
  });

  it('counts the words a reader reads, and keeps the stated status in the index', () => {
    const [entry] = pageIndex(normalize(doc([ENTRIES[0]]))).entries;
    expect(entry).toMatchObject({ status: ['vendor-reported', 'developing'], wordCount: 14 });
  });
});

const REFERENCES = {
  type: 'references',
  items: [
    { id: 'lab', title: 'Release notes', source: 'Example Lab', kind: 'official' },
    { id: 'wire', title: 'Wire report', kind: 'press' },
    { id: 'blog', title: 'A blog', source: 'Someone' },
  ],
};

describe('source kinds', () => {
  it('names the kind in the source list', () => {
    const html = body(compile(doc([REFERENCES])).html);
    expect(html).toContain(
      '<p class="ak-ref-meta"><span class="ak-kind" data-ak-kind="official">Official</span> Example Lab</p>',
    );
    expect(html).toContain(
      '<p class="ak-ref-meta"><span class="ak-kind" data-ak-kind="press">Press</span></p>',
    );
    expect(html).toContain('<p class="ak-ref-meta">Someone</p>');
  });

  it('turns every story citation into a named chip when any of them has a kind', () => {
    const html = body(
      compile(
        doc([{ type: 'story', title: 'T', cites: ['lab', 'wire', 'blog'] }, REFERENCES], 'vi'),
      ).html,
    );
    expect(html).toContain(
      '<a class="ak-srcchip" href="#ref-lab"><span class="ak-srcchip-n">1</span> <span>Example Lab</span> <span class="ak-kind" data-ak-kind="official">Chính thức</span></a>',
    );
    // With no publisher the chip takes the entry's title.
    expect(html).toContain('<span class="ak-srcchip-n">2</span> <span>Wire report</span>');
    // A source with no kind is a chip beside the others, with no kind word.
    expect(html).toContain(
      '<a class="ak-srcchip" href="#ref-blog"><span class="ak-srcchip-n">3</span> <span>Someone</span></a>',
    );
    expect(html).not.toContain('class="ak-cite"');
  });

  it('keeps numbered citations in a story whose sources name no kind', () => {
    const html = body(
      compile(doc([{ type: 'story', title: 'T', cites: ['blog'] }, REFERENCES])).html,
    );
    expect(html).toContain('<a class="ak-cite" href="#ref-blog"');
    expect(html).not.toContain('class="ak-srcchip"');
  });

  it('keeps numbered citations outside stories, and adds no sheet without a kind', () => {
    const listed = compile(
      doc([{ type: 'list', items: [{ text: 'Claim', cites: ['lab'] }] }, REFERENCES]),
    );
    expect(listed.html).toContain('<a class="ak-cite" href="#ref-lab"');
    expect(listed.html).not.toContain('class="ak-srcchip"');
    const plain = compile(
      doc([{ type: 'references', items: [{ id: 'a', title: 'A', source: 'B' }] }]),
    );
    expect(plain.features).not.toContain('source-kind');
    expect(plain.html).not.toContain('ak-kind');
    expect(listed.features).toContain('source-kind');
  });

  it('accepts only the listed kinds', () => {
    const spec = doc([{ type: 'references', items: [{ id: 'a', title: 'A', kind: 'blog' }] }]);
    expect(validate(spec).diagnostics.map((d) => d.path)).toEqual(['$.blocks[0].items[0].kind']);
  });
});
