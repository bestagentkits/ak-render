/**
 * Reads every piece of text a deck draws against what is painted behind it, in
 * the browser: the backgrounds, gradients and drawn shapes under its middle.
 */

export interface Faint {
  slide: string;
  where: string;
  text: string;
  ink: string;
  under: string;
  ratio: number;
  need: number;
}

/** Runs in the page, so it must not use anything from this module. */
export function faintText(): { faint: Faint[]; read: number } {
  type Rgba = [number, number, number, number];
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext('2d', {
    willReadFrequently: true,
  }) as CanvasRenderingContext2D;
  const seen = new Map<string, Rgba>();
  const rgba = (color: string): Rgba => {
    let value = seen.get(color);
    if (!value) {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = '#000';
      paint.fillStyle = color;
      paint.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = paint.getImageData(0, 0, 1, 1).data;
      value = [r, g, b, a / 255];
      seen.set(color, value);
    }
    // A copy: callers fade it by opacity.
    return [...value];
  };
  const over = (top: Rgba, under: Rgba): Rgba => [
    ...([0, 1, 2].map((i) => (top[i] as number) * top[3] + (under[i] as number) * (1 - top[3])) as [
      number,
      number,
      number,
    ]),
    1,
  ];
  const light = ([r, g, b]: Rgba): number => {
    const [x = 0, y = 0, z = 0] = [r, g, b].map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * x + 0.7152 * y + 0.0722 * z;
  };
  const ratio = (a: Rgba, b: Rgba): number => {
    const [high = 0, low = 0] = [light(a), light(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  const stops = (image: string): Rgba[] =>
    image.startsWith('linear-gradient') || image.startsWith('radial-gradient')
      ? (image.match(/(?:rgba?|color|oklab|oklch)\([^()]*\)/gu) ?? []).map(rgba)
      : [];
  /** The layers one box paints, top first: its colour and each gradient stop. */
  const boxLayers = (style: CSSStyleDeclaration): Rgba[][] => {
    const out: Rgba[][] = [];
    const gradient = style.backgroundClip === 'text' ? [] : stops(style.backgroundImage);
    if (gradient.length > 0) out.push(gradient);
    const colour = rgba(style.backgroundColor);
    if (colour[3] > 0) out.push([colour]);
    return out;
  };
  const layersOf = (element: Element, x: number, y: number): Rgba[][] => {
    const style = getComputedStyle(element);
    if (element instanceof SVGElement && !(element instanceof SVGSVGElement)) {
      if (element instanceof SVGTextElement || element instanceof SVGTSpanElement) return [];
      // A line has no inside: only its stroke is painted.
      if (element instanceof SVGLineElement) return [];
      if (style.fill === 'none' || style.fill.startsWith('url(')) return [];
      const fill = rgba(style.fill);
      fill[3] *= Number(style.fillOpacity) * Number(style.opacity);
      return fill[3] > 0 ? [[fill]] : [];
    }
    const out = boxLayers(style);
    // A slot that paints its own card does so on a layer behind its words.
    const before = getComputedStyle(element, '::before');
    if (before.content !== 'none' && before.position === 'absolute' && before.zIndex === '-1') {
      const box = element.getBoundingClientRect();
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
        out.unshift(...boxLayers(before));
      }
    }
    return out;
  };
  /** Every colour that can lie under a point, from the elements stacked there. */
  const surfaces = (from: Element, x: number, y: number): Rgba[] => {
    const stack = document.elementsFromPoint(x, y);
    let at = stack.indexOf(from);
    if (at < 0) at = stack.findIndex((e) => from.contains(e) || e.contains(from));
    const layers: Rgba[][] = [];
    for (const element of stack.slice(Math.max(at, 0))) {
      layers.push(...layersOf(element, x, y));
      if (layers.some((l) => l.every((c) => c[3] >= 1))) break;
    }
    // The body's colour fills the canvas, past the boxes too.
    const canvasColour = rgba(getComputedStyle(document.body).backgroundColor);
    let under: Rgba[] = [over(canvasColour, [255, 255, 255, 1])];
    for (const layer of layers.reverse()) {
      under = under.flatMap((base) => [base, ...layer.map((top) => over(top, base))]);
      if (layer.every((c) => c[3] >= 1)) under = layer;
      // Gradient stops multiply; the extremes are what matter.
      if (under.length > 6) {
        const sorted = [...under].sort((a, b) => light(a) - light(b));
        under = [sorted[0] as Rgba, sorted.at(-1) as Rgba];
      }
    }
    return under;
  };

  const faint: Faint[] = [];
  let read = 0;
  const hidden = (element: Element): boolean => {
    for (let e: Element | null = element; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return true;
      if (s.clipPath === 'inset(50%)') return true;
      if (e.matches('.ak-mark,.ak-section-no,title,desc,style,script')) return true;
    }
    return false;
  };
  const check = (
    element: Element,
    text: string,
    colour: string,
    box: DOMRect,
    slide: string,
    style: CSSStyleDeclaration,
    own?: Rgba[],
  ): void => {
    const centreX = box.left + box.width / 2;
    const centreY = box.top + box.height / 2;
    if (box.width < 1 || centreX < 0 || centreY < 0) return;
    if (centreX >= innerWidth || centreY >= innerHeight) return;
    // A hit test within half a pixel of the far edge rounds past the screen and
    // finds nothing, so the words would be read against the page instead.
    const x = Math.min(centreX, innerWidth - 1);
    const y = Math.min(centreY, innerHeight - 1);
    // Scrolled or cut away by a box that holds it: not on the screen.
    for (let e = element.parentElement; e && !e.matches('.ak-slide'); e = e.parentElement) {
      if (!(e instanceof HTMLElement) || getComputedStyle(e).overflow === 'visible') continue;
      // Content is cut at the padding box; the border pixel shows none of it.
      const clip = e.getBoundingClientRect();
      const left = clip.left + e.clientLeft;
      const top = clip.top + e.clientTop;
      if (x < left || x > left + e.clientWidth || y < top || y > top + e.clientHeight) return;
    }
    const ink = rgba(colour);
    for (let e: Element | null = element; e; e = e.parentElement) {
      ink[3] *= Number(getComputedStyle(e).opacity);
    }
    let zoom = 1;
    for (let e: Element | null = element; e; e = e.parentElement) {
      zoom *= Number(getComputedStyle(e).zoom) || 1;
    }
    const size = Number.parseFloat(style.fontSize) * zoom;
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    const need = large ? 3 : 4.5;
    const unders = own ?? surfaces(element, x, y);
    read += 1;
    let worst: { ratio: number; under: Rgba } | undefined;
    for (const under of unders) {
      const r = ratio(over(ink, under), under);
      if (!worst || r < worst.ratio) worst = { ratio: r, under };
    }
    if (worst && worst.ratio < need - 0.05) {
      const names: string[] = [];
      for (let e: Element | null = element; e && !e.matches('.ak-stage'); e = e.parentElement) {
        const cls = e.getAttribute('class')?.trim().split(/\s+/u).slice(0, 2).join('.') ?? '';
        names.unshift(e.tagName.toLowerCase() + (cls ? `.${cls}` : ''));
      }
      faint.push({
        slide,
        where: names.slice(-4).join('>'),
        text: text.slice(0, 24),
        ink: ink.slice(0, 3).map(Math.round).join(','),
        under: worst.under.slice(0, 3).map(Math.round).join(','),
        ratio: Math.round(worst.ratio * 100) / 100,
        need,
      });
    }
  };

  for (const section of document.querySelectorAll('.ak-doc > .ak-slide')) {
    section.scrollIntoView({ behavior: 'instant', block: 'center' });
    const slide = section.getAttribute('data-ak-slide') ?? '';
    const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = node.textContent?.trim() ?? '';
      const element = node.parentElement;
      if (!element || !/[\p{L}\p{N}]/u.test(value) || hidden(element)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const style = getComputedStyle(element);
      const svg = element instanceof SVGElement;
      const box = range.getClientRects()[0];
      // A wide halo painted under the glyphs is the surface they sit on.
      const halo =
        svg && style.paintOrder.startsWith('stroke') && Number.parseFloat(style.strokeWidth) >= 3
          ? rgba(style.stroke)
          : undefined;
      if (box) {
        const own = halo && halo[3] >= 1 ? [halo] : undefined;
        check(element, value, svg ? style.fill : style.color, box, slide, style, own);
      }
    }
    // Counters and labels drawn by a pseudo element.
    for (const element of section.querySelectorAll('*')) {
      for (const which of ['::before', '::after']) {
        const style = getComputedStyle(element, which);
        const content = style.content;
        if (content === 'none' || style.display === 'none') continue;
        if (!/counter|attr|"[^"]*[\p{L}\p{N}]/u.test(content) || hidden(element)) continue;
        const box = element.getBoundingClientRect();
        const fill = rgba(style.backgroundColor);
        check(element, content, style.color, box, slide, style, fill[3] >= 1 ? [fill] : undefined);
      }
    }
  }
  return { faint, read };
}
