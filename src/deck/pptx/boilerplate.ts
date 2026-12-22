/** The fixed parts of a presentation: theme, master, layouts, notes master. */

import { STAGE, toEmu } from '../stage.js';
import { hex, type Palette } from './color.js';
import { isRightToLeft } from './text.js';
import { esc, HEADER, NS_A, PML } from './xml.js';

export function themeXml(palette: Palette, heading: string, body: string): string {
  const slot = (name: string, color: string) =>
    `<a:${name}><a:srgbClr val="${hex(color)}"/></a:${name}>`;
  const colors = [
    slot('dk1', palette.text),
    slot('lt1', palette.background),
    slot('dk2', palette.muted),
    slot('lt2', palette.surface),
    slot('accent1', palette.accent),
    slot('accent2', palette.info),
    slot('accent3', palette.success),
    slot('accent4', palette.warning),
    slot('accent5', palette.danger),
    slot('accent6', palette.border),
    slot('hlink', palette.accent),
    slot('folHlink', palette.muted),
  ].join('');
  const font = (tag: string, family: string) =>
    `<a:${tag}><a:latin typeface="${esc(family)}"/><a:ea typeface=""/><a:cs typeface=""/></a:${tag}>`;
  const solid = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const three = (xml: string) => xml.repeat(3);
  return `${HEADER}<a:theme xmlns:a="${NS_A}" name="AK Render"><a:themeElements><a:clrScheme name="AK Render">${colors}</a:clrScheme><a:fontScheme name="AK Render">${font('majorFont', heading)}${font('minorFont', body)}</a:fontScheme><a:fmtScheme name="AK Render"><a:fillStyleLst>${three(solid)}</a:fillStyleLst><a:lnStyleLst>${three(`<a:ln w="9525">${solid}</a:ln>`)}</a:lnStyleLst><a:effectStyleLst>${three('<a:effectStyle><a:effectLst/></a:effectStyle>')}</a:effectStyleLst><a:bgFillStyleLst>${three(solid)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}

export const GROUP =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';

const CLR_MAP =
  'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

function placeholder(id: number, name: string, ph: string, box: [number, number, number, number]) {
  const [x, y, w, h] = box;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${toEmu(x)}" y="${toEmu(y)}"/><a:ext cx="${toEmu(w)}" cy="${toEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>`;
}

const TITLE_PH = placeholder(2, 'Title', 'type="title"', [80, 56, STAGE.width - 160, 112]);

const style = (size: number, font: '+mj' | '+mn') =>
  `<a:lvl1pPr><a:defRPr sz="${size}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="${font}-lt"/></a:defRPr></a:lvl1pPr>`;

export function masterXml(): string {
  return `${HEADER}<p:sldMaster ${PML}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}${TITLE_PH}</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle>${style(3000, '+mj')}</p:titleStyle><p:bodyStyle>${style(1800, '+mn')}</p:bodyStyle><p:otherStyle>${style(1800, '+mn')}</p:otherStyle></p:txStyles></p:sldMaster>`;
}

/** Slides with a title use the first layout, so outlines and readers see it. */
export function layoutXml(kind: 'titleOnly' | 'blank'): string {
  const name = kind === 'blank' ? 'Blank' : 'Title Only';
  return `${HEADER}<p:sldLayout ${PML} type="${kind}" preserve="1"><p:cSld name="${name}"><p:spTree>${GROUP}${kind === 'blank' ? '' : TITLE_PH}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

const NOTES_IMAGE = placeholder(2, 'Slide Image', 'type="sldImg" idx="2"', [40, 40, 640, 360]);
const NOTES_BODY = placeholder(3, 'Notes', 'type="body" idx="1"', [40, 430, 640, 460]);

export function notesMasterXml(): string {
  return `${HEADER}<p:notesMaster ${PML}><p:cSld><p:spTree>${GROUP}${NOTES_IMAGE}${NOTES_BODY}</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/></p:notesMaster>`;
}

export function notesSlideXml(notes: string, lang: string): string {
  const paragraphs = notes
    .split('\n')
    .map((line) =>
      line === ''
        ? `<a:p><a:endParaRPr lang="${lang}"/></a:p>`
        : `<a:p>${isRightToLeft(line) ? '<a:pPr rtl="1" algn="r"/>' : ''}<a:r><a:rPr lang="${lang}"/><a:t>${esc(line)}</a:t></a:r></a:p>`,
    )
    .join('');
  return `${HEADER}<p:notes ${PML}><p:cSld><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr/><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp></p:spTree></p:cSld></p:notes>`;
}
