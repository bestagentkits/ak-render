/** One resolved object to slide XML, with what happened to it. */

import { resolveCanvasFrame } from '../../blocks/canvas/drawing.js';
import type { InlineSpan } from '../../inline-text.js';
import { assetReferenceId, decodeBase64, type EmbeddedAsset } from '../../spec/embedded-assets.js';
import { formatValue, omittedSentence } from '../chart-format.js';
import { chartSummary } from '../chart-summary.js';
import { type ResolvedDeck, type ResolvedObject, startsAtEdge, TEXT_INSET } from '../geometry.js';
import { BODY_STYLE } from '../layouts.js';
import type { Frame } from '../stage.js';
import { createMeasurer, wrapParagraph } from '../text-metrics.js';
import type {
  BlockObject,
  ChartObject,
  ColorRole,
  ImageObject,
  ShapeKind,
  ShapeObject,
} from '../types.js';
import { chartXml } from './chart.js';
import { type ChartPlan, planChart } from './chart-layout.js';
import { legendShapesXml } from './chart-legend.js';
import {
  colorXml,
  contrast,
  fillXml,
  hex,
  inkOn,
  lineXml,
  ownSurface,
  type Palette,
  shapePalette,
  shownHex,
  textColorXml,
} from './color.js';
import { pixelSize } from './image-info.js';
import type { SlidePart } from './package.js';
import { preparePicture, TURNS, type Turn } from './picture.js';
import type { ObjectReport } from './report.js';
import {
  type Crop,
  chartFrameXml,
  connectorXml,
  type Identity,
  pictureXml,
  shapeXml,
  tableXml,
} from './shapes.js';
import { paragraphXml, type TextContext, type TextLook, textBodyXml } from './text.js';
import { webShareLayout } from './web-share.js';
import { workbook } from './workbook.js';

export interface Media {
  name: string;
  data: Uint8Array;
  /** Size of the stored pixels, before the orientation is applied. */
  width: number;
  height: number;
  turn: Turn;
}

export interface Build {
  resolved: ResolvedDeck;
  palette: Palette;
  assets: ReadonlyMap<string, EmbeddedAsset>;
  /** Media parts by asset id, so a picture used twice is stored once. */
  media: Map<string, Media>;
  charts: { xml: string; workbook: Uint8Array }[];
  allowFallback: boolean;
  /** The audience copy's assets, which hold the pinned copies of design frames. */
  frameAssets: unknown;
  /** The theme's medium corner radius in stage units. */
  radius: number;
  /** The colour of the slide being built, as six hex digits. */
  under?: string;
}

export interface SlideBuild {
  rels: SlidePart['rels'];
  context: TextContext;
  nvId: number;
  /** How the layout restyles text, by object id. */
  carded?: ReadonlySet<string>;
  /** Two or more share charts on the slide, set alike as on the web. */
  paired?: boolean;
  looks?: ReadonlyMap<string, TextLook>;
}

/** Add a slide relationship; rId1 is the layout. */
export function relate(slide: SlideBuild, type: string, target: string, external = false): string {
  const found = slide.rels.find((r) => r.type === type && r.target === target);
  if (found !== undefined) return found.id;
  const id = `rId${slide.rels.length + 2}`;
  slide.rels.push({ id, type, target, ...(external ? { external } : {}) });
  return id;
}

interface Outcome {
  xml: string;
  report: ObjectReport;
  /** Something the whole-file notes must say about this object. */
  notice?: string;
  /** The lowest contrast of a label in the author's colour, when too low. */
  faint?: number;
}

function identity(slide: SlideBuild, object: ResolvedObject, alt?: string): Identity {
  slide.nvId += 1;
  return { nvId: slide.nvId, name: object.id, alt };
}

const report = (
  object: ResolvedObject,
  status: ObjectReport['status'],
  reason: string,
  loss: ObjectReport['loss'] = 'none',
): ObjectReport => ({ id: object.id, type: object.type, status, loss, reason });

const rank = { none: 0, minor: 1, major: 2, critical: 3 } as const;

/** Add a loss to a report without hiding an earlier one. */
export function degrade(target: ObjectReport, loss: ObjectReport['loss'], reason: string): void {
  if (rank[loss] > rank[target.loss]) target.loss = loss;
  target.reason = `${target.reason}; ${reason}`;
}

