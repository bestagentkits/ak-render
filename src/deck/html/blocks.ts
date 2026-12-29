/**
 * Page widgets on slides. All widget objects are compiled as one ordinary Page
 * Spec, so they keep the page renderers, assets, icons and escaping. The page
 * runtime is left out: without it every widget renders its complete static
 * state (all tabs, every slide of a carousel, a drawing for 3D), which is what
 * a slide, a printout and an offline projector need.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { compile, type RenderOptions } from '../../render/render.js';
import { referencedAssetIds } from '../../spec/embedded-assets.js';
import type { DeckDocument } from '../types.js';

export interface SlideBlock {
  /** The deck object id the markup belongs to. */
  id: string;
  /** JSON path of the object, for diagnostics. */
  path: string;
  block: Record<string, unknown>;
}

export interface RenderedBlocks {
  markup: Map<string, string>;
  css: string;
  /** The shared icon sprite, if any widget draws icons. */
  sprite: string;
  diagnostics: Diagnostic[];
}

/** Only the assets the widgets name, so the rest are not reported as unused. */
function usedAssets(deck: DeckDocument, blocks: readonly SlideBlock[]): { assets?: object } {
  const used = referencedAssetIds(blocks.map((entry) => entry.block));
  const assets = Object.entries(deck.assets ?? {}).filter(([id]) => used.has(id));
  return assets.length === 0 ? {} : { assets: Object.fromEntries(assets) };
}

const marker = (i: number): string => `<!-- ak:deck-widget-${i} -->`;

export function renderSlideBlocks(
  deck: DeckDocument,
  blocks: readonly SlideBlock[],
  options: Pick<RenderOptions, 'modelResolver' | 'pointCloudResolver' | 'localAssetCheck'>,
): RenderedBlocks {
  if (blocks.length === 0) return { markup: new Map(), css: '', sprite: '', diagnostics: [] };
  const result = compile(
    {
      version: 1,
      meta: { title: deck.meta.title, ...(deck.meta.lang ? { locale: deck.meta.lang } : {}) },
      ...(deck.theme === undefined
        ? {}
        : { theme: typeof deck.theme === 'string' ? { preset: deck.theme } : deck.theme }),
      ...usedAssets(deck, blocks),
      blocks: blocks.map((entry, i) => ({ ...entry.block, id: `deck-widget-${i}` })),
    },
    { ...options, themeToggle: false, keepDarkPrint: true },
  );
  const { html } = result;
  const end = html.lastIndexOf('</main>');
  const markup = new Map<string, string>();
  blocks.forEach((entry, i) => {
    const from = html.indexOf(marker(i)) + marker(i).length;
    const next = i + 1 < blocks.length ? html.indexOf(marker(i + 1)) : end;
    // A widget never owns the document heading; the deck does.
    markup.set(
      entry.id,
      html
        .slice(from, next)
        .trim()
        .replace(/<(\/?)h1\b/gu, '<$1h2'),
    );
  });
  const sprite = /<svg class="ak-icon-sprite"[\s\S]*?<\/svg>/u.exec(html);
  const style = /<style nonce="[^"]*">([\s\S]*?)<\/style>/u.exec(html);
  const diagnostics = result.warnings.map((warning) => ({
    ...warning,
    path: warning.path.replace(
      /^(?:\$\.)?blocks\[(\d+)\]/u,
      (all, i: string) => `${blocks[Number(i)]?.path ?? all}.block`,
    ),
  }));
  return {
    markup,
    // The deck embeds its own faces once, for every slide.
    css: (style?.[1] ?? '').replace(/(?:\/\*[^*]*\*\/\s*)?@font-face\{[^}]*\}\n?/gu, ''),
    sprite: sprite?.[0] ?? '',
    diagnostics,
  };
}
