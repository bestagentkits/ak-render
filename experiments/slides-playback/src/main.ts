import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { audienceDeck, resolveDeck, validateDeck, withDeckIds } from '../../../src/deck/index.ts';
import { serializeJsonForScript } from '../../../src/render/escape.ts';
import { decodeBase64 } from '../../../src/spec/embedded-assets.ts';
import { writeHtml } from '../../slides-handoff/src/html.ts';

const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const source = read('../../../fixtures/decks/handoff.yaml');
const deck = validateDeck(source).deck;
if (!deck) throw new Error('invalid fixture');
// Each page is written from its own model's assets, the audience copy included.
const imagesOf = (model: ReturnType<typeof withDeckIds>) => new Map(
  Object.entries((model.assets ?? {}) as Record<string, { type: string; data: string }>).map(([id, a]) => [id, { bytes: decodeBase64(a.data), ext: a.type.split('/')[1] as string }]),
);

const inlineScript = (js: string) => `<script>${js.replace(/<\/script/gi, '<\\/script')}</script>`;

/** The static slide markup of the handoff spike, split into head and sections. */
function parts(model: ReturnType<typeof withDeckIds>) {
  const resolved = resolveDeck(model);
  const page = writeHtml(resolved, model.meta, imagesOf(model))
    // Scripts are the point of this spike; keep everything else locked down.
    .replace("default-src 'none';", "default-src 'none';script-src 'unsafe-inline';");
  const [head, body] = page.split('<body>') as [string, string];
  let sections = body.replace('</body></html>', '');
  for (const slide of resolved.slides) {
    if (slide.hidden) sections = sections.replace(`<section id="${slide.id}"`, `<section data-hidden id="${slide.id}"`);
    for (const object of slide.objects) {
      if (object.slot === 'title') sections = sections.replace(`id="${object.id}"`, `data-title id="${object.id}"`);
    }
  }
  return { head, sections, resolved };
}

function nativePage(model: ReturnType<typeof withDeckIds>, editable: boolean): string {
  const { head, sections } = parts(model);
  // The audience model never carries notes; the editable copy is the source.
  const data = serializeJsonForScript({ ...(editable ? model : { kind: 'deck', meta: model.meta, slides: model.slides.map((s) => ({ id: s.id })) }), editable } as never);
  const buttons = [['back', 'Previous', '‹'], ['next', 'Next', '›'], ['present', 'Presenter view', '⧉'], ['blackout', 'Blackout', '■'], ['full', 'Full screen', '⛶'], ...(editable ? [['save', 'Save a copy', '⤓']] : [])];
  return `${head}<style>${read('../src/native.css')}</style><main>${sections}</main><nav aria-label="Slide controls">${buttons.map(([d, label, icon]) => `<button data-do="${d}" aria-label="${label}" title="${label}">${icon}</button>`).join('')}</nav><aside hidden aria-label="Speaker notes" style="white-space:pre-wrap"></aside><script type="application/json" id="deck">${data}</script>${inlineScript(read('../src/native.js'))}`;
}

function revealPage(model: ReturnType<typeof withDeckIds>, notes: boolean): string {
  const { head, sections, resolved } = parts(model);
  let slides = sections.replace(/data-step="(\d+)"/g, (_, n) => (n === '0' ? '' : `class-step="${n}"`));
  slides = slides.replace(/class="o"([^>]*?)class-step="(\d+)"/g, 'class="o fragment" data-fragment-index="$2"$1');
  for (const slide of resolved.slides) {
    if (slide.hidden) slides = slides.replace(`<section data-hidden id="${slide.id}"`, `<section data-visibility="hidden" id="${slide.id}"`);
    if (notes && slide.notes) slides = slides.replace(new RegExp(`(<section[^>]*id="${slide.id}"[^>]*>)`), `$1<aside class="notes">${slide.notes}</aside>`);
  }
  return `${head}<style>${read('reveal-entry.css')}\n.reveal section{margin:0;text-align:left;height:720px}.reveal .slides{text-align:left}</style><div class="reveal"><div class="slides">${slides}</div></div>${inlineScript(read('reveal-entry.js'))}`;
}

mkdirSync(new URL('./', import.meta.url), { recursive: true });
const full = withDeckIds(deck);
const audience = audienceDeck(deck);
writeFileSync(new URL('native.html', import.meta.url), nativePage(audience, false));
writeFileSync(new URL('native-editable.html', import.meta.url), nativePage(full, true));
writeFileSync(new URL('reveal.html', import.meta.url), revealPage(audience, false));
writeFileSync(new URL('reveal-notes.html', import.meta.url), revealPage(full, true));
// The speaker view frames the deck, which the locked-down policy refuses.
writeFileSync(new URL('reveal-notes-nocsp.html', import.meta.url), revealPage(full, true).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''));