/** How far the panel behind a table reaches past it, in stage units. */
const PANEL_EDGE = 10;

function tablePanel(build: Build, slide: SlideBuild, objectId: string, frame: Frame): string {
  const w = frame.w + 2 * PANEL_EDGE;
  const h = frame.h + 2 * PANEL_EDGE;
  const radius = build.radius > 0 ? build.radius + PANEL_EDGE : 0;
  slide.nvId += 1;
  return shapeXml({
    identity: { nvId: slide.nvId, name: `${objectId} panel`, decorative: true },
    frame: { ...frame, x: frame.x - PANEL_EDGE, y: frame.y - PANEL_EDGE, w, h },
    preset: radius > 0 ? 'roundRect' : 'rect',
    // Office measures a corner radius as a share of the shorter side.
    ...(radius > 0 ? { adjust: Math.round((radius / Math.min(w, h)) * 100_000) } : {}),
    fill: fillXml('background', ownSurface(build.palette, 'background')),
    line: '<a:ln><a:noFill/></a:ln>',
  });
}

/** A labelled box standing for something PowerPoint cannot hold. */
function placeholder(
  build: Build,
  slide: SlideBuild,
  object: ResolvedObject,
  label: string,
  alt: string | undefined,
): string {
  const { body } = build.resolved.theme;
  const palette = ownSurface(build.palette);
  const textBody = textBodyXml(
    {
      paragraphs: [{ text: alt === undefined ? label : `${label}\n${alt}`, lines: [] }],
      font: body,
      fontSize: BODY_STYLE.minSize,
      weight: 400,
      lineHeight: BODY_STYLE.lineHeight,
      align: 'center',
      valign: 'middle',
      color: 'muted',
      height: 0,
      overflow: false,
    },
    { ...slide.context, palette },
  );
  return shapeXml({
    identity: identity(slide, object, alt ?? label),
    frame: object.frame,
    preset: 'rect',
    fill: fillXml('surface', palette),
    line: lineXml('border', 2, palette, '<a:prstDash val="dash"/>'),
    textBody,
  });
}

function critical(
  build: Build,
  slide: SlideBuild,
  object: ResolvedObject,
  reason: string,
  alt: string | undefined,
  label: string,
): Outcome {
  const out = report(object, 'unsupported', reason, 'critical');
  if (!build.allowFallback) return { xml: '', report: out };
  out.fallback = 'placeholder';
  out.reason = `${reason}; replaced by a labelled placeholder`;
  return { xml: placeholder(build, slide, object, label, alt), report: out };
}

/** As much of `text` as takes `room` lines, ending in an ellipsis; nothing when not one does. */
function shortened(text: string, room: number, lines: (text: string) => number): string {
  if (room < 1) return '';
  if (lines(text) <= room) return text;
  const chars = [...text];
  const cut = (count: number) => `${chars.slice(0, count).join('').trimEnd()}\u2026`;
  let low = 0;
  let high = chars.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lines(cut(middle)) <= room) low = middle;
    else high = middle - 1;
  }
  return cut(low);
}

/**
 * A design frame has no native form, so the fallback keeps what it says: the
 * drawing's words and links as text in a labelled box, and all of them in the
 * box's alternative text.
 */
