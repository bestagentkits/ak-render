/**
 * A pinned frame as inline SVG for a page or a slide: the drawing the Studio
 * shows, with ids of its own, the words it shows in reading order, and the font
 * faces it needs. Nothing is read from disk and nothing is fetched.
 */

import { nodeOf } from '../../design/tree.js';
import type { DesignDocument, WidgetNode } from '../../design/types.js';
import { EMBEDDED_FONTS } from '../../render/embedded-fonts.generated.js';
import { escapeAttribute } from '../../render/escape.js';
import { sha256Bytes } from '../../spec/sha256.js';
import { ExportRefusal, prepareFrame } from '../io/export-frame.js';
import { anonymise } from '../io/export-svg.js';
import { sceneToSvg } from '../render/scene-svg.js';
import type { FontDecompressors } from '../text/font-container.js';
import { canvasFontFaceCss } from '../text/font-face.js';
import {
  type ReadingEntry,
  readingOrder,
  type SmallestText,
  smallestText,
} from './reading-order.js';
import { BridgeError } from './snapshot.js';

export interface DrawnFrame {
  /** Size of the frame in CSS pixels. */
  width: number;
  height: number;
  viewBox: string;
  /** The content of the `<svg>` element, without the element itself. */
  body: string;
  /** `@font-face` rules by the family they declare. */
  faces: Map<string, string>;
  text: ReadingEntry[];
  smallest?: SmallestText;
  joinedWidth?: string;
}

const cssName = (text: string): string =>
  `"${text.replace(/[\\"<>&\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;

/**
 * Draw the first frame of a pinned copy. `ids` starts every id of the drawing,
 * so that several drawings can share a page. `labels` names widget layers; a
 * layer without one is named after the block it refers to, never by the name
 * the author gave the layer.
 */
export function drawSnapshot(
  document: DesignDocument,
  ids: string,
  decompress: FontDecompressors,
  labels: ReadonlyMap<string, string> = new Map(),
): DrawnFrame {
  const nodes = { ...document.nodes };
  for (const [id, node] of Object.entries(nodes)) {
    if (node.type !== 'widget') continue;
    // A second drawing of one layer, out of a component, has a suffixed id.
    const label =
      labels.get(id) ??
      labels.get(id.replace(/\.[0-9a-f]{8}$/, '')) ??
      (node as WidgetNode).ref.block;
    nodes[id] = { ...node, name: label, shownAs: label } as typeof node;
  }
  document = { ...document, nodes };
  const frameId = document.children[0] as string;
  if (!nodeOf(document, frameId))
    throw new BridgeError('SNAPSHOT_INVALID', 'the pinned copy has no frame');
  let frame: ReturnType<typeof prepareFrame>;
  try {
    frame = prepareFrame(document, frameId, 'html', decompress);
  } catch (error) {
    if (error instanceof ExportRefusal)
      throw new BridgeError(error.code, error.message.replace(/ and export again/g, ''));
    throw error;
  }
  const svg = sceneToSvg(frame.scene, { frame: frameId });
  const open = /^<svg [^>]*viewBox="([^"]*)">(?:<style>[\s\S]*?<\/style>)?/.exec(
    svg,
  ) as RegExpExecArray;
  let body = anonymise(svg.slice(open[0].length, -'</svg>'.length), new Map(), ids);

  // A font file of the design is given a name of its own, so that it cannot
  // change how the rest of the page is set.
  const own = new Map<string, string[]>();
  // The alias names the files and what each is declared as, so two designs
  // share one only when their rules for a face are the same.
  for (const { family, sha256, weight, fontStyle } of Object.values(document.assets ?? {}))
    if (family)
      own.set(family, [...(own.get(family) ?? []), JSON.stringify([sha256, weight, fontStyle])]);
  const used = new Set(frame.faces.map((face) => face.family));
  const bundled = [...used].filter((family) => !own.has(family)).sort();
  const faces = new Map<string, string>();
  for (const family of bundled) {
    const rules = canvasFontFaceCss([family]);
    const font = EMBEDDED_FONTS.find((f) => f.family === family);
    if (rules && font)
      faces.set(
        family,
        `/* ${font.name}: ${font.copyright}. SIL Open Font License 1.1, https://openfontlicense.org */\n${rules}`,
      );
  }
  const shipped = new Set(canvasFontFaceCss(bundled).split('\n'));
  const assetRules = frame.fontCss.split('\n').filter((rule) => rule && !shipped.has(rule));
  for (const [family, files] of own) {
    if (!used.has(family)) continue;
    const alias = `AKC ${sha256Bytes(new TextEncoder().encode(files.sort().join())).slice(0, 12)}`;
    const declared = `font-family:${cssName(family)};`;
    const rules = assetRules
      .filter((rule) => rule.includes(declared))
      .map((rule) => rule.replace(declared, `font-family:"${alias}";`));
    faces.set(alias, rules.join('\n'));
    body = body.replaceAll(
      ` font-family="${escapeAttribute(`'${family}'`)}"`,
      ` font-family="'${alias}'"`,
    );
  }
  const reading = readingOrder(frame);
  const smallest = smallestText(frame, reading);
  const estimate = frame.warnings.find((w) => w.code === 'JOINED_WIDTH_ESTIMATED');
  return {
    width: frame.width,
    height: frame.height,
    viewBox: open[1] as string,
    body,
    faces,
    text: reading,
    ...(estimate ? { joinedWidth: estimate.message } : {}),
    ...(smallest === undefined ? {} : { smallest }),
  };
}
