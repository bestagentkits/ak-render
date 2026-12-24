import { describe, expect, it } from 'vitest';
import { auditDesign, type Finding } from '../../src/canvas/agent/audit.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode, TextNode } from '../../src/design/types.js';
import { cardDesign, workspace } from './canvas-agent-fixture.js';

/** The fixture with fields of some layers replaced. */
function changed(patches: Record<string, object>): DesignDocument {
  const document = cardDesign();
  for (const [id, patch] of Object.entries(patches))
    document.nodes[id] = { ...document.nodes[id], ...patch } as DesignNode;
  return document;
}

const found = (document: DesignDocument, rule: Finding['rule']) =>
  auditDesign(document).findings.filter((finding) => finding.rule === rule);

/** Send a finding's fix through the design commands and audit again. */
function fixed(document: DesignDocument, finding: Finding): Finding[] {
  const applied = applyCommands(document, [finding.fix as Command]);
  if (!applied.ok) throw new Error(applied.message);
  return found(applied.document, finding.rule).filter((f) => f.objectId === finding.objectId);
}

describe('design audit', () => {
  it('finds nothing in a card that is in order', () => {
    expect(auditDesign(cardDesign())).toEqual({ findings: [], unmeasured: 0 });
  });

  it('finds text that does not fit, and a fix that makes it fit', () => {
    const document = changed({ body: { text: 'Everything for the garden. '.repeat(8) } });
    const [finding, ...more] = found(document, 'overflow');
    expect(more).toEqual([]);
    expect(finding).toMatchObject({
      objectId: 'body',
      severity: 'error',
      expected: { height: 48 },
    });
    expect(fixed(document, finding as Finding)).toEqual([]);
  });

  it('finds a layer cut off by its frame', () => {
    expect(found(changed({ card: { clip: true } }), 'overflow')).toEqual([]);
    expect(found(changed({ card: { clip: true }, rule: { x: 200 } }), 'overflow')).toMatchObject([
      { objectId: 'rule', severity: 'warning' },
    ]);
  });

  it('finds a layer cut by the edge of its artboard, clipping or not', () => {
    for (const clip of [false, true]) {
      const moved = (x: number) =>
        changed({ board: { clip }, card: { clip: false }, title: { x } });
      expect(found(moved(1400), 'overflow'), `clip ${clip}`).toMatchObject([
        { objectId: 'title', severity: 'warning' },
      ]);
      // Wholly past the edge, so that export draws none of it.
      expect(found(moved(5000), 'overflow'), `clip ${clip}`).toMatchObject([{ objectId: 'title' }]);
    }
  });

  it('measures contrast against what is behind the text', () => {
    const pale = { textStyle: { fontSize: 16, color: '#bbbbbb' } };
    expect(found(changed({ title: pale }), 'contrast')).toMatchObject([
      { objectId: 'title', expected: { ratio: 4.5 }, measured: { background: '#ffffff' } },
    ]);
    // The same colour reads well on a dark card.
    const dark = { fills: [{ kind: 'solid', color: '#000000' }] };
    expect(found(changed({ title: pale, card: dark }), 'contrast').map((f) => f.objectId)).toEqual([
      'body',
    ]);
  });

  it('asks less of large text', () => {
    const grey = (fontSize: number) => ({ textStyle: { fontSize, color: '#888888' } });
    expect(found(changed({ title: grey(16) }), 'contrast')).toHaveLength(1);
    expect(found(changed({ title: grey(24) }), 'contrast')).toEqual([]);
  });

  it('counts, and does not judge, text over a gradient', () => {
    const gradient = {
      fills: [
        {
          kind: 'linear',
          stops: [
            { at: 0, color: '#000000' },
            { at: 1, color: '#ffffff' },
          ],
        },
      ],
    };
    const result = auditDesign(changed({ card: gradient }));
    expect(result.unmeasured).toBeGreaterThan(0);
    expect(result.findings.filter((f) => f.objectId === 'title')).toEqual([]);
  });

  it('finds a colour that drifted from its token, and the token puts it back', () => {
    const near = changed({ rule: { locks: {}, fills: [{ kind: 'solid', color: '#1e4fd9' }] } });
    const [finding] = found(near, 'token-drift');
    expect(finding).toMatchObject({
      objectId: 'rule',
      severity: 'warning',
      measured: { value: '#1e4fd9' },
      expected: { token: 'brand' },
    });
    expect(fixed(near, finding as Finding)).toEqual([]);
    const far = changed({ rule: { fills: [{ kind: 'solid', color: '#dc2626' }] } });
    expect(found(far, 'token-drift')).toEqual([]);
  });

  it('finds a font the design cannot draw with', () => {
    const text = cardDesign().nodes.title as TextNode;
    const document = changed({
      title: { textStyle: { ...text.textStyle, fontFamily: 'Nowhere Sans' } },
    });
    expect(found(document, 'missing-font')).toMatchObject([
      { objectId: 'title', expected: { family: 'Nowhere Sans' } },
    ]);
  });

  it('is paged by the command and narrowed to named layers', async () => {
    const ws = workspace(
      changed({
        title: { textStyle: { fontSize: 16, color: '#bbbbbb' } },
        note: { textStyle: { fontSize: 16, color: '#bbbbbb' } },
      }),
    );
    try {
      const run = (more: Record<string, unknown>) =>
        ws.run({ action: 'audit', file: 'cards.akdesign', ...more });
      expect(await run({ limit: 1 })).toMatchObject({ total: 2, nextCursor: '1' });
      expect(await run({ under: 'card' })).toMatchObject({
        total: 1,
        findings: [{ objectId: 'title' }],
      });
    } finally {
      ws.close();
    }
  });
});