function designFrame(build: Build, slide: SlideBuild, object: ResolvedObject): Outcome {
  const source = object.source as BlockObject;
  const placed = resolveCanvasFrame(source.block, build.frameAssets, object.frame, 'ak-cv-');
  const alt = source.alt ?? placed.alt;
  const out = report(
    object,
    'unsupported',
    'the design frame has no native PowerPoint form, so its drawing is left out; the web deck shows it',
    'critical',
  );
  if (!build.allowFallback) return { xml: '', report: out };

  const caption = typeof source.block.caption === 'string' ? source.block.caption : '';
  const links = placed.text.flatMap((entry) => entry.links ?? []);
  const words = [
    ...(caption === '' ? [] : [caption]),
    ...placed.text.map((entry) => entry.text.replace(/\s+/gu, ' ').trim()),
  ];
  const { body } = build.resolved.theme;
  const size = BODY_STYLE.minSize;
  const measurer = createMeasurer(body, 400);
  const width = object.frame.w - 2 * TEXT_INSET.x;
  const lines = (text: string) => wrapParagraph(text, width, size, measurer).length;
  const title = 'Design drawing not exported';
  const rest = [
    ...words.map((text) => ({ plain: text, text: text as string | InlineSpan[] })),
    ...links.map(({ text, href }) => ({ plain: text, text: [{ text, href }] as InlineSpan[] })),
  ];
  const more = (count: number) => `+${count} more in the alternative text`;
  const held = Math.floor((object.frame.h - 2 * TEXT_INSET.y) / (size * BODY_STYLE.lineHeight));
  const titled = lines(title) <= held;
  let room = titled ? held - lines(title) : 0;
  const fits = [alt, ...rest.map((line) => line.plain)].reduce((n, t) => n + lines(t), 0) <= room;
  // Room is kept to say how much the box does not show, where the box can hold that.
  const counted = titled && (fits || lines(more(rest.length + 1)) <= room);
  if (!fits && counted) room -= lines(more(rest.length + 1));
  const said = fits ? alt : shortened(alt, room, lines);
  room -= said === '' ? 0 : lines(said);
  const shown: typeof rest = [];
  for (const line of said === alt ? rest : []) {
    room -= lines(line.plain);
    if (room < 0) break;
    shown.push(line);
  }
  const cut = said !== alt;
  const omitted = rest.length - shown.length + (cut ? 1 : 0);
  const paragraphs = [
    ...[...(titled ? [title] : []), ...(said === '' ? [] : [said])].map((text) => ({
      text: text as string | InlineSpan[],
      lines: [],
    })),
    ...shown.map(({ text }) => ({ text, lines: [] })),
    ...(omitted === 0 || !counted ? [] : [{ text: more(omitted), lines: [] }]),
  ];
  const palette = ownSurface(build.palette);
  const textBody = textBodyXml(
    {
      paragraphs,
      font: body,
      fontSize: size,
      weight: 400,
      lineHeight: BODY_STYLE.lineHeight,
      align: 'center',
      valign: 'middle',
      color: 'muted',
      height: 0,
      overflow: false,
    },
    { ...slide.context, palette },
  );
  const described = [alt, ...words, ...links.map(({ text, href }) => `${text}: ${href}`)];
  out.fallback = 'placeholder';
  out.reason = `${out.reason}; replaced by a labelled box with its words and links${
    omitted === 0 ? '' : `, ${omitted} of them only in its alternative text`
  }${cut ? ', which holds the whole description' : ''}`;
  return {
    xml: shapeXml({
      identity: identity(slide, object, described.join('\n')),
      frame: object.frame,
      preset: 'rect',
      fill: fillXml('surface', palette),
      line: lineXml('border', 2, palette, '<a:prstDash val="dash"/>'),
      // A text body needs a paragraph; a box with room for none has no body.
      ...(paragraphs.length === 0 ? {} : { textBody }),
    }),
    report: out,
  };
}

function contain(frame: Frame, width: number, height: number): Frame {
  const scale = Math.min(frame.w / width, frame.h / height);
  const w = width * scale;
  const h = height * scale;
  return { ...frame, x: frame.x + (frame.w - w) / 2, y: frame.y + (frame.h - h) / 2, w, h };
}

/** Crop the picture's longer side equally, as CSS `object-fit: cover` does. */
function cover(frame: Frame, width: number, height: number): Crop {
  const picture = width / height;
  const box = frame.w / frame.h;
  const cut = (ratio: number) => Math.round(((1 - ratio) / 2) * 100_000);
  const x = picture > box ? cut(box / picture) : 0;
  const y = picture < box ? cut(picture / box) : 0;
  return { l: x, t: y, r: x, b: y };
}

const PICTURES: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
};

