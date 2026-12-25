/** A token changes every field that reads it, wherever the field is and in every mode. */
import { afterEach, describe, expect, it } from 'vitest';
import type { DesignDocument } from '../../src/design/types.js';
import { cardCalls, cardDesign, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace | undefined;
afterEach(() => ws?.close());
const { preview, reasons } = cardCalls(() => ws as Workspace);

type Loose = Record<string, any>;

function use(change: (document: Loose) => void) {
  const document = cardDesign();
  change(document);
  ws = workspace(document as DesignDocument);
}

const setToken = (name: string, token: Loose) => ({ type: 'setToken', name, token });

describe('a token used by an override', () => {
  const sized = (document: Loose) => {
    document.tokens.size = { type: 'number', value: 12 };
    document.nodes.stack.layout.gap = { token: 'size' };
    document.nodes.badge.overrides = {
      'chip-label': { textStyle: { fontSize: { token: 'size' } } },
    };
  };

  it('needs the kind of change the override field needs', async () => {
    use(sized);
    ws!.grant([], { classes: ['geometry'], sharedDefinitions: ['token:size'] });
    const answer = await preview([setToken('size', { type: 'number', value: 14 })]);
    expect(reasons(answer)).toEqual(['size:class']);
  });
});

describe('a locked layer that reads a token', () => {
  const moded = (document: Loose) => {
    document.tokens.brand.modes = { dark: '#000000' };
    document.tokens.accent = { type: 'color', value: { token: 'brand' } };
    document.nodes.note.textStyle.color = { token: 'accent' };
    document.nodes.note.locks = { style: true };
  };

  it.each([
    ['changes its value', { value: '#ff0000', modes: { dark: '#000000' } }],
    ['changes a mode that is not shown', { value: '#1d4ed8', modes: { dark: '#ff0000' } }],
    ['adds a mode', { value: '#1d4ed8', modes: { dark: '#000000', print: '#ff0000' } }],
  ])('refuses a change that %s, through an alias', async (_name, token) => {
    use(moded);
    ws!.grant(['title'], { sharedDefinitions: ['token:brand'] });
    const answer = await preview([setToken('brand', { type: 'color', ...token })]);
    expect(reasons(answer)).toContain('note:locked');
  });
});
