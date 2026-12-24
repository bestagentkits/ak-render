import { describe, expect, it } from 'vitest';
import { titleOf } from '../../apps/cloud/src/document-spec.js';

describe('the title of a hosted document', () => {
  it('is the page title a spec keeps in meta, or its top-level title', () => {
    expect(titleOf({ version: 1, meta: { title: '  Shared notes ' }, blocks: [] })).toBe(
      'Shared notes',
    );
    expect(titleOf({ title: 'Top', meta: { title: 'Meta' } })).toBe('Top');
    expect(titleOf({ title: '  ', meta: { title: 'Meta' } })).toBe('Meta');
    expect(titleOf({ meta: { title: 7 } })).toBe('Untitled');
  });
});