function image(build: Build, slide: SlideBuild, object: ResolvedObject): Outcome {
  const source = object.source as ImageObject;
  if (source.src === undefined) {
    const xml = placeholder(build, slide, object, 'No picture', source.alt);
    return { xml, report: report(object, 'editable', 'no picture authored; placeholder shape') };
  }
  const assetId = assetReferenceId(source.src) as string;
  let media = build.media.get(assetId);
  if (media === undefined) {
    const asset = build.assets.get(assetId) as EmbeddedAsset;
    const extension = PICTURES[asset.type];
    const picture = preparePicture(asset.type, decodeBase64(asset.data));
    const size = picture && pixelSize(asset.type, picture.data);
    if (extension === undefined || picture === undefined || size === undefined) {
      const why =
        extension === undefined
          ? `${asset.type} pictures do not open reliably in PowerPoint or Keynote; convert to PNG or JPEG`
          : 'the picture is damaged and cannot be read';
      return critical(build, slide, object, why, source.alt, 'Picture not exported');
    }
    media = {
      name: `image${build.media.size + 1}.${extension}`,
      data: picture.data,
      ...size,
      turn: TURNS[picture.orientation - 1] as Turn,
    };
    build.media.set(assetId, media);
  }
  const rId = relate(slide, 'image', `../media/${media.name}`);
  const { turn } = media;
  const sideways = turn.degrees % 180 !== 0;
  const width = sideways ? media.height : media.width;
  const height = sideways ? media.width : media.height;
  const covers = source.fit !== 'contain';
  const shown = covers ? object.frame : contain(object.frame, width, height);
  const cut = covers ? cover(object.frame, width, height) : undefined;
  // Cropping applies to the stored pixels, and is the same on opposite sides.
  const crop = cut && sideways ? { l: cut.t, t: cut.l, r: cut.b, b: cut.r } : cut;
  const flip = `${turn.flipH ? ' flipH="1"' : ''}${turn.flipV ? ' flipV="1"' : ''}`;
  return {
    xml: pictureXml(identity(slide, object, source.alt), placed(shown, turn), rId, crop, flip),
    report: report(
      object,
      'bitmap',
      `native picture with the original pixels, metadata removed${turn.degrees || flip ? ', turned as its EXIF orientation says' : ''}`,
    ),
  };
}

/**
 * The unturned box of a picture that appears in `frame`: a quarter turn swaps
 * its sides about the same centre.
 */
function placed(frame: Frame, turn: Turn): Frame {
  const rotation = (frame.rotation + turn.degrees) % 360;
  if (turn.degrees % 180 === 0) return { ...frame, rotation };
  const x = frame.x + (frame.w - frame.h) / 2;
  const y = frame.y + (frame.h - frame.w) / 2;
  return { x, y, w: frame.h, h: frame.w, rotation };
}

/** Label text needs this against what it sits on. */
const MIN_CONTRAST = 4.5;

const PRESETS: Readonly<Record<ShapeKind, string>> = {
  rect: 'rect',
  'round-rect': 'roundRect',
  ellipse: 'ellipse',
  triangle: 'triangle',
  line: 'line',
  arrow: 'line',
};

/**
 * The box of a line's label: above the stroke, or below it where the slide has
 * no room above, and turned with the line. `half` is what the stroke and its
 * head take on each side.
 */
function besideLine(object: ResolvedObject, half: number): Frame {
  const { x, y, w, h, rotation } = object.frame;
  const text = object.text as NonNullable<typeof object.text>;
  const lines = text.paragraphs.reduce((n, p) => n + p.lines.length, 0);
  const height = lines * text.fontSize * text.lineHeight + 2 * TEXT_INSET.y;
  const away = height / 2 + half + 4;
  const turn = (rotation * Math.PI) / 180;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const side = cy - away * Math.cos(turn) < height / 2 ? -1 : 1;
  return {
    x: cx + side * away * Math.sin(turn) - w / 2,
    y: cy - side * away * Math.cos(turn) - height / 2,
    w,
    h: height,
    rotation,
  };
}

/** Ellipses and triangles wrap text in a smaller area than their frame. */
function narrowed(object: ResolvedObject, kind: ShapeKind): boolean {
  const share = kind === 'ellipse' ? 0.7 : kind === 'triangle' ? 0.5 : 1;
  const text = object.text;
  if (share === 1 || text === undefined) return false;
  const measurer = createMeasurer(text.font, text.weight);
  const room = object.frame.w * share - 2 * TEXT_INSET.x;
  return text.paragraphs.some((p) =>
    p.lines.some((line) => measurer.width(line, text.fontSize) > room),
  );
}

