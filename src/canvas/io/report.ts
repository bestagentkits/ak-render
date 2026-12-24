/**
 * What an export did to each layer of a frame, and the check that a report
 * names every layer exactly once. Layers inside an instance are named
 * `<instance id>/<definition id>`, as the resolved layout names them.
 */
import { type ExpandedNode, expandNode } from '../../design/resolve.js';
import { nodeOf } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';

export type LayerOutcome = 'editable' | 'converted' | 'rasterized' | 'omitted';

export interface LayerVerdict {
  outcome: LayerOutcome;
  /** Required unless the layer stays editable. */
  reason?: string;
}

export interface LayerReport extends LayerVerdict {
  id: string;
}

export interface ExportReport {
  format: string;
  frameId: string;
  /** What this format cannot carry, whatever the frame holds. */
  limits: string[];
  layers: LayerReport[];
}

export interface FrameLayer {
  id: string;
  /** The layer as an instance shows it. */
  node: DesignNode;
  /** Hidden itself or inside a hidden layer of the frame. */
  hidden: boolean;
}

export type FrameLayersResult =
  | { ok: true; layers: FrameLayer[] }
  | { ok: false; code: 'NOT_FOUND' | 'DESIGN_BOUNDS'; message: string };

/** The frame and everything it draws, parents before children, back to front. */
export function frameLayers(document: DesignDocument, frameId: string): FrameLayersResult {
  const type = nodeOf(document, frameId)?.type;
  if (type !== 'artboard' && type !== 'frame')
    return { ok: false, code: 'NOT_FOUND', message: 'no artboard or frame has that id' };
  const expanded = expandNode(document, frameId);
  if (!expanded.ok) return expanded;
  const layers: FrameLayer[] = [];
  const stack: Array<[ExpandedNode, boolean]> = [[expanded.root, false]];
  while (stack.length > 0) {
    const [at, under] = stack.pop() as [ExpandedNode, boolean];
    const hidden = under || at.node.hidden === true;
    layers.push({ id: at.key, node: at.node, hidden });
    for (let i = at.children.length - 1; i >= 0; i -= 1)
      stack.push([at.children[i] as ExpandedNode, hidden]);
  }
  return { ok: true, layers };
}

/** Everything wrong with a report; an empty list means it is complete. */
export function checkExportReport(document: DesignDocument, report: ExportReport): string[] {
  const frame = frameLayers(document, report.frameId);
  if (!frame.ok) return [frame.message];
  const expected = new Map(frame.layers.map((layer) => [layer.id, layer]));
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const { id, outcome, reason } of report.layers) {
    const layer = expected.get(id);
    if (!layer) problems.push(`"${id}" is not a layer of the frame`);
    else if (seen.has(id)) problems.push(`"${id}" is reported twice`);
    else if (layer.hidden && outcome !== 'omitted')
      problems.push(`"${id}" is hidden and must be omitted`);
    seen.add(id);
    if (outcome !== 'editable' && !reason) problems.push(`"${id}" is ${outcome} without a reason`);
  }
  for (const id of expected.keys()) if (!seen.has(id)) problems.push(`"${id}" is not reported`);
  return problems;
}

/**
 * A complete report: `judge` is asked about every visible layer, and hidden
 * ones are omitted without asking.
 */
export function buildExportReport(
  document: DesignDocument,
  options: {
    format: string;
    frameId: string;
    limits?: readonly string[];
    judge: (layer: FrameLayer) => LayerVerdict;
  },
): { ok: true; report: ExportReport } | { ok: false; problems: string[] } {
  const { format, frameId, judge, limits = [] } = options;
  const frame = frameLayers(document, frameId);
  if (!frame.ok) return { ok: false, problems: [frame.message] };
  const layers = frame.layers.map((layer): LayerReport => {
    const { outcome, reason } = layer.hidden
      ? { outcome: 'omitted' as const, reason: 'hidden' }
      : judge(layer);
    return { id: layer.id, outcome, ...(reason ? { reason } : {}) };
  });
  const report = { format, frameId, limits: [...limits], layers };
  const problems = checkExportReport(document, report);
  return problems.length > 0 ? { ok: false, problems } : { ok: true, report };
}