describe('the audit reads the design as it is drawn', () => {
  const solid = (color: string) => ({ fills: [{ kind: 'solid', color }] });
  const white = { textStyle: { fontSize: 16, color: '#ffffff' } };
  const titles = (document: DesignDocument) =>
    found(document, 'contrast').filter((f) => f.objectId === 'title');

  it('counts the fill of the text layer itself', () => {
    expect(titles(changed({ title: { ...white, ...solid('#000000') } }))).toEqual([]);
    expect(
      titles(changed({ title: { ...white, ...solid('#ffffff') }, card: solid('#000000') })),
    ).toMatchObject([{ measured: { background: '#ffffff' } }]);
  });

  it('composites a translucent frame once', () => {
    const document = changed({
      card: { ...solid('#000000'), opacity: 0.6 },
      title: white,
    });
    expect(titles(document)).toEqual([]);
    const faint = changed({ card: { ...solid('#000000'), opacity: 0.3 }, title: white });
    expect(titles(faint)).toMatchObject([{ measured: { background: '#b3b3b3', ratio: 2.1 } }]);
  });

  it('finds what a clipping frame cuts through a group or a plain frame', () => {
    for (const holder of ['group', 'frame']) {
      const document = changed({ card: { clip: true } });
      document.nodes.holder = {
        id: 'holder',
        type: holder,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        children: ['wide'],
      } as DesignNode;
      document.nodes.wide = {
        id: 'wide',
        type: 'shape',
        shape: 'rectangle',
        x: 200,
        y: 50,
        width: 200,
        height: 40,
      };
      (document.nodes.card as unknown as { children: string[] }).children.push('holder');
      expect(found(document, 'overflow').map((f) => f.objectId)).toContain('wide');
    }
  });

  it('counts the turn of a layer when it says what is cut', () => {
    const document = changed({
      card: { clip: true },
      rule: { x: 30, y: 4, rotation: 30 },
    });
    expect(found(document, 'overflow').map((f) => f.objectId)).toContain('rule');
  });

  it('audits what is inside the named layers', async () => {
    const ws = workspace(changed({ title: { textStyle: { fontSize: 16, color: '#bbbbbb' } } }));
    try {
      const answer = await ws.run({ action: 'audit', file: 'cards.akdesign', ids: ['card'] });
      expect((answer as unknown as { findings: Finding[] }).findings).toMatchObject([
        { objectId: 'title' },
      ]);
    } finally {
      ws.close();
    }
  });

  it('gives one fix for a field, however many literals it holds', () => {
    const document = changed({
      card: {
        fills: [
          { kind: 'solid', color: '#1d4fd9' },
          { kind: 'solid', color: '#1d4fd7' },
        ],
      },
    });
    const drift = found(document, 'token-drift').filter((f) => f.objectId === 'card');
    expect(drift).toHaveLength(2);
    expect(drift.filter((f) => f.fix)).toHaveLength(1);
    expect(fixed(document, drift[0] as Finding)).toEqual([]);
  });
});