function shape(build: Build, slide: SlideBuild, object: ResolvedObject): Outcome {
  const source = object.source as ShapeObject;
  // A shape with its own fill keeps the theme's label colour, even on a
  // background that flips the colours of everything drawn directly on it.
  const fill = source.fill ?? 'accent';
  const filled = source.shape !== 'line' && source.shape !== 'arrow' && fill !== 'none';
  const paint = shapePalette(build.palette);
  const context =
    filled && paint.remap?.[fill] === undefined
      ? { ...slide.context, palette: { ...build.palette, remap: {}, ink: {} } }
      : { ...slide.context, palette: { ...slide.context.palette, ink: {} } };
  // What the label sits on: the shape's own fill, else the slide.
  const behind = filled ? shownHex(fill, paint) : (build.under as string);
  let faint: number | undefined;
  const ink = (role: ColorRole): string | undefined => {
    const contrasted = contrast(shownHex(role, context.palette), behind);
    if (contrasted >= MIN_CONTRAST) return undefined;
    if (source.color !== undefined) {
      faint = Math.min(faint ?? contrasted, contrasted);
      return undefined;
    }
    // A theme colour where one reads, so a recoloured Office theme follows.
    const { accentInk: _ink, remap: _remap, ...plain } = build.palette;
    const readable = inkOn(behind, plain);
    const own = (['accent-contrast', 'text', 'background'] as const).find(
      (name) => plain[name] === readable,
    );
    const xml = own === undefined ? `<a:srgbClr val="${hex(readable)}"/>` : colorXml(own, plain);
    return `<a:solidFill>${xml}</a:solidFill>`;
  };
  const look = slide.looks?.get(object.id);
  const textBody =
    object.text === undefined ? undefined : textBodyXml(object.text, context, { ...look, ink });
  const checked = (outcome: Outcome): Outcome =>
    faint === undefined ? outcome : { ...outcome, faint };
  if (source.shape === 'line' || source.shape === 'arrow') {
    const role = source.stroke ?? (source.fill === 'none' ? undefined : source.fill) ?? 'accent';
    const head = source.shape === 'arrow' ? '<a:tailEnd type="triangle" w="med" len="med"/>' : '';
    const line = lineXml(role, source.strokeWidth ?? 4, paint, head);
    let xml = connectorXml(identity(slide, object, source.alt), object.frame, line);
    const out = report(object, 'editable', 'native line');
    if (textBody !== undefined) {
      xml += shapeXml({
        identity: identity(slide, object),
        frame: besideLine(
          object,
          (source.strokeWidth ?? 4) * (source.shape === 'arrow' ? 1.5 : 0.5),
        ),
        preset: 'rect',
        fill: '<a:noFill/>',
        line: '',
        textBody,
        textBox: true,
      });
      degrade(out, 'none', 'a line holds no text, so the label is a separate text box beside it');
    }
    return checked({ xml, report: out });
  }
  const { w, h } = object.frame;
  const stroke = source.stroke ?? (source.strokeWidth ? 'border' : 'none');
  const xml = shapeXml({
    identity: identity(slide, object, source.alt),
    frame: object.frame,
    preset: PRESETS[source.shape],
    // Office measures a corner radius as a share of the shorter side.
    ...(source.shape === 'round-rect'
      ? { adjust: Math.round((Math.min(20, h / 4) / Math.min(w, h)) * 100_000) }
      : {}),
    fill: fillXml(fill, paint),
    line: lineXml(stroke, source.strokeWidth ?? 2, paint),
    ...(textBody === undefined ? {} : { textBody }),
  });
  const out = report(object, 'editable', 'native shape');
  if (narrowed(object, source.shape)) {
    degrade(out, 'none', 'PowerPoint wraps the label inside the outline, so lines may differ');
  }
  return checked({ xml, report: out });
}

/**
 * Tables and charts are graphic frames, which PowerPoint cannot rotate. Returns
 * the frame to draw in, or `undefined` when rotation needs a fallback.
 */
function upright(build: Build, object: ResolvedObject): Frame | undefined {
  if (object.frame.rotation === 0) return object.frame;
  return build.allowFallback ? { ...object.frame, rotation: 0 } : undefined;
}

