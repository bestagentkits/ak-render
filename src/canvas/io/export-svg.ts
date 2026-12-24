/**
 * A frame as one standalone SVG: the drawing the Studio shows, without the ids
 * of the design.
 */
import { sceneToSvg } from '../render/scene-svg.js';
import type { PreparedFrame } from './export-frame.js';

/**
 * Takes the layer keys out of drawn markup: `data-key` goes and ids are counted
 * from `names`. Only inside tags, so no text of the design is ever changed.
 */
export function anonymise(markup: string, names: Map<string, string>, prefix = 'ak'): string {
  const name = (id: string) => {
    let found = names.get(id);
    if (found === undefined) {
      found = `${prefix}${names.size + 1}`;
      names.set(id, found);
    }
    return found;
  };
  return markup.replace(/<[^<>]*>/g, (tag) =>
    tag
      .replace(/ data-key="[^"]*"/, '')
      .replace(/ id="([^"]*)"/g, (_all, id: string) => ` id="${name(id)}"`)
      .replace(/url\(#([^)"]*)\)/g, (_all, id: string) => `url(#${name(id)})`)
      // `<use>` draws an outline again by its id; a link of a design is no fragment of this file.
      .replace(
        /^<use ([^>]*?)href="#([^"]*)"/,
        (_all, before: string, id: string) => `<use ${before}href="#${name(id)}"`,
      ),
  );
}

export function frameSvg(
  frame: PreparedFrame,
  options: { links?: boolean; apart?: boolean } = {},
): string {
  const svg = sceneToSvg(frame.scene, {
    frame: frame.frameId,
    fontCss: frame.fontCss,
    links: options.links === true,
    apart: options.apart === true,
  });
  // The font rules hold no tags, so they are left as they are.
  return anonymise(svg, new Map());
}
