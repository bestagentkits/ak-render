// Spike: static, script-free HTML of an audience deck over ResolvedDeck.
import { type ResolvedDeck, type ResolvedObject, TEXT_INSET } from '../../../src/deck/index.ts';
import { EMBEDDED_FONTS, LATIN_RANGE, VIETNAMESE_RANGE } from '../../../src/render/embedded-fonts.generated.ts';
import type { ImageData } from './pptx-native.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function runs(value: unknown): string {
  if (typeof value === 'string') return esc(value);
  return (value as { text: string; marks?: string[] }[])
    .map((s) => (s.marks ?? []).reduce((inner, m) => `<${m}>${inner}</${m}>`, esc(s.text)))
    .join('');
}

function object(o: ResolvedObject, images: ReadonlyMap<string, ImageData>): string {
  const { x, y, w, h, rotation } = o.frame;
  const at = `left:${x}px;top:${y}px;width:${w}px;height:${h}px${rotation ? `;transform:rotate(${rotation}deg)` : ''}`;
  const s = o.source;
  let inner = '';
  if (o.text) {
    const t = o.text;
    const justify = { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[t.valign];
    const paragraphs = t.paragraphs
      .map((p, i) => (p.level === undefined ? `<p>${runs(p.text)}</p>` : `<p class="li" style="margin-left:${(p.level + 1) * 1.2}em;margin-top:${i ? 0.4 : 0}em">${runs(p.text)}</p>`))
      .join('');
    inner = `<div class="t" style="justify-content:${justify};text-align:${t.align};font-family:'AK ${t.font.family}';font-size:${t.fontSize}px;line-height:${t.lineHeight};font-weight:${t.weight};color:var(--${t.color})">${paragraphs}</div>`;
  }
  if (s.type === 'image') {
    const image = images.get(s.src?.slice(6) ?? '');
    if (image) inner = `<img alt="${esc(s.alt ?? '')}" style="object-fit:${s.fit ?? 'contain'}" src="data:image/${image.ext};base64,${Buffer.from(image.bytes).toString('base64')}">`;
  } else if (s.type === 'table' && o.table) {
    const heights = o.table.rowHeights;
    inner = `<table style="font-size:${o.table.fontSize}px">${[s.columns, ...s.rows].map((row, r) => `<tr style="height:${heights[r]}px">${row.map((c) => (r ? `<td>${esc(String(c))}</td>` : `<th>${esc(String(c))}</th>`)).join('')}</tr>`).join('')}</table>`;
  } else if (s.type === 'chart') {
    const max = Math.max(...s.series.flatMap((x) => x.values), 1);
    const group = w / s.categories.length;
    const bar = (group * 0.7) / s.series.length;
    const colors = ['accent', 'info', 'success'];
    inner = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(s.alt ?? s.title ?? 'chart')}">${s.series.map((serie, i) => serie.values.map((v, c) => `<rect x="${c * group + group * 0.15 + i * bar}" y="${(h - 40) * (1 - v / max)}" width="${bar - 2}" height="${((h - 40) * v) / max}" fill="var(--${colors[i % 3]})"><title>${esc(`${serie.name} ${s.categories[c]}: ${v}`)}</title></rect>`).join('')).join('')}${s.categories.map((c, i) => `<text x="${(i + 0.5) * group}" y="${h - 12}" text-anchor="middle">${esc(c)}</text>`).join('')}</svg>`;
  }
  if (s.type === 'shape') {
    const fill = s.fill ?? 'accent';
    const paint = fill === 'none' ? 'none' : `var(--${fill})`;
    const stroke = s.stroke && s.stroke !== 'none' ? `var(--${s.stroke})` : 'none';
    const points: Record<string, string> = { triangle: `${w / 2},0 ${w},${h} 0,${h}`, arrow: `0,${h / 4} ${w - h / 2},${h / 4} ${w - h / 2},0 ${w},${h / 2} ${w - h / 2},${h} ${w - h / 2},${(h * 3) / 4} 0,${(h * 3) / 4}` };
    const art = s.shape === 'ellipse' ? `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}"/>` : points[s.shape] ? `<polygon points="${points[s.shape]}"/>` : `<rect width="${w}" height="${h}" rx="${s.shape === 'round-rect' ? Math.min(w, h) / 6 : 0}"/>`;
    inner = `<svg viewBox="0 0 ${w} ${h}" style="fill:${paint};stroke:${stroke};stroke-width:${s.strokeWidth ?? 2}">${art}</svg>${inner}`;
  }
  return `<div class="o" id="${o.id}" data-step="${o.step}" style="${at}">${inner}</div>`;
}

export function writeHtml(deck: ResolvedDeck, meta: { title: string; lang?: string }, images: ReadonlyMap<string, ImageData>): string {
  const used = new Set([deck.theme.heading.family, deck.theme.body.family]);
  const fonts = EMBEDDED_FONTS.filter((f) => used.has(f.name))
    .flatMap((f) => [[f.latin, LATIN_RANGE], [f.vietnamese, VIETNAMESE_RANGE]].map(([data, range]) => `@font-face{font-family:"${f.family}";font-weight:${f.weight};src:url(data:font/woff2;base64,${data}) format("woff2");unicode-range:${range}}`))
    .join('');
  const vars = Object.entries(deck.theme.light).map(([k, v]) => `--${k}:${v}`).join(';');
  const css = `:root{${vars}}body{margin:0;background:#222}section{position:relative;width:1280px;height:720px;overflow:hidden;margin:0 auto 16px;color:var(--text)}.o{position:absolute}.o>svg,.o>img,.o>.t{position:absolute;inset:0;width:100%;height:100%}.t{display:flex;flex-direction:column;box-sizing:border-box;padding:${TEXT_INSET.y}px ${TEXT_INSET.x}px}p{margin:0}.li::before{content:"\\2022";display:inline-block;width:1.2em;margin-left:-1.2em}table{width:100%;border-collapse:collapse;table-layout:fixed;font-family:"AK ${deck.theme.body.family}";background:var(--surface)}td,th{border:1px solid var(--border);padding:0 8px;text-align:left;line-height:1.3}th{background:var(--accent);color:var(--accent-contrast)}svg text{font:16px sans-serif;fill:var(--text);stroke:none}@media print{body{background:none}section{margin:0;break-after:page}}@page{size:1280px 720px;margin:0}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}`;
  const slides = deck.slides.map((s) => `<section id="${s.id}" aria-label="${esc(s.layout)}" style="background:var(--${s.background})">${[...s.objects].map((o) => object(o, images)).join('')}</section>`).join('');
  return `<!doctype html><html lang="${meta.lang ?? 'en'}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src data:;font-src data:;style-src 'unsafe-inline'"><title>${esc(meta.title)}</title><style>${fonts}${css}</style><body>${slides}</body></html>`;
}