function unrotated(out: ObjectReport, object: ResolvedObject): ObjectReport {
  if (object.frame.rotation === 0) return out;
  out.fallback = 'unrotated';
  degrade(out, 'critical', 'exported without its rotation');
  return out;
}

const NO_ROTATION = 'PowerPoint cannot rotate a table or chart';

function textObject(slide: SlideBuild, object: ResolvedObject, title: boolean): Outcome {
  const xml = shapeXml({
    identity: identity(slide, object),
    frame: object.frame,
    preset: 'rect',
    fill: '<a:noFill/>',
    line: '',
    textBody: textBodyXml(
      object.text as NonNullable<typeof object.text>,
      slide.carded?.has(object.id)
        ? { ...slide.context, palette: ownSurface(slide.context.palette) }
        : slide.context,
      { ...slide.looks?.get(object.id), atEdge: startsAtEdge(object) },
    ),
    textBox: true,
    ...(title ? { placeholder: 'title' as const } : {}),
  });
  return { xml, report: report(object, 'editable', title ? 'native title' : 'native text box') };
}

/** The total and the series name over the hole, as the web deck prints them. */
function doughnutCentre(
  build: Build,
  slide: SlideBuild,
  object: ResolvedObject,
  source: ChartObject,
  plan: ChartPlan,
  frame: Frame,
): { xml: string; missing?: string } {
  const series = source.series[0];
  if (series === undefined) return { xml: '' };
  const { heading, body } = build.resolved.theme;
  const inner = (plan.plot.w / 2) * 0.64;
  const side = inner * 1.45;
  const sum = series.values.reduce((all, v) => all + Math.max(v, 0), 0);
  if (!Number.isFinite(sum)) return { xml: '', missing: 'the total is too large to write' };
  const total = formatValue(sum, source.marks);
  const width = side - 2 * TEXT_INSET.x;
  const big = createMeasurer(heading, 700).width(total, 1);
  const size = Math.floor(Math.min(40, width / big));
  if (size < 10) return { xml: '', missing: 'the hole is too small for the total and series name' };
  const small = createMeasurer(body, 400);
  const words = series.name.split(' ');
  // The largest name size whose lines all fit inside the hole.
  const nameSize = [18, 16, 14, 12, 10].find((s) => {
    if (words.some((word) => small.width(word, s) > width)) return false;
    const lines = Math.ceil((small.width(series.name, s) * 1.15) / width);
    return size * 1.2 + lines * s * 1.25 <= side;
  });
  const run = (text: string, units: number, strong: boolean) => ({
    text,
    style: {
      size: units,
      bold: strong,
      color: `<a:solidFill>${textColorXml(strong ? 'text' : 'muted', slide.context.palette)}</a:solidFill>`,
      font: strong ? ('+mj' as const) : ('+mn' as const),
    },
  });
  const runs = [run(total, size, true)];
  if (nameSize !== undefined) runs.push(run(series.name, nameSize, false));
  const paragraphs = runs.map(({ text, style }) =>
    paragraphXml(text, style, slide.context, '<a:pPr algn="ctr"><a:buNone/></a:pPr>'),
  );
  const x = frame.x + plan.plot.x + plan.plot.w / 2 - side / 2;
  const y = frame.y + plan.plot.y + plan.plot.h / 2 - side / 2;
  slide.nvId += 1;
  const xml = shapeXml({
    identity: { nvId: slide.nvId, name: `${object.id} centre` },
    frame: { x, y, w: side, h: side, rotation: 0 },
    preset: 'rect',
    fill: '<a:noFill/>',
    line: '',
    textBody: `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraphs.join('')}</p:txBody>`,
    textBox: true,
  });
  return {
    xml,
    ...(nameSize === undefined
      ? { missing: 'the series name does not fit in the hole; it stays in the chart data' }
      : {}),
  };
}

export function objectXml(
  build: Build,
  slide: SlideBuild,
  object: ResolvedObject,
  title: boolean,
): Outcome {
  const source = object.source;
  switch (source.type) {
    case 'text':
      return textObject(slide, object, title);
    case 'image':
      return image(build, slide, object);
    case 'shape':
      return shape(build, slide, object);
    case 'table': {
      const frame = upright(build, object);
      if (frame === undefined) {
        return { xml: '', report: report(object, 'unsupported', NO_ROTATION, 'critical') };
      }
      const table = object.table as NonNullable<typeof object.table>;
      // On a slide with a background the web deck sets a table on a page-coloured panel.
      const paneled = slide.context.palette.slide !== undefined;
      const context = paneled
        ? { ...slide.context, palette: ownSurface(build.palette, 'background') }
        : slide.context;
      const panel = paneled ? tablePanel(build, slide, object.id, frame) : '';
      const xml = tableXml(identity(slide, object, source.alt), frame, source, table, context);
      const out = report(object, 'editable', 'native table');
      return { xml: `${panel}${xml}`, report: unrotated(out, object) };
    }
    case 'chart': {
      const round = source.chart === 'pie' || source.chart === 'doughnut';
      const frame = upright(build, object);
      if (frame === undefined) {
        return { xml: '', report: report(object, 'unsupported', NO_ROTATION, 'critical') };
      }
      const web = round && slide.paired ? webShareLayout(source, object.frame) : undefined;
      const plan = planChart(source, frame, build.resolved.theme.body, web);
      // The chart and its workbook hold the deck's names; only drawing shortens.
      build.charts.push({
        xml: chartXml(source, build.palette, 'rId1', plan, frame),
        workbook: workbook(source),
      });
      const rId = relate(slide, 'chart', `../charts/chart${build.charts.length}.xml`);
      let xml = chartFrameXml(identity(slide, object, chartSummary(source)), frame, rId);
      const out = report(object, 'editable', 'native chart with an embedded workbook');
      const notices: string[] = [];
      if (plan.omitted > 0) {
        const omitted = source.series.flatMap((series, i) =>
          source.categories.flatMap((category, at) => {
            const planned = round ? i === 0 : true;
            return planned && plan.labels[i]?.[at] === undefined
              ? [{ series: series.name, category }]
              : [];
          }),
        );
        notices.push(
          omittedSentence(
            omitted,
            plan.candidates,
            round ? 'a slice cannot hold its share' : undefined,
            round ? 'every share is in the legend' : undefined,
          ),
        );
      }
      const drawn = plan.legend?.drawn !== undefined;
      if (plan.legend && drawn) {
        xml += legendShapesXml(source, plan.legend, frame, object.id, slide.context, () => {
          slide.nvId += 1;
          return slide.nvId;
        });
      }
      let centred = false;
      if (source.chart === 'doughnut') {
        const centre = doughnutCentre(build, slide, object, source, plan, frame);
        xml += centre.xml;
        centred = centre.xml !== '';
        if (centre.missing !== undefined) notices.push(centre.missing);
      }
      const moved = plan.legend?.note;
      if (moved !== undefined) {
        if (plan.legend?.cut === true) degrade(out, 'minor', moved);
        else out.reason = `${out.reason}; ${moved}`;
      }
      const notice = notices.length > 0 ? notices.join('; ') : undefined;
      if (notice !== undefined) out.reason = `${out.reason}; ${notice}`;
      // What was decided or written for these numbers stays when they change.
      const fixed = [
        ...(plan.labels.some((series) => series.some(Boolean))
          ? ['label positions are not checked again']
          : []),
        ...(plan.omitted > 0 && !round ? ['left-out labels stay left out'] : []),
        ...(plan.sharesInLegend ? ['the shares written in the legend are fixed text'] : []),
        ...(centred ? ['the total in the middle is fixed text'] : []),
        ...(drawn ? ['the legend, drawn as shapes, does not change'] : []),
      ];
      if (fixed.length > 0) {
        out.reason = `${out.reason}; after editing the chart data in PowerPoint, ${fixed.join(', ')}`;
      }
      return { xml, report: unrotated(out, object), ...(notice === undefined ? {} : { notice }) };
    }
    case 'block': {
      if (source.block.type === 'canvas-frame') return designFrame(build, slide, object);
      const type = String(source.block.type ?? 'unknown');
      const why = `the "${type}" block has no native PowerPoint form`;
      return critical(build, slide, object, why, source.alt, `${type} block not exported`);
    }
  }
}
